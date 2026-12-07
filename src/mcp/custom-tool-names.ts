/**
 * Static scan of a project's source for the names of its own tools (`defineTool({ name: "…" })`).
 * Pure: no platform imports, so other callers can reuse it.
 *
 * The scan is `complete` only when every `defineTool(` call yielded a literal name. A call
 * whose name is a variable, a template with `${}` or an expression makes it incomplete, and
 * callers then skip the unknown-tool check.
 */

export type ScanFile = { path: string; content: string };
export type ScanResult = { names: string[]; complete: boolean };

const SOURCE_EXT = /\.(ts|tsx|js|mjs|cjs)$/;

/**
 * Same length as `src`: comments become spaces and the inside of string literals becomes
 * spaces (quotes stay), so structure can be scanned without being fooled by text.
 */
function skeleton(src: string): { text: string; ok: boolean } {
  const out = src.split("");
  let i = 0;
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " ";
  };
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (c === "/" && n === "/") {
      const end = src.indexOf("\n", i);
      const stop = end === -1 ? src.length : end;
      blank(i, stop);
      i = stop;
    } else if (c === "/" && n === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end === -1 ? src.length : end + 2;
      blank(i, stop);
      i = stop;
    } else if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < src.length && src[j] !== c) {
        if (src[j] === "\\") j++;
        else if (c !== "`" && src[j] === "\n") break;
        j++;
      }
      // A quoted string cannot cross a newline. If it does, this was a regex literal or
      // something else the scan does not understand: give up on the file.
      if (c !== "`" && (j >= src.length || src[j] !== c)) {
        return { text: out.join(""), ok: false };
      }
      blank(i + 1, Math.min(j, src.length));
      i = j + 1;
    } else {
      i++;
    }
  }
  return { text: out.join(""), ok: true };
}

function skipSpace(s: string, i: number): number {
  while (i < s.length && /\s/.test(s[i]!)) i++;
  return i;
}

/** Index after a balanced `<…>` starting at `i` (which is `<`), or -1. `=>` does not close. */
function skipAngles(s: string, i: number): number {
  let depth = 0;
  for (let k = i; k < s.length; k++) {
    if (s[k] === "<") depth++;
    else if (s[k] === ">" && s[k - 1] !== "=") {
      depth--;
      if (depth === 0) return k + 1;
    }
  }
  return -1;
}

type CallName = { kind: "literal"; name: string } | { kind: "dynamic" };

/** Reads the first object literal of the call and the literal `name:` at its top level. */
function nameOfCall(orig: string, skel: string, brace: number): CallName {
  let depth = 0;
  for (let k = brace; k < skel.length; k++) {
    const c = skel[k]!;
    if (c === "{" || c === "[" || c === "(") depth++;
    else if (c === "}" || c === "]" || c === ")") {
      depth--;
      if (depth === 0) break;
    } else if (depth === 1 && (c === "n" || c === '"' || c === "'")) {
      // Key position: the previous significant char is `{` or `,`.
      let p = k - 1;
      while (p >= 0 && /\s/.test(skel[p]!)) p--;
      if (skel[p] !== "{" && skel[p] !== ",") continue;
      let after: number;
      if (c === "n") {
        if (!skel.startsWith("name", k) || /[\w$]/.test(skel[k + 4] ?? ""))
          continue;
        after = k + 4;
      } else {
        const close = skel.indexOf(c, k + 1);
        if (close === -1 || orig.slice(k + 1, close) !== "name") continue;
        after = close + 1;
      }
      const colon = skipSpace(skel, after);
      if (skel[colon] !== ":") return { kind: "dynamic" }; // shorthand `name,`
      const start = skipSpace(skel, colon + 1);
      const quote = skel[start];
      if (quote !== '"' && quote !== "'" && quote !== "`")
        return { kind: "dynamic" };
      const end = skel.indexOf(quote, start + 1);
      if (end === -1) return { kind: "dynamic" };
      const value = orig.slice(start + 1, end);
      if (value.includes("\\") || (quote === "`" && value.includes("${"))) {
        return { kind: "dynamic" };
      }
      const next = skel[skipSpace(skel, end + 1)];
      if (next !== "," && next !== "}") return { kind: "dynamic" }; // `"a" + b`
      return value === ""
        ? { kind: "dynamic" }
        : { kind: "literal", name: value };
    }
  }
  return { kind: "dynamic" };
}

export function scanCustomToolNames(files: readonly ScanFile[]): ScanResult {
  const names = new Set<string>();
  let complete = true;
  for (const file of files) {
    if (!SOURCE_EXT.test(file.path)) continue;
    if (/(^|\/)node_modules\//.test(file.path)) continue;
    const masked = skeleton(file.content);
    if (!masked.ok) {
      complete = false;
      continue;
    }
    const skel = masked.text;
    if (/\bdefineTool\s+as\b/.test(skel)) complete = false;
    // Plain-object tools (`CustomTool`) need no defineTool call.
    const withoutImports = skel.replace(
      /\bimport\b[^;]*?\bfrom\s*(['"])\s*\1/g,
      "",
    );
    if (/(?<![\w$.])CustomTool(?![\w$])/.test(withoutImports)) complete = false;
    const handlers = (skel.match(/(?<![\w$.])handler\s*[:(]/g) ?? []).length;
    let calls = 0;
    for (const match of skel.matchAll(/(?<![\w$])defineTool(?![\w$])/g)) {
      let i = skipSpace(skel, match.index + match[0].length);
      if (skel[i] === "<") {
        i = skipAngles(skel, i);
        if (i === -1) {
          complete = false;
          continue;
        }
        i = skipSpace(skel, i);
      }
      if (skel[i] !== "(") continue; // an import, export or other mention, not a call
      calls++;
      const brace = skipSpace(skel, i + 1);
      if (skel[brace] !== "{") {
        complete = false;
        continue;
      }
      const found = nameOfCall(file.content, skel, brace);
      if (found.kind === "literal") names.add(found.name);
      else complete = false;
    }
    // `handler` is required by both `defineTool` and `CustomTool`; more of them than calls
    // means tools defined some other way.
    if (handlers > calls) complete = false;
  }
  return { names: [...names].sort(), complete };
}
