import { execFile } from "node:child_process";
import { lstatSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ModelFetchError } from "./download.js";

export const TAR_TIMEOUT_MS = 120_000;
export const MAX_ENTRIES = 2000;
export const MAX_TOTAL_BYTES = 1_500_000_000;

function unsafe(msg: string): ModelFetchError {
  return new ModelFetchError("DOWNLOAD_FAILED", "ARCHIVE_UNSAFE", msg);
}

export const TAR_STDERR_LOG_BYTES = 2048;

// GNU tar: `tar (child): bzip2: Cannot exec: No such file or directory`.
// busybox: `tar: can't execute 'bzip2': No such file or directory` or `bzip2: not found`.
// bsdtar: `Can't initialize filter; unable to run program "bzip2"`.
const BZIP2_MISSING =
  /bzip2: (?:Cannot exec|not found)|can't execute 'bzip2'|unable to run program "bzip2"/i;

/** Pure: tar's stderr names a missing bzip2 binary. */
export function isBzip2Missing(stderr: string): boolean {
  return BZIP2_MISSING.test(stderr);
}

function boundedStderr(stderr: string): string {
  const t = stderr.trim();
  return t.length > TAR_STDERR_LOG_BYTES
    ? `${t.slice(0, TAR_STDERR_LOG_BYTES)}...`
    : t;
}

function tar(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "tar",
      args,
      { timeout: TAR_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const text = String(stderr ?? "");
          const detail = boundedStderr(text);
          reject(
            isBzip2Missing(text)
              ? new ModelFetchError(
                  "DOWNLOAD_FAILED",
                  "BZIP2_MISSING",
                  "bzip2 is not installed; install it (e.g. apt-get install bzip2) and retry",
                  detail,
                )
              : new ModelFetchError(
                  "DOWNLOAD_FAILED",
                  "ARCHIVE_UNREADABLE",
                  "the archive could not be read",
                  detail,
                ),
          );
        } else {
          resolve(stdout);
        }
      },
    );
  });
}

// bsdtar: `-rw-r--r--  0 user group 123 Jan  1 00:00 name`; GNU: `-rw-r--r-- user/group 123 2020-01-01 00:00 name`.
const BSD_SIZE = /^\S{10}\s+\d+\s+\S+\s+\S+\s+(\d+)\s/;
const GNU_SIZE = /^\S{10}\s+\S+\s+(\d+)\s+\d{4}-\d\d-\d\d\s/;

/** Pure check of a `tar -tjf` name list and a `tar -tvjf` listing. Throws ARCHIVE_UNSAFE. */
export function checkListing(
  bundle: string,
  names: string[],
  verbose: string[],
): void {
  if (names.length === 0 || names.length > MAX_ENTRIES) {
    throw unsafe(`entry count ${names.length} is out of range`);
  }
  if (verbose.length !== names.length) {
    throw unsafe("listing is inconsistent");
  }
  let total = 0;
  for (let i = 0; i < names.length; i++) {
    const name = names[i] as string;
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f]/.test(name))
      throw unsafe("control character in a name");
    if (
      name.startsWith("/") ||
      /^[A-Za-z]:/.test(name) ||
      name.includes("\\")
    ) {
      throw unsafe(`absolute or foreign path: ${name}`);
    }
    const parts = name.split("/");
    if (parts.includes("..")) throw unsafe(`path escapes the bundle: ${name}`);
    if (parts[0] !== bundle) throw unsafe(`entry outside ${bundle}/: ${name}`);
    const line = verbose[i] as string;
    const type = line[0];
    if (type !== "-" && type !== "d") {
      throw unsafe(`link or special file: ${name}`);
    }
    const m = BSD_SIZE.exec(line) ?? GNU_SIZE.exec(line);
    if (!m) throw unsafe("cannot read an entry size");
    total += Number(m[1]);
    if (total > MAX_TOTAL_BYTES)
      throw unsafe("archive expands beyond the size cap");
  }
}

function walkCheck(dir: string, state: { n: number; bytes: number }): void {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = lstatSync(p);
    state.n += 1;
    if (state.n > MAX_ENTRIES) throw unsafe("too many files");
    if (st.isDirectory()) {
      walkCheck(p, state);
    } else if (st.isFile()) {
      state.bytes += st.size;
      if (state.bytes > MAX_TOTAL_BYTES)
        throw unsafe("archive expands beyond the size cap");
    } else {
      throw unsafe(`unexpected file type: ${name}`);
    }
  }
}

/**
 * Lists, checks, extracts into `tmpDir`, re-checks the result on disk, and
 * atomically renames `<tmpDir>/<bundle>` to `<modelsDir>/<bundle>`. The caller
 * owns `tmpDir` (on the same filesystem as `modelsDir`) and removes it.
 */
export async function extractBundle(
  archive: string,
  bundle: string,
  tmpDir: string,
  modelsDir: string,
  beforeRename?: (stagedDir: string) => void,
): Promise<void> {
  const names = (await tar(["-tjf", archive]))
    .split("\n")
    .filter((l) => l !== "");
  const verbose = (await tar(["-tvjf", archive]))
    .split("\n")
    .filter((l) => l !== "");
  checkListing(bundle, names, verbose);
  mkdirSync(tmpDir, { recursive: true });
  await tar(["-xjf", archive, "-C", tmpDir]);
  const staged = join(tmpDir, bundle);
  walkCheck(tmpDir, { n: 0, bytes: 0 });
  if (!lstatSync(staged).isDirectory())
    throw unsafe("bundle directory missing");
  beforeRename?.(staged);
  const dest = join(modelsDir, bundle);
  rmSync(dest, { recursive: true, force: true });
  renameSync(staged, dest);
}
