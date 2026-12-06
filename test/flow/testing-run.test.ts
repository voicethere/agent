import { createServer, type Server } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import nock from "nock";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  createFlowTestRun,
  FlowTestError,
  runFlowTests,
  validateTestsFile,
} from "../../src/flow/testing/index.js";
import { loadFlowFiles, realHttp } from "../../src/flow/testing/node.js";
import { installAgentIpc } from "../helpers/agent-ipc.js";

const model = { provider: "openrouter", model: "m", apiKeySecret: "AGENT_K" };

function bookingFlow(): any {
  return {
    version: 1,
    start: "hi",
    models: { default: model },
    variables: {
      tableId: { type: "string" },
    },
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
        headers: { "X-Test": "abc" },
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

const bookingMocks: any = {
  version: 1,
  nodes: {
    lookup: [
      {
        name: "available",
        http: { status: 200, body: { id: "T7" } },
      },
      { name: "full", http: { status: 404, body: {} } },
    ],
  },
};

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return (e as FlowTestError).code;
  }
  return undefined;
}

const API = "https://api.example.com";

describe("createFlowTestRun", () => {
  it("runs the real interpreter: replies, path, vars, end reason", async () => {
    const run = createFlowTestRun(bookingFlow(), {
      mocks: bookingMocks,
    });
    const t0 = await run.start();
    expect(t0.replies).toEqual(["Hello"]);
    expect(t0.ended).toBeNull();
    const t1 = await run.say("a table for two");
    expect(t1.replies).toEqual(["Booked T7"]);
    expect(t1.path).toEqual(["lookup", "found", "done"]);
    expect(t1.ended).toEqual({ reason: "completed" });
    expect(run.replies).toEqual(["Hello", "Booked T7"]);
    expect(run.path).toEqual(["hi", "ask", "lookup", "found", "done"]);
    expect(run.vars["tableId"]).toBe("T7");
    expect(run.ended).toEqual({ reason: "completed" });
    expect(run.errors).toEqual([]);
    expect(run.trace.length).toBeGreaterThan(0);
  });

  it("a named case per node drives the onError edge and is reported as handled", async () => {
    const run = createFlowTestRun(bookingFlow(), {
      mocks: bookingMocks,
      cases: { lookup: "full" },
    });
    await run.start();
    await run.say("table");
    expect(run.replies).toEqual(["Hello", "Sorry"]);
    expect(run.ended).toEqual({ reason: "apology" });
    expect(run.errors).toEqual([
      { nodeId: "lookup", code: "HTTP_404", handled: true },
    ]);
  });

  it("an inline override wins over a named case", async () => {
    const run = createFlowTestRun(bookingFlow(), {
      mocks: bookingMocks,
      cases: { lookup: "available" },
      override: { lookup: { http: { error: "HTTP_TIMEOUT" } } },
    });
    await run.start();
    await run.say("table");
    expect(run.errors[0]).toEqual({
      nodeId: "lookup",
      code: "HTTP_TIMEOUT",
      handled: true,
    });
    expect(run.ended).toEqual({ reason: "apology" });
  });

  it("an unknown case name fails with CASE_UNKNOWN", () => {
    expect(
      codeOf(() =>
        createFlowTestRun(bookingFlow(), {
          mocks: bookingMocks,
          cases: { lookup: "nope" },
        }),
      ),
    ).toBe("CASE_UNKNOWN");
  });

  it("a node without a mock answer fails with MOCK_MISSING naming the node", async () => {
    const run = createFlowTestRun(bookingFlow());
    await run.start();
    const err = await run.say("table").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FlowTestError);
    expect((err as FlowTestError).code).toBe("MOCK_MISSING");
    expect((err as FlowTestError).nodeId).toBe("lookup");
    expect((err as FlowTestError).message).toContain("lookup");
  });

  it("an invalid flow fails with FLOW_INVALID and the first error", () => {
    const f = bookingFlow();
    f.nodes[0].next = "nowhere";
    let err: unknown;
    try {
      createFlowTestRun(f);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(FlowTestError);
    expect((err as FlowTestError).code).toBe("FLOW_INVALID");
    expect((err as FlowTestError).message).toMatch(/nowhere|FLOW_/);
  });

  it("invalid mocks fail with MOCKS_INVALID", () => {
    expect(
      codeOf(() =>
        createFlowTestRun(bookingFlow(), {
          mocks: { version: 1, nodes: { ghost: [] } },
        }),
      ),
    ).toBe("MOCKS_INVALID");
  });

  it("two runs with the same inputs are deep-equal", async () => {
    const once = async () => {
      const run = createFlowTestRun(bookingFlow(), {
        mocks: bookingMocks,
      });
      await run.start();
      await run.say("table");
      return {
        replies: run.replies,
        path: run.path,
        vars: run.vars,
        trace: run.trace,
      };
    };
    expect(await once()).toEqual(await once());
  });

  it("say() before start() and after the end throws", async () => {
    const run = createFlowTestRun(bookingFlow(), {
      mocks: bookingMocks,
    });
    await expect(run.say("x")).rejects.toMatchObject({ code: "NOT_STARTED" });
    await run.start();
    await run.say("table");
    await expect(run.say("again")).rejects.toMatchObject({
      code: "ALREADY_ENDED",
    });
  });

  it("handles a sub-flow: qualified ids in path, mock keys and overrides", async () => {
    const flow: any = {
      version: 1,
      start: "call",
      models: { default: model },
      variables: { got: { type: "string" } },
      subflows: {
        add: {
          start: "fetch",
          variables: { v: { type: "string" } },
          outputs: ["v"],
          nodes: [
            {
              id: "fetch",
              type: "http",
              method: "GET",
              url: "https://api.example.com/v",
              map: { v: "/v" },
              next: "back",
            },
            { id: "back", type: "exit" },
          ],
        },
      },
      nodes: [
        {
          id: "call",
          type: "subflow",
          flow: "add",
          outputs: { got: "v" },
          next: "say",
        },
        { id: "say", type: "speak", text: "Got {{got}}", next: "fin" },
        { id: "fin", type: "end", reason: "done" },
      ],
    };
    const mocks: any = {
      version: 1,
      nodes: {
        "add/fetch": [
          { name: "ok", http: { status: 200, body: { v: "mocked" } } },
        ],
      },
    };
    const run = createFlowTestRun(flow, {
      mocks,
      cases: { "add/fetch": "ok" },
    });
    await run.start();
    expect(run.path).toEqual(["call", "add/fetch", "add/back", "say", "fin"]);
    expect(run.replies).toEqual(["Got mocked"]);
    expect(run.vars["got"]).toBe("mocked");
    expect(run.ended).toEqual({ reason: "done" });

    const failing = createFlowTestRun(flow, {
      override: { "add/fetch": { http: { error: "HTTP_NETWORK" } } },
    });
    await failing.start();
    expect(failing.errors[0]).toMatchObject({
      nodeId: "add/fetch",
      code: "HTTP_NETWORK",
      handled: false,
    });
    expect(failing.ended).toEqual({ reason: "flow_error" });

    // the unqualified id is not a mock key
    expect(
      codeOf(() =>
        createFlowTestRun(flow, {
          override: { fetch: { http: { error: "HTTP_NETWORK" } } },
        }),
      ),
    ).toBe("MOCKS_INVALID");
  });
});

describe("virtual clock", () => {
  const waitFlow = (): any => ({
    version: 1,
    start: "pause",
    models: { default: model },
    nodes: [
      { id: "pause", type: "wait", ms: 5000, next: "after" },
      { id: "after", type: "speak", text: "after", next: "fin" },
      { id: "fin", type: "end", reason: "done" },
    ],
  });
  const nudgeFlow = (): any => ({
    version: 1,
    start: "ask",
    models: { default: model },
    nodes: [
      {
        id: "ask",
        type: "listen",
        timeoutMs: 8000,
        next: "fin",
        onNoInput: "nudge",
      },
      { id: "nudge", type: "speak", text: "Are you there?", next: "ask" },
      { id: "fin", type: "end", reason: "done" },
    ],
  });

  it("a wait node advances the virtual clock", async () => {
    const run = createFlowTestRun(waitFlow());
    await run.start();
    expect(run.replies).toEqual(["after"]);
    expect(run.ended).toEqual({ reason: "done" });
    const exit = run.trace.find(
      (e) => e.nodeId === "pause" && e.phase === "exit",
    );
    expect(exit?.durationMs).toBe(5000);
  });

  it("a listen no-input timer does not fire on its own", async () => {
    const run = createFlowTestRun(bookingFlow(), { mocks: bookingMocks });
    await run.start();
    expect(run.path).toEqual(["hi", "ask"]);
    expect(run.replies).toEqual(["Hello"]);
  });

  it("silence() takes the listen no-input branch", async () => {
    const run = createFlowTestRun(nudgeFlow());
    await run.start();
    const t = await run.silence();
    expect(t.replies).toEqual(["Are you there?"]);
    expect(t.path).toEqual(["nudge", "ask"]);
    expect(run.replies.at(-1)).toBe("Are you there?");
    expect(run.ended).toBeNull();
    // the listen is waiting again
    await run.say("hi");
    expect(run.ended).toEqual({ reason: "done" });
  });

  it("silence() stops at the next listen after an http node", async () => {
    const flow: any = {
      version: 1,
      start: "ask",
      models: { default: model },
      nodes: [
        {
          id: "ask",
          type: "listen",
          timeoutMs: 8000,
          next: "fin",
          onNoInput: "ping",
        },
        {
          id: "ping",
          type: "http",
          method: "GET",
          url: "https://api.example.com/ping",
          next: "nudge",
          onError: "nudge",
        },
        { id: "nudge", type: "speak", text: "Are you there?", next: "ask" },
        { id: "fin", type: "end", reason: "done" },
      ],
    };
    const run = createFlowTestRun(flow, {
      mocks: {
        version: 1,
        nodes: { ping: [{ name: "ok", http: { status: 200, body: {} } }] },
      },
    });
    await run.start();
    const t = await run.silence();
    expect(t.path).toEqual(["ping", "nudge", "ask"]);
    expect(t.replies).toEqual(["Are you there?"]);
    expect(run.ended).toBeNull();
    await run.say("hi");
    expect(run.ended).toEqual({ reason: "done" });
  });

  it("silence() runs a wait on the no-input branch and stops at the listen", async () => {
    const flow: any = {
      version: 1,
      start: "ask",
      models: { default: model },
      nodes: [
        {
          id: "ask",
          type: "listen",
          timeoutMs: 8000,
          next: "fin",
          onNoInput: "pause",
        },
        { id: "pause", type: "wait", ms: 2000, next: "nudge" },
        { id: "nudge", type: "speak", text: "Are you there?", next: "ask" },
        { id: "fin", type: "end", reason: "done" },
      ],
    };
    const run = createFlowTestRun(flow);
    await run.start();
    const t = await run.silence();
    expect(t.path).toEqual(["pause", "nudge", "ask"]);
    const exit = run.trace.find(
      (e) => e.nodeId === "pause" && e.phase === "exit",
    );
    expect(exit?.durationMs).toBe(2000);
    expect(run.ended).toBeNull();
  });

  it("silence() follows a no-input branch to an end", async () => {
    const flow: any = {
      version: 1,
      start: "ask",
      models: { default: model },
      nodes: [
        {
          id: "ask",
          type: "listen",
          timeoutMs: 8000,
          next: "fin",
          onNoInput: "bye",
        },
        { id: "bye", type: "end", reason: "noinput" },
        { id: "fin", type: "end", reason: "done" },
      ],
    };
    const run = createFlowTestRun(flow);
    await run.start();
    await run.silence();
    expect(run.ended).toEqual({ reason: "noinput" });
    await expect(run.silence()).rejects.toMatchObject({
      code: "ALREADY_ENDED",
    });
  });

  it("silence() before start and after the end throws", async () => {
    const run = createFlowTestRun(nudgeFlow());
    await expect(run.silence()).rejects.toMatchObject({ code: "NOT_STARTED" });
    await run.start();
    await run.say("hi");
    await expect(run.silence()).rejects.toMatchObject({
      code: "ALREADY_ENDED",
    });
  });
});

describe("real HTTP", () => {
  let server: Server;
  let base = "";
  const sockets = new Set<Socket>();
  let restoreIpc: () => void = () => {};
  const hits: { url: string; header?: string; body: string }[] = [];

  beforeAll(async () => {
    restoreIpc = installAgentIpc().restore;
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        hits.push({
          url: req.url ?? "",
          ...(typeof req.headers["x-test"] === "string"
            ? { header: req.headers["x-test"] }
            : {}),
          body,
        });
        if (body.includes("slow")) {
          setTimeout(() => {
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify({ id: "R1" }));
          }, 100);
          return;
        }
        if (body.includes("none")) {
          res.statusCode = 404;
          res.end("{}");
          return;
        }
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ id: "R1" }));
      });
    });
    server.on("connection", (s) => {
      sockets.add(s);
      s.on("close", () => sockets.delete(s));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    restoreIpc();
    for (const s of sockets) s.destroy();
    await new Promise<void>((r) => server.close(() => r()));
  });

  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const c of closers.splice(0)) await c();
    hits.length = 0;
    nock.cleanAll();
    nock.enableNetConnect();
  });

  it("sends headers and the body template; a 200 maps into variables", async () => {
    const run = createFlowTestRun(bookingFlow(), {
      http: realHttp({ only: ["lookup"], baseUrl: { [API]: base } }),
    });
    await run.start();
    await run.say("two people");
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ url: "/lookup", header: "abc" });
    expect(JSON.parse(hits[0]!.body)).toEqual({ q: "two people" });
    expect(run.vars["tableId"]).toBe("R1");
    expect(run.replies).toEqual(["Hello", "Booked R1"]);
    expect(run.ended).toEqual({ reason: "completed" });
  });

  it("a 404 from the server takes the onError edge", async () => {
    const run = createFlowTestRun(bookingFlow(), {
      http: realHttp({ only: ["lookup"], baseUrl: { [API]: base } }),
    });
    await run.start();
    await run.say("none");
    expect(run.errors).toEqual([
      { nodeId: "lookup", code: "HTTP_404", handled: true },
    ]);
    expect(run.ended).toEqual({ reason: "apology" });
  });

  it("baseUrl rewrites the origin", async () => {
    const run = createFlowTestRun(bookingFlow(), {
      http: realHttp({ baseUrl: { [API]: base } }),
    });
    await run.start();
    await run.say("two");
    expect(hits[0]?.url).toBe("/lookup");
    expect(run.vars["tableId"]).toBe("R1");
  });

  it("`only` leaves the other http nodes mocked", async () => {
    const flow: any = {
      version: 1,
      start: "a",
      models: { default: model },
      variables: { x: {}, y: {} },
      nodes: [
        {
          id: "a",
          type: "http",
          method: "GET",
          url: "https://api.example.com/a",
          map: { x: "/id" },
          next: "b",
          onError: "fin",
        },
        {
          id: "b",
          type: "http",
          method: "GET",
          url: "https://api.example.com/b",
          map: { y: "/id" },
          next: "fin",
          onError: "fin",
        },
        { id: "fin", type: "end", reason: "done" },
      ],
    };
    flow.variables.x = { type: "string" };
    flow.variables.y = { type: "string" };
    const run = createFlowTestRun(flow, {
      mocks: {
        version: 1,
        nodes: {
          b: [{ name: "m", http: { status: 200, body: { id: "MOCKED" } } }],
        },
      },
      http: realHttp({ only: ["a"], baseUrl: { [API]: base } }),
    });
    await run.start();
    expect(hits.map((h) => h.url)).toEqual(["/a"]);
    expect(run.vars["x"]).toBe("R1");
    expect(run.vars["y"]).toBe("MOCKED");
  });

  it("baseUrl matches the origin exactly", async () => {
    nock.disableNetConnect();
    for (const origin of [
      "https://api.example.com.evil",
      "https://api.example.com:8443",
    ]) {
      const flow = bookingFlow();
      flow.nodes[2].url = `${origin}/lookup`;
      const scope = nock(origin).post("/lookup").reply(200, { id: "E1" });
      const run = createFlowTestRun(flow, {
        http: realHttp({ only: ["lookup"], baseUrl: { [API]: base } }),
      });
      await run.start();
      await run.say("two");
      expect(hits).toEqual([]);
      expect(scope.isDone()).toBe(true);
      expect(run.vars["tableId"]).toBe("E1");
    }
  });

  it("a slow real server is not aborted by the virtual clock", async () => {
    const run = createFlowTestRun(bookingFlow(), {
      http: realHttp({ only: ["lookup"], baseUrl: { [API]: base } }),
    });
    await run.start();
    await run.say("slow");
    expect(run.vars["tableId"]).toBe("R1");
    expect(run.errors).toEqual([]);
    expect(run.ended).toEqual({ reason: "completed" });
  });

  it("a real server that never answers times out with HTTP_TIMEOUT", async () => {
    const sockets2 = new Set<Socket>();
    const hang = createServer(() => {});
    hang.on("connection", (c) => {
      sockets2.add(c);
      c.on("close", () => sockets2.delete(c));
    });
    await new Promise<void>((r) => hang.listen(0, "127.0.0.1", r));
    closers.push(async () => {
      for (const c of sockets2) c.destroy();
      await new Promise<void>((r) => hang.close(() => r()));
    });
    const flow = bookingFlow();
    flow.nodes[2].timeoutMs = 200;
    const run = createFlowTestRun(flow, {
      http: realHttp({
        only: ["lookup"],
        baseUrl: {
          [API]: `http://127.0.0.1:${(hang.address() as AddressInfo).port}`,
        },
      }),
    });
    await run.start();
    await run.say("two");
    expect(run.errors[0]).toEqual({
      nodeId: "lookup",
      code: "HTTP_TIMEOUT",
      handled: true,
    });
    expect(run.ended).toEqual({ reason: "apology" });
  });

  it("a request is intercepted by nock", async () => {
    const flow: any = {
      version: 1,
      start: "lead",
      models: { default: model },
      variables: { leadId: { type: "string" } },
      nodes: [
        {
          id: "lead",
          type: "http",
          method: "POST",
          url: "https://crm.example.com/leads",
          body: { name: "Ana" },
          map: { leadId: "/id" },
          next: "fin",
          onError: "fin",
        },
        { id: "fin", type: "end", reason: "done" },
      ],
    };
    nock.disableNetConnect();
    const scope = nock("https://crm.example.com")
      .post("/leads", { name: "Ana" })
      .reply(201, { id: "L1" });
    const run = createFlowTestRun(flow, {
      http: realHttp({ only: ["lead"] }),
    });
    await run.start();
    expect(run.vars["leadId"]).toBe("L1");
    expect(scope.isDone()).toBe(true);
  });

  it("loadFlowFiles reads the flow and treats missing mocks as none", () => {
    const dir = mkdtempSync(join(tmpdir(), "flow-files-"));
    try {
      writeFileSync(
        join(dir, "voicethere.flow.json"),
        JSON.stringify(bookingFlow()),
      );
      const a = loadFlowFiles(dir);
      expect(a.mocks).toEqual({ version: 1, nodes: {} });
      expect((a.flow as { start: string }).start).toBe("hi");
      writeFileSync(
        join(dir, "voicethere.flow.mocks.json"),
        JSON.stringify(bookingMocks),
      );
      expect(loadFlowFiles(dir).mocks).toEqual(bookingMocks);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("browser entry", () => {
  it("bundles without any node: import", async () => {
    const out = await build({
      entryPoints: [
        resolve(import.meta.dirname, "../../src/flow/testing/index.ts"),
      ],
      bundle: true,
      write: false,
      platform: "browser",
      format: "esm",
      logLevel: "silent",
    });
    const text = out.outputFiles.map((f) => f.text).join("\n");
    expect(text.length).toBeGreaterThan(1000);
    expect(text).not.toMatch(/node:/);
  });
});

describe("expect.languages", () => {
  const flow = (): any => ({
    version: 1,
    language: "en",
    start: "call",
    models: { default: model },
    nodes: [
      {
        id: "call",
        type: "subflow",
        flow: "es-desk",
        language: "es",
        next: "wait",
      },
      { id: "wait", type: "listen", next: "end", onNoInput: "wait" },
      { id: "end", type: "end", reason: "done" },
    ],
    subflows: {
      "es-desk": {
        start: "hi",
        nodes: [
          {
            id: "hi",
            type: "speak",
            text: "Hello",
            translations: { es: "Hola" },
            next: "out",
          },
          { id: "out", type: "exit" },
        ],
      },
    },
  });
  const file = (languages: unknown) => ({
    version: 1,
    tests: [
      {
        name: "desk",
        turns: [{ say: "ok" }],
        expect: { ended: "done", languages },
      },
    ],
  });

  it("passes for the ordered switches, restore included", async () => {
    const v = validateTestsFile(file(["es", "en"]));
    expect(v.ok).toBe(true);
    const [r] = await runFlowTests((v as any).file, flow());
    expect(r).toEqual({ name: "desk", ok: true, failures: [] });
  });

  it("lists expected and actual when they differ, and [] means no switch", async () => {
    for (const [want, msg] of [
      [["es"], "test: expected language switches [es], got [es, en]"],
      [[], "test: expected language switches [], got [es, en]"],
      [["en", "es"], "test: expected language switches [en, es], got [es, en]"],
    ] as const) {
      const v = validateTestsFile(file(want));
      const [r] = await runFlowTests((v as any).file, flow());
      expect(r!.failures, JSON.stringify(want)).toEqual([msg]);
    }
  });

  it("a turn checks only its own switches", async () => {
    const turn = (languages: string[]) => ({
      version: 1,
      tests: [{ name: "desk", turns: [{ say: "ok", expect: { languages } }] }],
    });
    // Every switch happens in start(), so the turn itself has none.
    const ok = validateTestsFile(turn([]));
    expect((await runFlowTests((ok as any).file, flow()))[0]!.failures).toEqual(
      [],
    );
    const bad = validateTestsFile(turn(["es", "en"]));
    expect(
      (await runFlowTests((bad as any).file, flow()))[0]!.failures,
    ).toEqual(["turn 1: expected language switches [es, en], got []"]);
  });

  it("rejects a languages value that is not a list of strings", () => {
    const r = validateTestsFile(file("es"));
    expect(r.ok).toBe(false);
    expect((r as any).errors).toEqual([
      "/tests/0/expect/languages: must be an array of language codes",
    ]);
  });
});
