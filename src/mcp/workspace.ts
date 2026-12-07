import { createHash, randomBytes } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, posix } from "node:path";
import { McpToolError } from "./errors.js";
import { TMP_PREFIX, isListed, resolveProjectPath } from "./path-policy.js";

export const MAX_FILES = 2000;
export const MAX_FILE_BYTES = 1024 * 1024;
export const MAX_WORKSPACE_BYTES = 8 * 1024 * 1024;

export interface FileEntry {
  path: string;
  size: number;
}

export interface WorkspaceLink {
  projectId: string;
  cloudRevision: number;
}

export interface ApplyInput {
  expectedRevision: number;
  entryPath: string;
  files: Array<{ path: string; content: string }>;
  deletePaths: string[];
  link?: WorkspaceLink;
}

export interface Workspace {
  readonly root: string;
  list(): FileEntry[];
  read(rel: string): { path: string; content: string; revision: number };
  write(rel: string, content: string, expectedRevision: number): number;
  remove(rel: string, expectedRevision: number): number;
  exportAll(): {
    revision: number;
    files: Array<{ path: string; content: string }>;
  };
  apply(input: ApplyInput): number;
  revision(): number;
  /** Reads a file under the same policy as `read`, without computing a revision. */
  readContent(rel: string): string;
  /** Test hook: how many times the revision hash was computed. */
  readonly stats: { revisionComputations: number };
  readLink(): WorkspaceLink | null;
}

function sha256(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

function writeAtomic(abs: string, content: string): void {
  mkdirSync(dirname(abs), { recursive: true });
  const tmp = join(
    dirname(abs),
    `${TMP_PREFIX}${process.pid}-${randomBytes(6).toString("hex")}`,
  );
  try {
    writeFileSync(tmp, content, { encoding: "utf8", flag: "wx" });
    renameSync(tmp, abs);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

function byteLength(content: string): number {
  return Buffer.byteLength(content, "utf8");
}

export function createWorkspace(root: string): Workspace {
  const realRoot = realpathSync(root);
  const hashCache = new Map<string, { key: string; hash: string }>();
  let rev = 1;
  let lastHash: string | undefined;

  function checkPath(rel: string): string {
    const abs = resolveProjectPath(realRoot, rel);
    if (!isListed(rel)) {
      throw new McpToolError(
        "PATH_DENIED",
        `Path not allowed: ${rel.slice(0, 200)}`,
      );
    }
    return abs;
  }

  function list(): FileEntry[] {
    const out: FileEntry[] = [];
    const walk = (dirRel: string): void => {
      const abs = dirRel === "" ? realRoot : join(realRoot, dirRel);
      for (const entry of readdirSync(abs, { withFileTypes: true })) {
        const rel = dirRel === "" ? entry.name : posix.join(dirRel, entry.name);
        if (entry.isSymbolicLink()) continue;
        if (!isListed(rel)) continue;
        if (entry.isDirectory()) {
          walk(rel);
        } else if (entry.isFile()) {
          if (out.length >= MAX_FILES) {
            throw new McpToolError(
              "WORKSPACE_TOO_LARGE",
              `More than ${MAX_FILES} files in the project`,
            );
          }
          out.push({ path: rel, size: lstatSync(join(realRoot, rel)).size });
        }
      }
    };
    walk("");
    out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    return out;
  }

  const stats = { revisionComputations: 0 };

  function currentHash(): string {
    stats.revisionComputations += 1;
    const h = createHash("sha256");
    const seen = new Set<string>();
    for (const f of list()) {
      const abs = join(realRoot, f.path);
      const st = lstatSync(abs);
      const key = `${st.mtimeMs}:${st.ctimeMs}:${st.size}:${st.ino}`;
      let cached = hashCache.get(f.path);
      if (!cached || cached.key !== key) {
        cached = { key, hash: sha256(readFileSync(abs)) };
        hashCache.set(f.path, cached);
      }
      seen.add(f.path);
      h.update(`${f.path}\0${st.size}\0${cached.hash}\n`);
    }
    for (const p of [...hashCache.keys()]) {
      if (!seen.has(p)) hashCache.delete(p);
    }
    return h.digest("hex");
  }

  function revision(): number {
    const hash = currentHash();
    if (lastHash !== undefined && hash !== lastHash) rev += 1;
    lastHash = hash;
    return rev;
  }

  function assertRevision(expected: number): void {
    const actual = revision();
    if (actual !== expected) {
      throw new McpToolError(
        "CONFLICT",
        `Project changed on disk (revision ${actual}, expected ${expected})`,
      );
    }
  }

  function checkSize(content: string, rel: string): void {
    if (byteLength(content) > MAX_FILE_BYTES) {
      throw new McpToolError(
        "FILE_TOO_LARGE",
        `File exceeds ${MAX_FILE_BYTES} bytes: ${rel.slice(0, 200)}`,
      );
    }
  }

  function readText(rel: string): string {
    const abs = checkPath(rel);
    let st;
    try {
      st = lstatSync(abs);
    } catch {
      throw new McpToolError("NOT_FOUND", `No such file: ${rel.slice(0, 200)}`);
    }
    if (!st.isFile()) {
      throw new McpToolError("INVALID", `Not a file: ${rel.slice(0, 200)}`);
    }
    if (st.size > MAX_FILE_BYTES) {
      throw new McpToolError(
        "FILE_TOO_LARGE",
        `File exceeds ${MAX_FILE_BYTES} bytes: ${rel.slice(0, 200)}`,
      );
    }
    return readFileSync(abs, "utf8");
  }

  function linkPath(): string {
    return join(realRoot, ".voicethere", "link.json");
  }

  function readLink(): WorkspaceLink | null {
    try {
      const raw: unknown = JSON.parse(readFileSync(linkPath(), "utf8"));
      if (
        raw &&
        typeof raw === "object" &&
        typeof (raw as WorkspaceLink).projectId === "string" &&
        typeof (raw as WorkspaceLink).cloudRevision === "number"
      ) {
        return {
          projectId: (raw as WorkspaceLink).projectId,
          cloudRevision: (raw as WorkspaceLink).cloudRevision,
        };
      }
    } catch {
      // No link, or an unreadable one.
    }
    return null;
  }

  function writeLink(link: WorkspaceLink): void {
    const dir = join(realRoot, ".voicethere");
    mkdirSync(dir, { recursive: true });
    const gi = join(dir, ".gitignore");
    try {
      lstatSync(gi);
    } catch {
      writeFileSync(gi, "*\n", "utf8");
    }
    let baseline: unknown;
    try {
      baseline = (
        JSON.parse(readFileSync(linkPath(), "utf8")) as {
          settingsBaseline?: unknown;
        }
      ).settingsBaseline;
    } catch {
      baseline = undefined;
    }
    const body: Record<string, unknown> = {
      projectId: link.projectId,
      cloudRevision: link.cloudRevision,
    };
    if (baseline !== undefined) body.settingsBaseline = baseline;
    writeAtomic(linkPath(), JSON.stringify(body, null, 2) + "\n");
  }

  return {
    root: realRoot,
    stats,
    readContent: readText,
    list,
    revision,
    readLink,
    read(rel) {
      const content = readText(rel);
      return { path: rel, content, revision: revision() };
    },
    write(rel, content, expectedRevision) {
      const abs = checkPath(rel);
      checkSize(content, rel);
      assertRevision(expectedRevision);
      writeAtomic(abs, content);
      return revision();
    },
    remove(rel, expectedRevision) {
      const abs = checkPath(rel);
      assertRevision(expectedRevision);
      try {
        if (!lstatSync(abs).isFile()) {
          throw new McpToolError("INVALID", `Not a file: ${rel.slice(0, 200)}`);
        }
      } catch (err) {
        if (err instanceof McpToolError) throw err;
        throw new McpToolError(
          "NOT_FOUND",
          `No such file: ${rel.slice(0, 200)}`,
        );
      }
      rmSync(abs);
      return revision();
    },
    exportAll() {
      const rev0 = revision();
      const files: Array<{ path: string; content: string }> = [];
      let total = 0;
      for (const f of list()) {
        const content = readText(f.path);
        total += byteLength(content);
        if (total > MAX_WORKSPACE_BYTES) {
          throw new McpToolError(
            "WORKSPACE_TOO_LARGE",
            `Project exceeds ${MAX_WORKSPACE_BYTES} bytes`,
          );
        }
        files.push({ path: f.path, content });
      }
      return { revision: rev0, files };
    },
    apply(input) {
      // Validate everything before the first write.
      const writes = input.files.map((f) => {
        checkSize(f.content, f.path);
        return { abs: checkPath(f.path), content: f.content };
      });
      const deletes = input.deletePaths.map((p) => {
        const abs = checkPath(p);
        let st;
        try {
          st = lstatSync(abs);
        } catch {
          throw new McpToolError(
            "NOT_FOUND",
            `No such file: ${p.slice(0, 200)}`,
          );
        }
        if (!st.isFile()) {
          throw new McpToolError("INVALID", `Not a file: ${p.slice(0, 200)}`);
        }
        return abs;
      });
      checkPath(input.entryPath);
      let total = 0;
      for (const w of writes) total += byteLength(w.content);
      if (total > MAX_WORKSPACE_BYTES) {
        throw new McpToolError(
          "WORKSPACE_TOO_LARGE",
          `Workspace exceeds ${MAX_WORKSPACE_BYTES} bytes`,
        );
      }
      assertRevision(input.expectedRevision);
      for (const abs of deletes) rmSync(abs, { force: true });
      for (const w of writes) writeAtomic(w.abs, w.content);
      if (input.link) writeLink(input.link);
      return revision();
    },
  };
}
