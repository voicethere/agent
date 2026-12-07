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

/** Index after the bracket group opened at `open` (`(`, `[` or `{`), or -1. */
function skipGroup(s: string, open: number): number {
  let depth = 0;
  for (let k = open; k < s.length; k++) {
    const c = s[k]!;
    if (c === "{" || c === "[" || c === "(") depth++;
    else if (c === "}" || c === "]" || c === ")") {
      depth--;
      if (depth === 0) return k + 1;
    }
  }
  return -1;
}

const DEFINE_CALL = /^(?:[\w$]+\.)?defineTool(?![\w$])/;

/** True when the whole element is one `defineTool(...)` call (generics allowed). */
function isInlineDefineToolCall(el: string): boolean {
  const m = DEFINE_CALL.exec(el);
  if (!m) return false;
  let i = skipSpace(el, m[0].length);
  if (el[i] === "<") {
    i = skipAngles(el, i);
    if (i === -1) return false;
    i = skipSpace(el, i);
  }
  if (el[i] !== "(") return false;
  const end = skipGroup(el, i);
  return end !== -1 && el.slice(end).trim() === "";
}

/**
 * Blanks the `CustomTool` word of each `const|let <ident>: CustomTool[] = [ ... ]` whose
 * elements are all `defineTool(...)` calls or identifiers bound by `const x = defineTool(`.
 * Any other element leaves the mention in place, so the caller reports the scan incomplete.
 */
function allowAnnotatedToolArrays(skel: string): string {
  const out = skel.split("");
  const decl =
    /(?<![\w$.])(?:const|let)\s+([\w$]+)\s*:\s*(CustomTool)\s*\[\s*\]\s*=\s*\[/g;
  for (const m of skel.matchAll(decl)) {
    const open = m.index + m[0].length - 1;
    const end = skipGroup(skel, open);
    if (end === -1) continue;
    const body = skel.slice(open + 1, end - 1);
    // Split at top-level commas.
    const elements: string[] = [];
    let depth = 0;
    let from = 0;
    for (let k = 0; k < body.length; k++) {
      const c = body[k]!;
      if (c === "{" || c === "[" || c === "(") depth++;
      else if (c === "}" || c === "]" || c === ")") depth--;
      else if (c === "," && depth === 0) {
        elements.push(body.slice(from, k));
        from = k + 1;
      }
    }
    elements.push(body.slice(from));
    const items = elements.map((e) => e.trim());
    // A trailing comma leaves one empty last element; an empty element elsewhere is a hole.
    if (items.length > 0 && items[items.length - 1] === "") items.pop();
    const allowed = items.every((el) => {
      if (/^[\w$]+$/.test(el)) {
        const bound = new RegExp(
          `(?<![\\w$.])const\\s+${el.replace(/\$/g, "\\$")}\\s*=\\s*(?:[\\w$]+\\.)?defineTool(?![\\w$])`,
        );
        return bound.test(skel);
      }
      return isInlineDefineToolCall(el);
    });
    if (!allowed) continue;
    const at = m.index + m[0].indexOf("CustomTool", m[0].indexOf(":"));
    for (let k = at; k < at + "CustomTool".length; k++) out[k] = " ";
  }
  return out.join("");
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
    if (
      /(?<![\w$.])CustomTool(?![\w$])/.test(
        allowAnnotatedToolArrays(withoutImports),
      )
    ) {
      complete = false;
    }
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
