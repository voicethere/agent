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
const REGEX_PRECEDERS = "(,=:[!&|?{};+-*%<>~^";
/** Preceders after which a regex literal is lexed. After the others the scan gives up. */
const REGEX_LEXABLE = "(,=:[!&|?;";

/**
 * End index (the closing `/`) of a simple regex literal opened at `open`, or -1 when it is not
 * simple: it crosses a line, or contains a quote, a backtick, an escaped slash or `/*`.
 * Those are the bodies that could fool this scan, so they stay "unsure".
 */
function simpleRegexEnd(src: string, open: number): number {
  let inClass = false;
  for (let j = open + 1; j < src.length; j++) {
    const ch = src[j]!;
    if (ch === "\n") return -1;
    if (ch === "\\") {
      if (src[j + 1] === "/" || src[j + 1] === "\n" || j + 1 >= src.length)
        return -1;
      j++;
    } else if (ch === '"' || ch === "'" || ch === "`") return -1;
    else if (ch === "[") inClass = true;
    else if (ch === "]") inClass = false;
    else if (ch === "/" && !inClass)
      return src[j + 1] === "*" || j === open + 1 ? -1 : j;
    else if (ch === "*" && src[j - 1] === "/") return -1;
  }
  return -1;
}
const REGEX_KEYWORDS = new Set([
  "return",
  "typeof",
  "case",
  "do",
  "else",
  "in",
  "of",
  "void",
  "yield",
  "await",
  "delete",
  "new",
  "throw",
]);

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
      // An unterminated block comment hides the rest of the file: give up on it.
      if (end === -1) return { text: out.join(""), ok: false };
      blank(i, end + 2);
      i = end + 2;
    } else if (c === "/") {
      // A `/` is a division or the start of a regex literal. A regex body can hide quotes and
      // comment openers, so it is lexed only when simple; anything unsure gives up on the file.
      const giveUp = { text: out.join(""), ok: false };
      let p = i - 1;
      while (p >= 0 && /\s/.test(out[p]!)) p--;
      if (p < 0) return giveUp;
      const prev = out[p]!;
      let regex: boolean;
      if (REGEX_PRECEDERS.includes(prev)) {
        if (!REGEX_LEXABLE.includes(prev)) return giveUp;
        regex = true;
      } else if (/[\w$]/.test(prev)) {
        let w = p;
        while (w >= 0 && /[\w$]/.test(out[w]!)) w--;
        regex = REGEX_KEYWORDS.has(out.slice(w + 1, p + 1).join(""));
      } else if (prev === ")" || prev === "]" || /["'`]/.test(prev)) {
        regex = false;
      } else {
        return giveUp;
      }
      if (regex) {
        const end = simpleRegexEnd(src, i);
        if (end === -1) return giveUp;
        blank(i + 1, end);
        i = end + 1;
      } else {
        // A division is the only `/` on its line. A second `/` may belong to a regex literal
        // this scan took for a division (after `)` or `]`), so it is unsure.
        const eol = src.indexOf("\n", i + 1);
        if (src.slice(i + 1, eol === -1 ? src.length : eol).includes("/")) {
          return giveUp;
        }
        i++;
      }
    } else if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < src.length && src[j] !== c) {
        if (c === "`" && src[j] === "$" && src[j + 1] === "{") {
          // A template expression may hold its own strings and templates, which this scan
          // does not lex: a backtick inside one is unsure.
          let d = 0;
          for (; j < src.length; j++) {
            if (src[j] === "`") return { text: out.join(""), ok: false };
            if (src[j] === "{") d++;
            else if (src[j] === "}" && --d === 0) break;
          }
          j++;
          continue;
        }
        if (src[j] === "\\") j++;
        else if (c !== "`" && src[j] === "\n") break;
        j++;
      }
      // A quoted string cannot cross a newline. If it does, this was a regex literal or
      // something else the scan does not understand: give up on the file.
      if (c !== "`" && (j >= src.length || src[j] !== c)) {
        return { text: out.join(""), ok: false };
      }
      // An unterminated template swallowed the rest of the file.
      if (c === "`" && j >= src.length) {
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
  // A spread at the top level of the object may carry or override `name`.
  let d = 0;
  for (let k = brace; k < skel.length; k++) {
    const c = skel[k]!;
    if (c === "{" || c === "[" || c === "(") d++;
    else if (c === "}" || c === "]" || c === ")") {
      d--;
      if (d === 0) break;
    } else if (d === 1 && c === "." && skel.startsWith("...", k)) {
      let p = k - 1;
      while (p >= 0 && /\s/.test(skel[p]!)) p--;
      if (skel[p] === "{" || skel[p] === ",") return { kind: "dynamic" };
    }
  }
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
          `(?<![\\w$.])const\\s+${el.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*=\\s*(?:[\\w$]+\\.)?defineTool(?![\\w$])`,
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

/**
 * True when an object member has a computed key: a `[` after `{`, `,` or a member modifier
 * whose matching `]` is followed by `:` or `(`. A nested array (`[[a], [b]]`) is not one.
 */
function hasComputedKey(skel: string): boolean {
  for (let k = skel.indexOf("["); k !== -1; k = skel.indexOf("[", k + 1)) {
    let p = k - 1;
    while (p >= 0 && /\s/.test(skel[p]!)) p--;
    const prev = skel[p];
    const modifier = /(?<![\w$.])(?:async|get|set|static)$/.test(
      skel.slice(0, p + 1),
    );
    if (prev !== "{" && prev !== "," && prev !== "*" && !modifier) continue;
    const end = skipGroup(skel, k);
    if (end === -1) return true;
    const after = skel[skipSpace(skel, end)];
    if (after === ":" || after === "(") return true;
  }
  return false;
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
    // Imports blanked to spaces of equal length, so offsets stay aligned. Only a plain
    // import statement is blanked: no `(` between `import` and `from`.
    const noImports = skel.replace(
      /\bimport\b[\s\w$*,{}]*?\bfrom\s*(['"])\s*\1/g,
      (m) => m.replace(/[^\n]/g, " "),
    );
    // Plain-object tools (`CustomTool`) need no defineTool call.
    if (
      /(?<![\w$.])CustomTool(?![\w$])/.test(allowAnnotatedToolArrays(noImports))
    ) {
      complete = false;
    }
    // A quoted or computed `handler` key is not counted below.
    if (/(["'`])handler\1/.test(file.content)) complete = false;
    // A computed key or a unicode escape in an identifier can spell `handler` or `name`.
    if (hasComputedKey(skel) || skel.includes("\\u")) complete = false;
    const handlers = (noImports.match(/(?<![\w$.])handler\s*[:(,}]/g) ?? [])
      .length;
    let calls = 0;
    for (const match of noImports.matchAll(/(?<![\w$])defineTool(?![\w$])/g)) {
      let i = skipSpace(noImports, match.index + match[0].length);
      if (noImports[i] === "<") {
        i = skipAngles(noImports, i);
        if (i === -1) {
          complete = false;
          continue;
        }
        i = skipSpace(noImports, i);
      }
      if (noImports[i] !== "(") {
        // Assigned, destructured, re-exported or otherwise used: calls may go unseen.
        complete = false;
        continue;
      }
      calls++;
      const brace = skipSpace(noImports, i + 1);
      if (noImports[brace] !== "{") {
        complete = false;
        continue;
      }
      const found = nameOfCall(file.content, noImports, brace);
      if (found.kind === "literal") names.add(found.name);
      else complete = false;
    }
    // `handler` is required by both `defineTool` and `CustomTool`; more of them than calls
    // means tools defined some other way.
    if (handlers > calls) complete = false;
  }
  return { names: [...names].sort(), complete };
}
