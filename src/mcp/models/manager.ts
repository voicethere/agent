import { randomBytes } from "node:crypto";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { McpToolError } from "../errors.js";
import { downloadVerified, ModelFetchError } from "./download.js";
import type { DownloadOptions, ManifestEntry } from "./download.js";
import { extractBundle } from "./extract.js";

export const MARKER_FILE = ".voicethere-model.json";
export const JOB_KEEP_MS = 60 * 60 * 1000;

export interface Manifest {
  version: 1;
  allowedHosts: string[];
  models: ManifestEntry[];
}

export type JobState =
  "queued" | "downloading" | "verifying" | "extracting" | "done" | "failed";

export interface JobStatus {
  state: JobState;
  bytes: number;
  totalBytes: number;
  error?: { code: string; message: string };
}

interface Job extends JobStatus {
  id: string;
  model: ManifestEntry;
  finishedAt?: number;
}

export function loadManifest(): Manifest {
  const raw = readFileSync(new URL("./manifest.json", import.meta.url), "utf8");
  return JSON.parse(raw) as Manifest;
}

/** `--models-dir`, else VOICETHERE_MODELS_DIR, else the per-OS default. */
export function resolveModelsDir(
  flag?: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  if (flag) return resolve(flag);
  if (env.VOICETHERE_MODELS_DIR) return resolve(env.VOICETHERE_MODELS_DIR);
  if (platform === "win32") {
    const base = env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
    return join(base, "voicethere", "models");
  }
  return join(homedir(), ".cache", "voicethere", "models");
}

export interface ModelManagerOptions {
  modelsDir: string;
  manifest?: Manifest;
  log?: (line: string) => void;
  now?: () => number;
  download?: Partial<
    Pick<DownloadOptions, "fetch" | "connectTimeoutMs" | "stallTimeoutMs">
  >;
}

export interface ModelManager {
  modelsDir: string;
  list(): Array<
    Omit<ManifestEntry, "bundle" | "url" | "sha256"> & { installed: boolean }
  >;
  start(id: string): string;
  status(jobId: string): JobStatus;
  /** Resolves when the queue is empty. */
  idle(): Promise<void>;
}

/** Removes `.work-*` dirs a crashed or killed run left behind (newest mtime older than JOB_KEEP_MS). */
function sweepStaleWork(modelsDir: string, nowMs: number): void {
  let names: string[];
  try {
    names = readdirSync(modelsDir);
  } catch {
    return;
  }
  for (const n of names) {
    if (!n.startsWith(".work-")) continue;
    const dir = join(modelsDir, n);
    try {
      let newest = statSync(dir).mtimeMs;
      for (const c of readdirSync(dir)) {
        newest = Math.max(newest, statSync(join(dir, c)).mtimeMs);
      }
      if (nowMs - newest > JOB_KEEP_MS)
        rmSync(dir, { recursive: true, force: true });
    } catch {
      // gone already or unreadable: leave it
    }
  }
}

export function createModelManager(opts: ModelManagerOptions): ModelManager {
  const manifest = opts.manifest ?? loadManifest();
  const log = opts.log ?? (() => undefined);
  const now = opts.now ?? Date.now;
  sweepStaleWork(opts.modelsDir, (opts.now ?? Date.now)());
  const jobs = new Map<string, Job>();
  const queue: Job[] = [];
  let running: Promise<void> | undefined;

  const entry = (id: string): ManifestEntry | undefined =>
    manifest.models.find((m) => m.id === id);

  const installed = (m: ManifestEntry): boolean => {
    try {
      const marker = JSON.parse(
        readFileSync(join(opts.modelsDir, m.bundle, MARKER_FILE), "utf8"),
      ) as { id?: unknown; sha256?: unknown };
      return marker.id === m.id && marker.sha256 === m.sha256;
    } catch {
      return false;
    }
  };

  function prune(): void {
    for (const [id, j] of jobs) {
      if (j.finishedAt !== undefined && now() - j.finishedAt > JOB_KEEP_MS) {
        jobs.delete(id);
      }
    }
  }

  async function runJob(job: Job): Promise<void> {
    const m = job.model;
    const work = join(
      opts.modelsDir,
      `.work-${randomBytes(6).toString("hex")}`,
    );
    try {
      mkdirSync(work, { recursive: true });
      job.state = "downloading";
      const archive = join(work, `${m.bundle}.tar.bz2`);
      await downloadVerified(
        m,
        archive,
        (b) => {
          job.bytes = b;
        },
        undefined,
        { allowedHosts: manifest.allowedHosts, log, ...opts.download },
      );
      job.state = "extracting";
      await extractBundle(
        archive,
        m.bundle,
        join(work, "x"),
        opts.modelsDir,
        (staged) => {
          writeFileSync(
            join(staged, MARKER_FILE),
            JSON.stringify({ id: m.id, sha256: m.sha256 }),
          );
        },
      );
      job.state = "done";
    } catch (err) {
      job.state = "failed";
      job.error =
        err instanceof McpToolError
          ? { code: err.code, message: err.message }
          : { code: "DOWNLOAD_FAILED", message: "download failed" };
      if (!(err instanceof McpToolError)) {
        log(
          `model job failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      } else if (err instanceof ModelFetchError && err.detail) {
        log(`model job failed: ${err.message}; tar stderr: ${err.detail}`);
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
      job.finishedAt = now();
    }
  }

  function pump(): void {
    if (running) return;
    const next = queue.shift();
    if (!next) return;
    running = runJob(next).finally(() => {
      running = undefined;
      pump();
    });
  }

  return {
    modelsDir: opts.modelsDir,
    list() {
      return manifest.models.map((m) => ({
        id: m.id,
        ...(m.catalogId === undefined ? {} : { catalogId: m.catalogId }),
        kind: m.kind,
        language: m.language,
        label: m.label,
        sizeBytes: m.sizeBytes,
        ...(m.speakerId === undefined ? {} : { speakerId: m.speakerId }),
        installed: installed(m),
      }));
    },
    start(id) {
      const m = entry(id);
      if (!m)
        throw new McpToolError("MODEL_UNKNOWN", `Unknown model id: ${id}`);
      prune();
      const jobId = randomBytes(8).toString("hex");
      const job: Job = {
        id: jobId,
        model: m,
        state: "queued",
        bytes: 0,
        totalBytes: m.sizeBytes,
      };
      jobs.set(jobId, job);
      queue.push(job);
      pump();
      return jobId;
    },
    status(jobId) {
      prune();
      const j = jobs.get(jobId);
      if (!j) throw new McpToolError("NOT_FOUND", `Unknown job: ${jobId}`);
      return {
        state: j.state,
        bytes: j.bytes,
        totalBytes: j.totalBytes,
        ...(j.error ? { error: j.error } : {}),
      };
    },
    async idle() {
      while (running) await running;
    },
  };
}

const shared = new Map<string, ModelManager>();

/** One manager per models dir, shared by every MCP session (one download at a time). */
export function getModelManager(
  modelsDir: string,
  log: (line: string) => void,
): ModelManager {
  let m = shared.get(modelsDir);
  if (!m) {
    m = createModelManager({ modelsDir, log });
    shared.set(modelsDir, m);
  }
  return m;
}
