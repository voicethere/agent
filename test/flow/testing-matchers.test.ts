import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { Ajv } from "ajv";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runFlowCommand, type FlowCliIo } from "../../src/flow/cli-flow.js";
import { createFlowTestRun } from "../../src/flow/testing/index.js";
import {
  flowMatchers,
  registerFlowMatchers,
} from "../../src/flow/testing/jest.js";
import {
  formatJunit,
  matchEndedWith,
  matchHandledError,
  matchSaid,
  matchUnhandledError,
  matchVar,
  matchVisited,
  runFlowTests,
  TESTS_JSON_SCHEMA,
  validateTestsFile,
} from "../../src/flow/testing/index.js";

const model = { provider: "openrouter", model: "m", apiKeySecret: "AGENT_K" };

function flowDoc(): any {
  return {
    version: 1,
    start: "hi",
    models: { default: model },
    variables: { tableId: { type: "string" } },
    nodes: [
      { id: "hi", type: "speak", text: "Hello", next: "ask" },
      {
        id: "ask",
        type: "listen",
        timeoutMs: 8000,
        next: "lookup",
        onNoInput: "hi",
      },
      {
        id: "lookup",
        type: "http",
        method: "POST",
        url: "https://api.example.com/lookup",
        body: { q: "{{last.transcript}}" },
        map: { tableId: "/id" },
        next: "found",
        onError: "apology",
      },
      { id: "found", type: "speak", text: "Booked {{tableId}}", next: "done" },
      { id: "done", type: "end", reason: "completed" },
      { id: "apology", type: "speak", text: "Sorry", next: "failed" },
      { id: "failed", type: "end", reason: "apology" },
    ],
  };
}

const mocks: any = {
  version: 1,
  nodes: {
    lookup: [{ name: "available", http: { status: 200, body: { id: "T7" } } }],
  },
};

async function okRun() {
  const run = createFlowTestRun(flowDoc(), { mocks });
  await run.start();
  await run.say("table for two");
  return run;
}
async function failRun() {
  const run = createFlowTestRun(flowDoc(), {
    mocks,
    override: { lookup: { http: { error: "HTTP_TIMEOUT" } } },
  });
  await run.start();
  await run.say("table for two");
  return run;
}

describe("matchers", () => {
  it("visited: ordered subsequence, readable failure", () => {
    const p = ["hi", "ask", "lookup", "found"];
    expect(matchVisited(p, ["ask", "found"]).pass).toBe(true);
    expect(matchVisited(p, "lookup").pass).toBe(true);
    const bad = matchVisited(p, ["found", "ask"]);
    expect(bad.pass).toBe(false);
    expect(bad.message).toBe(
      "expected path to include `found`, `ask` in order, got hi -> ask -> lookup -> found (`ask` not found after the previous id)",
    );
    expect(matchVisited(p, "confirm").message).toContain(
      "got hi -> ask -> lookup -> found",
    );
  });

  it("said: string is a case-insensitive substring, regex is tested", () => {
    const r = ["Hello there", "Booked T7"];
    expect(matchSaid(r, "booked t7").pass).toBe(true);
    expect(matchSaid(r, /^hello/i).pass).toBe(true);
    expect(matchSaid(r, /g/g).pass).toBe(false);
    const bad = matchSaid(r, "goodbye");
    expect(bad.pass).toBe(false);
    expect(bad.message).toBe(
      'expected a reply matching "goodbye", got ["Hello there","Booked T7"]',
    );
  });

  it("ended, var, handled and unhandled errors", async () => {
    const ok = await okRun();
    expect(matchEndedWith(ok.ended, "completed").pass).toBe(true);
    expect(matchEndedWith(ok.ended, "apology").message).toBe(
      'expected the flow to end with "apology", it ended with "completed"',
    );
    expect(matchEndedWith(null, "x").message).toContain("has not ended");
    expect(matchVar(ok.vars, "tableId").pass).toBe(true);
    expect(matchVar(ok.vars, "tableId", "T7").pass).toBe(true);
    expect(matchVar(ok.vars, "tableId", "T8").message).toBe(
      'expected variable `tableId` to equal "T8", got "T7"',
    );
    expect(matchVar(ok.vars, "nope").message).toContain("to be set");

    const bad = await failRun();
    expect(matchHandledError(bad.errors, "lookup", "HTTP_TIMEOUT").pass).toBe(
      true,
    );
    expect(matchHandledError(bad.errors, "lookup", "OTHER").message).toContain(
      "lookup:HTTP_TIMEOUT",
    );
    expect(matchUnhandledError(bad.errors).pass).toBe(false);
    expect(matchUnhandledError(ok.errors).message).toBe(
      "expected an unhandled error, got no errors",
    );
    expect(matchEndedWith(bad.ended, "apology").pass).toBe(true);
  });

  it("jest adapter: typings cover global and @jest/globals expect", () => {
    const root = join(import.meta.dirname, "../..");
    const r = spawnSync(
      process.execPath,
      [
        join(root, "node_modules/typescript/bin/tsc"),
        "--noEmit",
        "-p",
        join(root, "tsconfig.test.json"),
      ],
      { cwd: root, encoding: "utf8" },
    );
    expect(r.stdout + r.stderr).not.toMatch(/jest-typing/);
    expect(r.status, r.stdout).toBe(0);
  }, 120_000);

  it("jest adapter: extends expect and works with a real run", async () => {
    const added: Record<string, unknown>[] = [];
    registerFlowMatchers({ extend: (m) => added.push(m as never) });
    expect(Object.keys(added[0]!).sort()).toEqual(
      [
        "toHaveEndedWith",
        "toHaveHandledError",
        "toHaveSaid",
        "toHaveUnhandledError",
        "toHaveVar",
        "toHaveVisited",
      ].sort(),
    );
    const run = await okRun();
    const r = flowMatchers.toHaveVisited.call({}, run, ["lookup", "found"]);
    expect(r.pass).toBe(true);
    expect(flowMatchers.toHaveVar.call({}, run, "tableId", "T7").pass).toBe(
      true,
    );
    const f = flowMatchers.toHaveSaid.call({}, run, "nope");
    expect(f.pass).toBe(false);
    expect(f.message()).toContain('expected a reply matching "nope"');
  });
});

describe("tests file", () => {
  const good = {
    version: 1,
    tests: [
      {
        name: "books a table",
        cases: { lookup: "available" },
        turns: [
          {
            say: "table for two",
            expect: { said: "booked t7", visited: ["lookup", "found"] },
          },
        ],
        expect: { ended: "completed", vars: { tableId: "T7" }, errors: [] },
      },
      {
        name: "timeout apologises",
        override: { lookup: { http: { error: "HTTP_TIMEOUT" } } },
        turns: [
          { say: "table for two", expect: { said: { regex: "^Sorry" } } },
        ],
        expect: {
          ended: "apology",
          errors: [{ nodeId: "lookup", code: "HTTP_TIMEOUT", handled: true }],
        },
      },
    ],
  };

  it("the committed schema file matches TESTS_JSON_SCHEMA and is exported", () => {
    const root = join(import.meta.dirname, "../..");
    expect(
      JSON.parse(
        readFileSync(
          join(root, "schema/voicethere.flow.tests.schema.json"),
          "utf8",
        ),
      ),
    ).toEqual(JSON.parse(JSON.stringify(TESTS_JSON_SCHEMA)));
    const req = createRequire(join(root, "package.json"));
    expect(req.resolve("@voicethere/agent/flow/tests-schema.json")).toMatch(
      /schema[\\/]voicethere\.flow\.tests\.schema\.json$/,
    );
  });

  it("validates a good file and rejects bad shapes with paths", () => {
    expect(validateTestsFile(good).ok).toBe(true);
    const bad = (v: unknown) => {
      const r = validateTestsFile(v);
      return r.ok ? [] : r.errors;
    };
    expect(bad({ version: 2, tests: [] })).toContain("/version: must be 1");
    expect(bad({ version: 1, tests: [{ name: "a", turns: [{}] }] })).toEqual([
      '/tests/0/turns/0: needs exactly one of "say" or "silence": true',
    ]);
    expect(
      bad({
        version: 1,
        tests: [
          {
            name: "a",
            turns: [{ say: "x", expect: { said: { regex: "(" } } }],
          },
        ],
      })[0],
    ).toContain("regex is not a valid pattern");
    expect(
      bad({
        version: 1,
        tests: [{ name: "a", turns: [{ say: "x" }], extra: 1 }],
      })[0],
    ).toContain('unknown property "extra"');
    expect(
      bad({
        version: 1,
        tests: [
          { name: "a", turns: [{ say: "x" }] },
          { name: "a", turns: [{ say: "x" }] },
        ],
      })[0],
    ).toContain("duplicate");
  });

  it("schema and validateTestsFile agree on every fixture", () => {
    // Validator-only checks (not expressible in the schema): `said.regex` must
    // compile, and test names must be unique.
    const root = join(import.meta.dirname, "../..");
    const schema = JSON.parse(
      readFileSync(
        join(root, "schema/voicethere.flow.tests.schema.json"),
        "utf8",
      ),
    );
    const ajv = new Ajv({ allErrors: true });
    const validate = ajv.compile(schema);
    const t = (over: object) => ({
      version: 1,
      tests: [{ name: "a", turns: [{ say: "x" }], ...over }],
    });
    const fixtures: unknown[] = [
      good,
      { version: 2, tests: [] },
      { version: 1, tests: [{ name: "a", turns: [{}] }] },
      t({ extra: 1 }),
      t({ turns: [{ say: "x", silence: true }] }),
      t({ turns: [{ say: "x", expect: { said: { regex: 1 } } }] }),
      t({ turns: [{ say: "x", expect: { errors: [{ code: "X" }] } }] }),
      t({ channel: "sms" }),
      t({ turns: [] }),
      t({ turns: [{ silence: true }] }),
    ];
    for (const f of fixtures)
      expect(validate(f), JSON.stringify(f)).toBe(validateTestsFile(f).ok);
    expect(validate(good)).toBe(true);
  });

  it("runs scenarios: one passes, one fails with a readable message", async () => {
    const v = validateTestsFile({
      version: 1,
      tests: [
        good.tests[0],
        {
          name: "wrong expectation",
          cases: { lookup: "available" },
          turns: [{ say: "x", expect: { said: "goodbye" } }],
          expect: {
            ended: "apology",
            vars: { tableId: "T9" },
            errors: [{ nodeId: "lookup" }],
          },
        },
        {
          name: "unknown case",
          cases: { lookup: "nope" },
          turns: [{ say: "x" }],
        },
      ],
    });
    if (!v.ok) throw new Error(v.errors.join());
    const res = await runFlowTests(v.file, flowDoc(), { mocks });
    expect(res.map((r) => [r.name, r.ok])).toEqual([
      ["books a table", true],
      ["wrong expectation", false],
      ["unknown case", false],
    ]);
    expect(res[1]!.failures).toEqual([
      'turn 1: expected a reply matching "goodbye", got ["Booked T7"]',
      'test: expected the flow to end with "apology", it ended with "completed"',
      'test: expected variable `tableId` to equal "T9", got "T7"',
      "test: expected an error at `lookup`, got no errors",
    ]);
    expect(res[2]!.failures[0]).toMatch(/^CASE_UNKNOWN: /);
    const bare = await runFlowTests(
      { version: 1, tests: [{ name: "missing mock", turns: [{ say: "x" }] }] },
      flowDoc(),
    );
    expect(bare[0]!.ok).toBe(false);
    expect(bare[0]!.failures[0]).toMatch(/^MOCK_MISSING: .*lookup/);
  });

  it("filter keeps matching names; the timeout scenario passes", async () => {
    const v = validateTestsFile(good);
    if (!v.ok) throw new Error();
    const res = await runFlowTests(v.file, flowDoc(), {
      mocks,
      filter: "timeout",
    });
    expect(res).toEqual([
      { name: "timeout apologises", ok: true, failures: [] },
    ]);
  });

  it("junit: counts, escaping, failure body", () => {
    const x = formatJunit([
      { name: 'a "q" <b>', ok: true, failures: [] },
      { name: "c", ok: false, failures: ["turn 1: x & y", "second"] },
    ]);
    expect(x).toContain(
      '<testsuite name="voicethere-flow" tests="2" failures="1">',
    );
    expect(x).toContain('name="a &quot;q&quot; &lt;b&gt;"/>');
    expect(x).toContain(
      '<failure message="turn 1: x &amp; y">turn 1: x &amp; y\nsecond</failure>',
    );
  });
});

describe("flow test (CLI)", () => {
  let dir: string;
  let out: string;
  let err: string;
  const io = (): FlowCliIo => ({
    out: (t) => void (out += t),
    err: (t) => void (err += t),
    env: {},
    cwd: dir,
  });
  const w = (f: string, v: unknown) =>
    writeFileSync(join(dir, f), typeof v === "string" ? v : JSON.stringify(v));
  const cli = (...a: string[]) => runFlowCommand(["test", ...a], io());

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "flow-test-cli-"));
    out = err = "";
    w("voicethere.flow.json", flowDoc());
    w("voicethere.flow.mocks.json", mocks);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const passing = {
    version: 1,
    tests: [
      {
        name: "books",
        turns: [{ say: "x", expect: { said: "Booked T7" } }],
        expect: { ended: "completed" },
      },
    ],
  };

  it("exit 0 and a summary when all pass", async () => {
    w("voicethere.flow.tests.json", passing);
    expect(await cli()).toBe(0);
    expect(out).toBe("PASS books\n1 passed, 0 failed\n");
  });

  it("exit 1 and the failure text when a scenario fails", async () => {
    w("voicethere.flow.tests.json", {
      version: 1,
      tests: [
        passing.tests[0],
        { name: "bad", turns: [{ say: "x", expect: { said: "nope" } }] },
      ],
    });
    expect(await cli()).toBe(1);
    expect(out).toContain(
      'PASS books\nFAIL bad\n  turn 1: expected a reply matching "nope"',
    );
    expect(out).toContain("1 passed, 1 failed");
  });

  it("--filter runs one scenario; no match exits 1 with a note", async () => {
    w("voicethere.flow.tests.json", passing);
    expect(await cli("--filter", "zzz")).toBe(1);
    expect(err).toContain("no tests matched --filter zzz");
    err = "";
    expect(await cli("--filter", "book")).toBe(0);
    expect(err).toBe("");
  });

  it("exit 2 for a missing, non-JSON or invalid tests file", async () => {
    expect(await cli()).toBe(2);
    expect(err).toContain("cannot read voicethere.flow.tests.json");
    err = "";
    w("voicethere.flow.tests.json", "{nope");
    expect(await cli()).toBe(2);
    expect(err).toContain("not valid JSON");
    err = "";
    w("voicethere.flow.tests.json", {
      version: 1,
      tests: [{ name: "a", turns: [] }],
    });
    expect(await cli()).toBe(2);
    expect(err).toContain("/tests/0/turns: needs at least one turn");
  });

  it("--file reads another path; an invalid flow exits 1", async () => {
    w("other.json", passing);
    expect(await cli("--file", "other.json")).toBe(0);
    const doc = flowDoc();
    doc.nodes[0].next = "ghost";
    w("voicethere.flow.json", doc);
    out = "";
    expect(await cli("--file", "other.json")).toBe(1);
    expect(err).toContain("FLOW_UNKNOWN_TARGET");
  });

  it("--reporter junit prints only XML on stdout", async () => {
    w("voicethere.flow.tests.json", passing);
    expect(await cli("--reporter", "junit")).toBe(0);
    expect(
      out.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<testsuites>'),
    ).toBe(true);
    expect(out).toContain('tests="1" failures="0"');
    expect(await cli("--reporter", "tap")).toBe(1);
    expect(
      readFileSync(join(dir, "voicethere.flow.tests.json"), "utf8").length,
    ).toBeGreaterThan(0);
  });

  it("--help lists flow test", async () => {
    out = "";
    await runFlowCommand(["--help"], io());
    expect(out).toContain("flow test");
  });
});
