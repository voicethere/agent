import { lstatSync, realpathSync } from "node:fs";
import {
  dirname,
  isAbsolute,
  join,
  posix,
  relative,
  resolve,
  sep,
} from "node:path";
import { McpToolError } from "./errors.js";

const DENIED_SEGMENTS = new Set([".git", ".voicethere", "node_modules"]);
/** Prefix of the temp files the workspace writes before an atomic rename. */
export const TMP_PREFIX = ".vt-tmp-";

function deny(rel: string): never {
  throw new McpToolError(
    "PATH_DENIED",
    `Path not allowed: ${String(rel).slice(0, 200)}`,
  );
}

/** NFKC then lower case, so `ſ`, `ﬆ` and `ﬅ` fold like the file system does. */
function foldSegment(segment: string): string {
  return segment.normalize("NFKC").toLowerCase();
}

function segmentDenied(segment: string): boolean {
  // Case-insensitive: macOS and Windows file systems fold case.
  const s = foldSegment(segment);
  if (DENIED_SEGMENTS.has(s)) return true;
  if (s.startsWith(".env")) return true;
  // `*.local.*`: a `.local.` between a non-empty prefix and suffix.
  if (/^.+\.local\..+$/.test(s)) return true;
  return false;
}

/** The lexical part of the policy, shared by read, write and listing. */
function normalizeRel(rel: string): string {
  if (typeof rel !== "string" || rel.length === 0) deny(String(rel));
  if (rel.includes("\u0000")) deny(rel);
  if (isAbsolute(rel) || rel.startsWith("/") || /^[a-zA-Z]:/.test(rel)) {
    deny(rel);
  }
  const normalized = posix.normalize(rel.replaceAll("\\", "/"));
  if (
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.startsWith("/")
  ) {
    deny(rel);
  }
  for (const segment of normalized.split("/")) {
    if (segment === "" || segmentDenied(segment)) deny(rel);
  }
  return normalized;
}

function nearestExistingAncestor(p: string): string {
  let current = p;
  for (;;) {
    try {
      lstatSync(current);
      return current;
    } catch {
      const parent = dirname(current);
      if (parent === current) return current;
      current = parent;
    }
  }
}

/**
 * The canonical defence: `onDisk` is a path as the file system spells it
 * (`realpathSync.native`). True when any segment below `canonicalRoot` is
 * deny-listed or unlisted, whatever spelling was used to reach it.
 */
export function isCanonicalPathDenied(
  canonicalRoot: string,
  onDisk: string,
): boolean {
  const rel = relative(canonicalRoot, onDisk);
  if (rel === "") return false;
  if (rel.startsWith("..") || isAbsolute(rel)) return true;
  for (const segment of rel.split(sep)) {
    if (segment === "") continue;
    if (segmentDenied(segment)) return true;
    const s = foldSegment(segment);
    if (s === "dist" || s.startsWith(TMP_PREFIX)) return true;
  }
  return false;
}

/**
 * Resolves a project-relative path to an absolute one, or throws
 * `PATH_DENIED`. Rejects absolute paths, `..`, NUL, the deny-listed segments,
 * anything whose real parent leaves the project root, and symlink targets.
 */
export function resolveProjectPath(root: string, rel: string): string {
  const normalized = normalizeRel(rel);
  const realRoot = realpathSync(root);
  const abs = join(realRoot, normalized);
  const ancestor = nearestExistingAncestor(dirname(abs));
  const realAncestor = realpathSync(ancestor);
  if (realAncestor !== realRoot && !realAncestor.startsWith(realRoot + sep)) {
    deny(rel);
  }
  let isLink = false;
  try {
    isLink = lstatSync(abs).isSymbolicLink();
  } catch {
    // Missing target is fine (a new file).
  }
  if (isLink) deny(rel);
  const canonicalRoot = realpathSync.native(root);
  if (isCanonicalPathDenied(canonicalRoot, realpathSync.native(ancestor))) {
    deny(rel);
  }
  try {
    lstatSync(abs);
    if (isCanonicalPathDenied(canonicalRoot, realpathSync.native(abs))) {
      deny(rel);
    }
  } catch (err) {
    if (err instanceof McpToolError) throw err;
    // Missing target: the ancestor check above covers its directory.
  }
  if (resolve(abs) !== abs) deny(rel);
  return abs;
}

/** Whether a project-relative path is part of the tracked workspace. */
export function isListed(rel: string): boolean {
  let normalized: string;
  try {
    normalized = normalizeRel(rel);
  } catch {
    return false;
  }
  for (const segment of normalized.split("/")) {
    const s = foldSegment(segment);
    if (s === "dist" || s.startsWith(TMP_PREFIX)) return false;
  }
  return true;
}
