/**
 * Assertion logic behind the jest/vitest matchers and the declarative tests
 * file. Pure and browser-safe: each function returns `{ pass, message }`,
 * where `message` describes the outcome for a *failed* check (for `.not`
 * the jest adapter builds its own text).
 */
import type { FlowTestRun } from "./run.js";

export type MatcherRun = Pick<
  FlowTestRun,
  "path" | "replies" | "vars" | "ended" | "errors"
>;

export interface MatchResult {
  pass: boolean;
  message: string;
}

const show = (v: unknown): string => {
  try {
    return JSON.stringify(v) ?? String(v);
  } catch {
    return String(v);
  }
};

const listPath = (p: string[]): string =>
  p.length ? p.join(" -> ") : "(empty)";

export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return (
    ka.length === kb.length &&
    ka.every(
      (k) =>
        Object.hasOwn(b, k) &&
        deepEqual(
          (a as Record<string, unknown>)[k],
          (b as Record<string, unknown>)[k],
        ),
    )
  );
}

/** `ids` is an ordered subsequence of `path` (other nodes may sit between). */
export function matchVisited(
  path: string[],
  ids: string | string[],
): MatchResult {
  const want = Array.isArray(ids) ? ids : [ids];
  let at = 0;
  for (const id of want) {
    const i = path.indexOf(id, at);
    if (i < 0)
      return {
        pass: false,
        message: `expected path to include ${want.map((x) => `\`${x}\``).join(", ")} in order, got ${listPath(path)} (\`${id}\` not found${at > 0 ? " after the previous id" : ""})`,
      };
    at = i + 1;
  }
  return {
    pass: true,
    message: `expected path not to include ${want.map((x) => `\`${x}\``).join(", ")} in order, got ${listPath(path)}`,
  };
}

/** A string is a case-insensitive substring; a RegExp is tested as given. Any reply may match. */
export function matchSaid(
  replies: string[],
  expected: string | RegExp,
): MatchResult {
  const hit = replies.some((r) =>
    typeof expected === "string"
      ? r.toLowerCase().includes(expected.toLowerCase())
      : new RegExp(expected.source, expected.flags.replace(/[gy]/g, "")).test(
          r,
        ),
  );
  const what =
    typeof expected === "string" ? `"${expected}"` : String(expected);
  return {
    pass: hit,
    message: hit
      ? `expected replies not to include ${what}, got ${show(replies)}`
      : `expected a reply matching ${what}, got ${show(replies)}`,
  };
}

export function matchEndedWith(
  ended: { reason: string } | null,
  reason: string,
): MatchResult {
  const pass = ended?.reason === reason;
  return {
    pass,
    message: pass
      ? `expected the flow not to end with "${reason}"`
      : `expected the flow to end with "${reason}", ${ended ? `it ended with "${ended.reason}"` : "it has not ended"}`,
  };
}

const errLine = (e: { nodeId: string; code: string; handled: boolean }) =>
  `${e.nodeId}:${e.code}${e.handled ? "" : " (unhandled)"}`;

export function matchHandledError(
  errors: MatcherRun["errors"],
  nodeId: string,
  code?: string,
): MatchResult {
  const pass = errors.some(
    (e) =>
      e.handled &&
      e.nodeId === nodeId &&
      (code === undefined || e.code === code),
  );
  const what = `a handled error at \`${nodeId}\`${code ? ` with code ${code}` : ""}`;
  return {
    pass,
    message: pass
      ? `expected no ${what}`
      : `expected ${what}, got ${errors.length ? errors.map(errLine).join(", ") : "no errors"}`,
  };
}

export function matchUnhandledError(
  errors: MatcherRun["errors"],
  code?: string,
): MatchResult {
  const pass = errors.some(
    (e) => !e.handled && (code === undefined || e.code === code),
  );
  const what = `an unhandled error${code ? ` with code ${code}` : ""}`;
  return {
    pass,
    message: pass
      ? `expected no ${what}`
      : `expected ${what}, got ${errors.length ? errors.map(errLine).join(", ") : "no errors"}`,
  };
}

/** With `value` omitted, only checks the variable is set (not undefined). */
export function matchVar(
  vars: Record<string, unknown>,
  name: string,
  ...value: [] | [unknown]
): MatchResult {
  const has = vars[name] !== undefined;
  if (value.length === 0)
    return {
      pass: has,
      message: has
        ? `expected variable \`${name}\` not to be set, got ${show(vars[name])}`
        : `expected variable \`${name}\` to be set, variables: ${Object.keys(vars).join(", ") || "(none)"}`,
    };
  const pass = deepEqual(vars[name], value[0]);
  return {
    pass,
    message: pass
      ? `expected variable \`${name}\` not to equal ${show(value[0])}`
      : `expected variable \`${name}\` to equal ${show(value[0])}, got ${show(vars[name])}`,
  };
}
