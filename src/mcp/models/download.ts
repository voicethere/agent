import { createHash } from "node:crypto";
import { createWriteStream, rmSync } from "node:fs";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { McpToolError } from "../errors.js";

export const CONNECT_HEADER_TIMEOUT_MS = 30_000;
export const BODY_STALL_TIMEOUT_MS = 60_000;
export const MAX_REDIRECTS = 5;

export interface ManifestEntry {
  id: string;
  /** The id in scripts/sherpa-*-catalog.json (stt and tts entries). */
  catalogId?: string;
  kind: "stt" | "tts" | "lid";
  language: string;
  label: string;
  bundle: string;
  url: string;
  sha256: string;
  sizeBytes: number;
  speakerId?: string;
}

/** A download or extract failure with a machine-readable reason. */
export class ModelFetchError extends McpToolError {
  readonly reason: string;
  /** Diagnostic text for the log only (tar's stderr); never part of the message clients see. */
  readonly detail: string | undefined;
  constructor(
    code: "DOWNLOAD_FAILED" | "CHECKSUM_MISMATCH",
    reason: string,
    message: string,
    detail?: string,
  ) {
    super(code, `${reason}: ${message}`);
    this.reason = reason;
    this.detail = detail;
  }
}

export interface DownloadOptions {
  allowedHosts: readonly string[];
  /** Tests only. Defaults to the global fetch. Must not follow redirects itself. */
  fetch?: typeof fetch;
  log?: (line: string) => void;
  connectTimeoutMs?: number;
  stallTimeoutMs?: number;
}

export type DownloadProgress = (bytes: number) => void;

function removeQuiet(path: string): void {
  rmSync(path, { force: true });
}

/**
 * Downloads `entry.url` to `destFile`, only through https hosts in
 * `allowedHosts`, and only keeps it when the sha256 matches. The bytes go to
 * `destFile.part` first; any failure or cancel removes it. Each phase has its
 * own bound: connect/headers per hop, then a stall bound for the body.
 */
export async function downloadVerified(
  entry: ManifestEntry,
  destFile: string,
  onProgress: DownloadProgress,
  signal: AbortSignal | undefined,
  opts: DownloadOptions,
): Promise<void> {
  const doFetch = opts.fetch ?? fetch;
  const log = opts.log ?? (() => undefined);
  const connectMs = opts.connectTimeoutMs ?? CONNECT_HEADER_TIMEOUT_MS;
  const stallMs = opts.stallTimeoutMs ?? BODY_STALL_TIMEOUT_MS;
  const part = `${destFile}.part`;
  mkdirSync(dirname(destFile), { recursive: true });
  // A restart is always clean: never resume from a leftover partial file.
  removeQuiet(part);
  try {
    await run();
  } catch (err) {
    removeQuiet(part);
    if (err instanceof McpToolError) throw err;
    if (signal?.aborted) {
      throw new ModelFetchError(
        "DOWNLOAD_FAILED",
        "CANCELLED",
        "download cancelled",
      );
    }
    throw new ModelFetchError(
      "DOWNLOAD_FAILED",
      "NETWORK",
      err instanceof Error ? err.message : String(err),
    );
  }

  async function run(): Promise<void> {
    let url = new URL(entry.url);
    let res: Response | undefined;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (
        url.protocol !== "https:" ||
        !opts.allowedHosts.includes(url.hostname)
      ) {
        throw new ModelFetchError(
          "DOWNLOAD_FAILED",
          "HOST_DENIED",
          `host ${url.hostname} is not allowed`,
        );
      }
      const ctl = new AbortController();
      const onAbort = (): void => ctl.abort();
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) ctl.abort();
      let timedOut = false;
      const t = setTimeout(() => {
        timedOut = true;
        ctl.abort();
      }, connectMs);
      const started = Date.now();
      try {
        res = await doFetch(url, { redirect: "manual", signal: ctl.signal });
      } catch (err) {
        if (timedOut) {
          log(`download connect timeout waitedMs=${Date.now() - started}`);
          throw new ModelFetchError(
            "DOWNLOAD_FAILED",
            "CONNECT_TIMEOUT",
            `no response headers within ${connectMs} ms`,
          );
        }
        throw err;
      } finally {
        clearTimeout(t);
        signal?.removeEventListener("abort", onAbort);
      }
      log(
        `download hop ${hop} host=${url.hostname} waitedMs=${Date.now() - started}`,
      );
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        void res.body?.cancel().catch(() => undefined);
        if (!loc) {
          throw new ModelFetchError(
            "DOWNLOAD_FAILED",
            "BAD_REDIRECT",
            "redirect without Location",
          );
        }
        url = new URL(loc, url);
        res = undefined;
        continue;
      }
      break;
    }
    if (!res) {
      throw new ModelFetchError(
        "DOWNLOAD_FAILED",
        "TOO_MANY_REDIRECTS",
        `more than ${MAX_REDIRECTS} redirects`,
      );
    }
    if (res.status !== 200 || !res.body) {
      void res.body?.cancel().catch(() => undefined);
      throw new ModelFetchError(
        "DOWNLOAD_FAILED",
        "HTTP_STATUS",
        `status ${res.status}`,
      );
    }
    await readBody(res.body);
  }

  async function readBody(body: ReadableStream<Uint8Array>): Promise<void> {
    const hash = createHash("sha256");
    const out = createWriteStream(part, { flags: "w" });
    let writeErr: Error | undefined;
    const reader = body.getReader();
    out.on("error", (e) => {
      writeErr = e;
      void reader.cancel().catch(() => undefined);
    });
    const failWrite = (): void => {
      if (writeErr) {
        throw new ModelFetchError(
          "DOWNLOAD_FAILED",
          "WRITE_FAILED",
          writeErr.message,
        );
      }
    };
    let bytes = 0;
    let stalled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const armStall = (): void => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        stalled = true;
        void reader.cancel().catch(() => undefined);
      }, stallMs);
    };
    const onAbort = (): void => {
      void reader.cancel().catch(() => undefined);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    let waitStart = Date.now();
    try {
      armStall();
      for (;;) {
        const { done, value } = await reader.read();
        failWrite();
        if (stalled) {
          log(`download body stall waitedMs=${Date.now() - waitStart}`);
          throw new ModelFetchError(
            "DOWNLOAD_FAILED",
            "STALLED",
            `no bytes for ${stallMs} ms`,
          );
        }
        if (signal?.aborted) {
          throw new ModelFetchError(
            "DOWNLOAD_FAILED",
            "CANCELLED",
            "download cancelled",
          );
        }
        if (done) break;
        bytes += value.byteLength;
        if (bytes > entry.sizeBytes) {
          void reader.cancel().catch(() => undefined);
          throw new ModelFetchError(
            "DOWNLOAD_FAILED",
            "TOO_LARGE",
            `more than ${entry.sizeBytes} bytes`,
          );
        }
        hash.update(value);
        if (!out.write(value)) {
          await new Promise<void>((r) => {
            out.once("drain", r);
            out.once("error", () => r());
          });
          failWrite();
        }
        onProgress(bytes);
        waitStart = Date.now();
        armStall();
      }
    } finally {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (!out.destroyed) await new Promise<void>((r) => out.end(() => r()));
    }
    failWrite();
    const digest = hash.digest("hex");
    if (bytes !== entry.sizeBytes || digest !== entry.sha256) {
      throw new ModelFetchError(
        "CHECKSUM_MISMATCH",
        "CHECKSUM_MISMATCH",
        `downloaded ${bytes} bytes, sha256 ${digest} does not match the manifest`,
      );
    }
    const { renameSync } = await import("node:fs");
    renameSync(part, destFile);
  }
}
