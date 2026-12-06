/**
 * `voicethere.flow.tests.json`: scenarios run through `createFlowTestRun`
 * without a test framework. Browser-safe (the editor runs it too).
 */
import type { FlowMocks, FlowTraceEvent } from "../core/index.js";
import {
  matchEndedWith,
  matchSaid,
  matchVisited,
  deepEqual,
  type MatcherRun,
} from "./matchers.js";
import {
  createFlowTestRun,
  FlowTestError,
  type FlowTestHttp,
  type FlowTestRun,
  type FlowTestRunOptions,
} from "./run.js";

export const DEFAULT_TESTS_FILE = "voicethere.flow.tests.json";

export type FlowTestSaid = string | { regex: string };

export interface FlowTestExpect {
  /** Case-insensitive substring, or `{ regex }`. Any reply of the turn (test level: of the whole run) may match. */
  said?: FlowTestSaid;
  /** Ordered subsequence of the nodes entered (this turn; test level: whole run). */
  visited?: string[];
  /** End reason. */
  ended?: string;
  /** Each listed variable deep-equals the value. */
  vars?: Record<string, unknown>;
  /** `[]`: no error at all. Otherwise each entry must match an error of the run. */
  errors?: { nodeId: string; code?: string; handled?: boolean }[];
  /**
   * Ordered language switches of the run: the target of every successful
   * switch around a sub-flow call, restores included. `[]`: no switch at all.
   */
  languages?: string[];
}

export interface FlowTestTurnSpec {
  say?: string;
  /** Fires the listen no-input timer instead of saying something. */
  silence?: true;
  language?: string;
  expect?: FlowTestExpect;
}

export interface FlowTestSpec {
  name: string;
  cases?: Record<string, string>;
  override?: FlowTestRunOptions["override"];
  vars?: Record<string, unknown>;
  channel?: "voice" | "chat";
  turns: FlowTestTurnSpec[];
  expect?: FlowTestExpect;
}

export interface FlowTestsFile {
  version: 1;
  tests: FlowTestSpec[];
}

export interface FlowTestResult {
  name: string;
  ok: boolean;
  failures: string[];
}

const EXPECT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    said: {
      oneOf: [
        { type: "string" },
        {
          type: "object",
          additionalProperties: false,
          required: ["regex"],
          properties: { regex: { type: "string" } },
        },
      ],
    },
    visited: { type: "array", items: { type: "string" } },
    ended: { type: "string" },
    vars: { type: "object" },
    languages: { type: "array", items: { type: "string" } },
    errors: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["nodeId"],
        properties: {
          nodeId: { type: "string" },
          code: { type: "string" },
          handled: { type: "boolean" },
        },
      },
    },
  },
} as const;

export const TESTS_JSON_SCHEMA = {
  $schema: "http://json-schema.org/draft-07/schema#",
  title: "VoiceThere flow tests",
  type: "object",
  additionalProperties: false,
  required: ["version", "tests"],
  properties: {
    $schema: { type: "string" },
    version: { const: 1 },
    tests: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "turns"],
        properties: {
          name: { type: "string", minLength: 1 },
          cases: { type: "object", additionalProperties: { type: "string" } },
          override: {
            type: "object",
            additionalProperties: { type: "object" },
          },
          vars: { type: "object" },
          channel: { enum: ["voice", "chat"] },
          turns: {
            type: "array",
            minItems: 1,
            items: {
              type: "object",
              additionalProperties: false,
              properties: {
                say: { type: "string" },
                silence: { const: true },
                language: { type: "string" },
                expect: EXPECT_SCHEMA,
              },
              oneOf: [{ required: ["say"] }, { required: ["silence"] }],
            },
          },
          expect: EXPECT_SCHEMA,
        },
      },
    },
  },
} as const;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function checkKeys(
  o: Obj,
  allowed: string[],
  at: string,
  errs: string[],
): void {
  for (const k of Object.keys(o))
    if (!allowed.includes(k)) errs.push(`${at}: unknown property "${k}"`);
}

function checkExpect(v: unknown, at: string, errs: string[]): void {
  if (!isObj(v)) return void errs.push(`${at}: must be an object`);
  checkKeys(
    v,
    ["said", "visited", "ended", "vars", "errors", "languages"],
    at,
    errs,
  );
  if (v.said !== undefined) {
    const s = v.said;
    if (isObj(s)) {
      checkKeys(s, ["regex"], `${at}/said`, errs);
      if (typeof s.regex !== "string")
        errs.push(`${at}/said: regex must be a string`);
      else
        try {
          new RegExp(s.regex);
        } catch {
          errs.push(`${at}/said: regex is not a valid pattern`);
        }
    } else if (typeof s !== "string")
      errs.push(`${at}/said: must be a string or { regex }`);
  }
  if (
    v.visited !== undefined &&
    !(Array.isArray(v.visited) && v.visited.every((x) => typeof x === "string"))
  )
    errs.push(`${at}/visited: must be an array of node ids`);
  if (v.ended !== undefined && typeof v.ended !== "string")
    errs.push(`${at}/ended: must be a string`);
  if (v.vars !== undefined && !isObj(v.vars))
    errs.push(`${at}/vars: must be an object`);
  if (
    v.languages !== undefined &&
    !(
      Array.isArray(v.languages) &&
      v.languages.every((x) => typeof x === "string")
    )
  )
    errs.push(`${at}/languages: must be an array of language codes`);
  if (v.errors !== undefined) {
    if (!Array.isArray(v.errors)) errs.push(`${at}/errors: must be an array`);
    else
      v.errors.forEach((e, i) => {
        const p = `${at}/errors/${i}`;
        if (!isObj(e) || typeof e.nodeId !== "string")
          return void errs.push(`${p}: needs a nodeId`);
        checkKeys(e, ["nodeId", "code", "handled"], p, errs);
        if (e.code !== undefined && typeof e.code !== "string")
          errs.push(`${p}/code: must be a string`);
        if (e.handled !== undefined && typeof e.handled !== "boolean")
          errs.push(`${p}/handled: must be a boolean`);
      });
  }
}

export function validateTestsFile(
  value: unknown,
): { ok: true; file: FlowTestsFile } | { ok: false; errors: string[] } {
  const errs: string[] = [];
  if (!isObj(value)) return { ok: false, errors: ["/: must be an object"] };
  checkKeys(value, ["$schema", "version", "tests"], "/", errs);
  if (value.version !== 1) errs.push("/version: must be 1");
  if (!Array.isArray(value.tests)) errs.push("/tests: must be an array");
  else {
    const names = new Set<string>();
    value.tests.forEach((t, i) => {
      const at = `/tests/${i}`;
      if (!isObj(t)) return void errs.push(`${at}: must be an object`);
      checkKeys(
        t,
        ["name", "cases", "override", "vars", "channel", "turns", "expect"],
        at,
        errs,
      );
      if (typeof t.name !== "string" || t.name === "")
        errs.push(`${at}/name: must be a non-empty string`);
      else if (names.has(t.name))
        errs.push(`${at}/name: duplicate "${t.name}"`);
      else names.add(t.name);
      if (
        t.cases !== undefined &&
        !(
          isObj(t.cases) &&
          Object.values(t.cases).every((x) => typeof x === "string")
        )
      )
        errs.push(`${at}/cases: must map node ids to case names`);
      if (
        t.override !== undefined &&
        !(isObj(t.override) && Object.values(t.override).every(isObj))
      )
        errs.push(`${at}/override: must map node ids to mock answers`);
      if (t.vars !== undefined && !isObj(t.vars))
        errs.push(`${at}/vars: must be an object`);
      if (
        t.channel !== undefined &&
        t.channel !== "voice" &&
        t.channel !== "chat"
      )
        errs.push(`${at}/channel: must be "voice" or "chat"`);
      if (!Array.isArray(t.turns) || t.turns.length === 0)
        errs.push(`${at}/turns: needs at least one turn`);
      else
        t.turns.forEach((u, j) => {
          const p = `${at}/turns/${j}`;
          if (!isObj(u)) return void errs.push(`${p}: must be an object`);
          checkKeys(u, ["say", "silence", "language", "expect"], p, errs);
          const hasSay = typeof u.say === "string";
          const hasSilence = u.silence === true;
          if (hasSay === hasSilence)
            errs.push(`${p}: needs exactly one of "say" or "silence": true`);
          if (u.silence !== undefined && u.silence !== true)
            errs.push(`${p}/silence: must be true`);
          if (u.language !== undefined && typeof u.language !== "string")
            errs.push(`${p}/language: must be a string`);
          if (u.expect !== undefined)
            checkExpect(u.expect, `${p}/expect`, errs);
        });
      if (t.expect !== undefined) checkExpect(t.expect, `${at}/expect`, errs);
    });
  }
  return errs.length
    ? { ok: false, errors: errs }
    : { ok: true, file: value as unknown as FlowTestsFile };
}

const said = (s: FlowTestSaid): string | RegExp =>
  typeof s === "string" ? s : new RegExp(s.regex);

function check(
  e: FlowTestExpect,
  scope: { replies: string[]; path: string[]; trace: FlowTraceEvent[] },
  run: MatcherRun & Pick<FlowTestRun, "trace">,
  label: string,
  failures: string[],
): void {
  const f = (m: { pass: boolean; message: string }) => {
    if (!m.pass) failures.push(`${label}: ${m.message}`);
  };
  if (e.said !== undefined) f(matchSaid(scope.replies, said(e.said)));
  if (e.visited !== undefined) f(matchVisited(scope.path, e.visited));
  if (e.ended !== undefined) f(matchEndedWith(run.ended, e.ended));
  for (const [k, v] of Object.entries(e.vars ?? {}))
    if (!deepEqual(run.vars[k], v))
      failures.push(
        `${label}: expected variable \`${k}\` to equal ${JSON.stringify(v)}, got ${JSON.stringify(run.vars[k]) ?? "undefined"}`,
      );
  if (e.languages !== undefined) {
    const have = scope.trace.flatMap((x) =>
      x.language ? [x.language.to] : [],
    );
    if (JSON.stringify(have) !== JSON.stringify(e.languages))
      failures.push(
        `${label}: expected language switches [${e.languages.join(", ")}], got [${have.join(", ")}]`,
      );
  }
  if (e.errors !== undefined) {
    const have = run.errors;
    const show = have.length
      ? have
          .map((x) => `${x.nodeId}:${x.code}${x.handled ? "" : " (unhandled)"}`)
          .join(", ")
      : "no errors";
    if (e.errors.length === 0) {
      if (have.length)
        failures.push(`${label}: expected no errors, got ${show}`);
    } else
      for (const want of e.errors)
        if (
          !have.some(
            (x) =>
              x.nodeId === want.nodeId &&
              (want.code === undefined || x.code === want.code) &&
              (want.handled === undefined || x.handled === want.handled),
          )
        )
          failures.push(
            `${label}: expected an error at \`${want.nodeId}\`${want.code ? ` (${want.code})` : ""}, got ${show}`,
          );
  }
}

export interface RunFlowTestsOptions {
  mocks?: FlowMocks;
  /** Keeps tests whose name contains this text. */
  filter?: string;
  /** Real http for every test (node entry's `realHttp()`). Default: mocks only. */
  http?: FlowTestHttp;
}

/** Runs every (filtered) scenario against `flow`. Never throws for a failing scenario. */
export async function runFlowTests(
  file: FlowTestsFile,
  flow: unknown,
  opts: RunFlowTestsOptions = {},
): Promise<FlowTestResult[]> {
  const results: FlowTestResult[] = [];
  const tests = file.tests.filter(
    (t) => opts.filter === undefined || t.name.includes(opts.filter),
  );
  for (const t of tests) {
    const failures: string[] = [];
    let run: FlowTestRun | undefined;
    try {
      run = createFlowTestRun(flow, {
        ...(opts.mocks ? { mocks: opts.mocks } : {}),
        ...(t.cases ? { cases: t.cases } : {}),
        ...(t.override ? { override: t.override } : {}),
        ...(t.vars ? { vars: t.vars } : {}),
        ...(t.channel ? { channel: t.channel } : {}),
        ...(opts.http ? { http: opts.http } : {}),
      });
      await run.start();
      for (const [i, u] of t.turns.entries()) {
        const before = run.trace.length;
        const turn =
          u.silence === true
            ? await run.silence()
            : await run.say(u.say!, u.language ? { language: u.language } : {});
        if (u.expect)
          check(
            u.expect,
            { ...turn, trace: run.trace.slice(before) },
            run,
            `turn ${i + 1}`,
            failures,
          );
      }
      if (t.expect) check(t.expect, run, run, "test", failures);
    } catch (e) {
      failures.push(
        e instanceof FlowTestError
          ? `${e.code}: ${e.message}`
          : `error: ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      run?.stop();
    }
    results.push({ name: t.name, ok: failures.length === 0, failures });
  }
  return results;
}

const xml = (s: string): string =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    // XML 1.0 forbids most control characters.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "?");

/** JUnit XML (one suite) for CI report viewers. */
export function formatJunit(
  results: FlowTestResult[],
  suite = "voicethere-flow",
): string {
  const failed = results.filter((r) => !r.ok).length;
  const cases = results
    .map((r) =>
      r.ok
        ? `    <testcase classname="${xml(suite)}" name="${xml(r.name)}"/>`
        : `    <testcase classname="${xml(suite)}" name="${xml(r.name)}">\n      <failure message="${xml(r.failures[0] ?? "failed")}">${xml(r.failures.join("\n"))}</failure>\n    </testcase>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites>\n  <testsuite name="${xml(suite)}" tests="${results.length}" failures="${failed}">\n${cases}\n  </testsuite>\n</testsuites>\n`;
}
