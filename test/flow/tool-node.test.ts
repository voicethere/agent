import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  compileFlow,
  createMockEffects,
  FlowSession,
  validateFlow,
  validateMocks,
  type FlowMocks,
} from "../../src/flow/core/index.js";
import { generateMock } from "../../src/flow/core/generate-mock.js";
import { createNodeEffects } from "../../src/flow/effects-node.js";
import { wrapRecording, createMockRecorder } from "../../src/flow/record.js";
import {
  createFlowTestRun,
  runFlowTests,
} from "../../src/flow/testing/index.js";
import { ToolRegistry } from "../../src/llm/mcp/tool-registry.js";
import { installAgentIpc } from "../helpers/agent-ipc.js";
import { flush, makeHarness } from "./harness.js";

const model = { provider: "openrouter", model: "m", apiKeySecret: "AGENT_K" };

function flow(node: Record<string, unknown> = {}, extra: any = {}): any {
  return {
    version: 1,
    start: "call",
    models: { default: model },
    variables: { who: { type: "string" } },
    nodes: [
      {
        id: "call",
        type: "tool",
        tool: "lookup",
        args: { ref: "{{who}}", n: 2, flag: true },
        map: { found: "/found", name: "/passenger/name" },
        next: "ok",
        onError: "bad",
        ...node,
      },
      { id: "ok", type: "end", reason: "ok" },
      { id: "bad", type: "end", reason: "bad" },
    ],
    ...extra,
  };
}

let restoreIpc: () => void = () => {};
beforeAll(() => {
  restoreIpc = installAgentIpc().restore;
});
afterAll(() => restoreIpc());

describe("tool node: validator", () => {
  it("accepts a valid node", () => {
    const v = validateFlow(flow(), { toolNames: ["lookup"] });
    expect(v.errors).toEqual([]);
    expect(v.warnings).toEqual([]);
  });

  it("rejects a missing tool name", () => {
    const f = flow();
    delete f.nodes[0].tool;
    const v = validateFlow(f);
    expect(v.ok).toBe(false);
    expect(v.errors.map((e) => e.code)).toContain("FLOW_SCHEMA");
    expect(v.errors.some((e) => e.nodeId === "call")).toBe(true);
  });

  it("rejects an unknown tool when the tool list is given, and only then", () => {
    const f = flow({ tool: "nope" });
    const withList = validateFlow(f, { toolNames: ["lookup"] });
    expect(withList.errors).toHaveLength(1);
    expect(withList.errors[0]).toMatchObject({
      code: "FLOW_TOOL_NODE_UNKNOWN",
      nodeId: "call",
      path: "/nodes/0/tool",
    });
    expect(validateFlow(f).errors).toEqual([]);
  });

  it("rejects a map value that is not a JSON Pointer", () => {
    const v = validateFlow(flow({ map: { found: "found" } }));
    expect(v.errors).toHaveLength(1);
    expect(v.errors[0]).toMatchObject({
      code: "FLOW_MAP_POINTER",
      nodeId: "call",
      path: "/nodes/0/map/found",
    });
  });

  it("rejects a non-scalar arg", () => {
    const v = validateFlow(flow({ args: { ref: { a: 1 } } }));
    expect(v.errors.map((e) => e.code)).toContain("FLOW_SCHEMA");
  });

  it("reads mapped variables as written", () => {
    const f = flow();
    f.nodes[1] = {
      id: "ok",
      type: "condition",
      rules: { all: [{ var: "found", op: "eq", value: true }] },
      then: "yes",
      else: "bad",
    };
    f.nodes.push({ id: "yes", type: "end", reason: "yes" });
    const v = validateFlow(f);
    expect(v.errors).toEqual([]);
  });
});

describe("tool node: interpreter with a real custom tool", () => {
  async function run(
    handler: (args: any) => Promise<string>,
    node: Record<string, unknown> = {},
    env = {},
  ) {
    const seen: unknown[] = [];
    const registry = new ToolRegistry();
    registry.addCustomTool({
      name: "lookup",
      description: "d",
      inputSchema: { type: "object" },
      handler: async (a) => {
        seen.push(a);
        return handler(a);
      },
    });
    const ends: string[] = [];
    const effects = createNodeEffects({
      sessionId: "s1",
      env,
      providerFor: () => {
        throw new Error("unused");
      },
      registry,
      log: () => {},
    });
    const orig = effects.end.bind(effects);
    effects.end = (r) => {
      ends.push(r);
      orig(r);
    };
    const s = new FlowSession(compileFlow(flow(node)), effects, {
      sessionId: "s1",
      channel: "voice",
      initialVars: { who: "SKY123" },
    });
    await s.start();
    return { s, ends, seen };
  }

  const RESULT = JSON.stringify({ found: true, passenger: { name: "Ana" } });

  it("maps result fields into variables, with templates rendered in args", async () => {
    const r = await run(async () => RESULT);
    expect(r.seen).toEqual([{ ref: "SKY123", n: 2, flag: true }]);
    expect(r.s.variables["found"]).toBe(true);
    expect(r.s.variables["name"]).toBe("Ana");
    expect(r.ends).toEqual(["ok"]);
  });

  it("an unresolved map pointer sets the variable to null", async () => {
    const seen: unknown[] = [];
    const registry = new ToolRegistry();
    registry.addCustomTool({
      name: "lookup",
      description: "d",
      inputSchema: { type: "object" },
      handler: async () => "{}",
    });
    const effects = createNodeEffects({
      sessionId: "s1",
      env: {},
      providerFor: () => {
        throw new Error("unused");
      },
      registry,
      log: () => {},
    });
    const s = new FlowSession(
      compileFlow(flow({ map: { found: "/found" } })),
      effects,
      {
        sessionId: "s1",
        channel: "voice",
        initialVars: { who: "SKY123", found: true },
      },
    );
    await s.start();
    seen.push(s.variables["found"]);
    expect(seen).toEqual([null]);
  });

  it("a second call that lacks a field clears the value the first call set", async () => {
    let n = 0;
    const registry = new ToolRegistry();
    registry.addCustomTool({
      name: "lookup",
      description: "d",
      inputSchema: { type: "object" },
      handler: async () => (n++ === 0 ? '{"found":true}' : "{}"),
    });
    const effects = createNodeEffects({
      sessionId: "s1",
      env: {},
      providerFor: () => {
        throw new Error("unused");
      },
      registry,
      log: () => {},
    });
    const doc = flow({ map: { found: "/found" }, next: "again" });
    doc.nodes.push({
      id: "again",
      type: "tool",
      tool: "lookup",
      map: { found: "/found" },
      next: "ok",
    });
    const s = new FlowSession(compileFlow(doc), effects, {
      sessionId: "s1",
      channel: "voice",
      initialVars: { who: "SKY123" },
    });
    await s.start();
    expect(n).toBe(2);
    expect(s.variables["found"]).toBeNull();
  });

  it("saveAs stores the whole result", async () => {
    const r = await run(async () => RESULT, { map: undefined, saveAs: "all" });
    expect(r.s.variables["all"]).toEqual({
      found: true,
      passenger: { name: "Ana" },
    });
    expect(r.ends).toEqual(["ok"]);
  });

  it("with no map and no saveAs the result lands in <id>.result", async () => {
    const r = await run(async () => RESULT, { map: undefined });
    expect(r.s.variables["call.result"]).toEqual({
      found: true,
      passenger: { name: "Ana" },
    });
  });

  it("a plain-text result is kept as text", async () => {
    const r = await run(async () => "hello", { map: undefined, saveAs: "t" });
    expect(r.s.variables["t"]).toBe("hello");
  });

  it("a tool that throws routes to onError with TOOL_FAILED", async () => {
    const r = await run(async () => {
      throw new Error("boom");
    });
    expect(r.ends).toEqual(["bad"]);
    expect(r.s.variables["error.call"]).toBe("TOOL_FAILED");
  });

  it("an unknown custom tool name routes to onError", async () => {
    const r = await run(async () => RESULT, { tool: "other" });
    expect(r.ends).toEqual(["bad"]);
    expect(r.s.variables["error.call"]).toBe("TOOL_FAILED");
  });

  it("a slow tool routes to onError with TOOL_TIMEOUT", async () => {
    const r = await run(() => new Promise<string>(() => {}), { timeoutMs: 50 });
    expect(r.ends).toEqual(["bad"]);
    expect(r.s.variables["error.call"]).toBe("TOOL_TIMEOUT");
  });
});

describe("tool node: effect errors", () => {
  it("an effect that throws a coded error uses that code, else TOOL_ERROR", async () => {
    for (const [err, code] of [
      [Object.assign(new Error("x"), { code: "MY_CODE" }), "MY_CODE"],
      [new Error("x"), "TOOL_ERROR"],
    ] as const) {
      const h = makeHarness();
      h.effects.tool = () => Promise.reject(err);
      const s = new FlowSession(compileFlow(flow()), h.effects, {
        sessionId: "s",
        channel: "voice",
      });
      await s.start();
      await flush();
      expect(h.ends).toEqual(["bad"]);
      const trace = h.traces.find(
        (t) => t.nodeId === "call" && t.phase === "exit",
      );
      expect(trace?.error).toBe(code);
    }
  });
});

describe("tool node: mocks", () => {
  const mocks: FlowMocks = {
    version: 1,
    nodes: {
      call: [
        {
          name: "found",
          tool: { result: { found: true, passenger: { name: "Ana" } } },
        },
        { name: "bad", tool: { error: "TOOL_ERROR" } },
        { name: "isError", tool: { isError: true, content: "nope" } },
      ],
    },
  };

  it("validates a tool mock and rejects an mcp mock on a tool node", () => {
    expect(validateMocks(mocks, flow()).ok).toBe(true);
    const wrong = validateMocks(
      { version: 1, nodes: { call: [{ name: "x", mcp: { result: {} } }] } },
      flow(),
    );
    expect(wrong.errors.map((e) => e.code)).toEqual(["MOCK_KIND_MISMATCH"]);
    const wrong2 = validateMocks(
      { version: 1, nodes: { ok: [{ name: "x", tool: { result: {} } }] } },
      flow(),
    );
    expect(wrong2.ok).toBe(false);
  });

  it("rejects an empty error code on a tool mock", () => {
    const r = validateMocks(
      { version: 1, nodes: { call: [{ name: "x", tool: { error: "" } }] } },
      flow(),
    );
    expect(r.errors.map((e) => e.code)).toEqual(["MOCKS_SHAPE"]);
  });

  it("createFlowTestRun maps the mocked result", async () => {
    const run = createFlowTestRun(flow(), {
      mocks,
      vars: { who: "SKY123" },
    });
    await run.start();
    expect(run.vars["found"]).toBe(true);
    expect(run.vars["name"]).toBe("Ana");
    expect(run.ended).toEqual({ reason: "ok" });
  });

  it("a mocked error and a mocked isError result take the onError path", async () => {
    for (const [name, code] of [
      ["bad", "TOOL_ERROR"],
      ["isError", "TOOL_FAILED"],
    ] as const) {
      const run = createFlowTestRun(flow(), { mocks, cases: { call: name } });
      await run.start();
      expect(run.ended).toEqual({ reason: "bad" });
      expect(run.vars["error.call"]).toBe(code);
    }
  });

  it("the tests-file runner supports a tool mock and an inline override", async () => {
    const res = await runFlowTests(
      {
        version: 1,
        tests: [
          {
            name: "mocked",
            turns: [],
            expect: { ended: "ok", vars: { found: true, name: "Ana" } },
          },
          {
            name: "failing",
            cases: { call: "bad" },
            turns: [],
            expect: { ended: "bad" },
          },
        ],
      } as never,
      flow(),
      { mocks },
    );
    expect(res.filter((r) => !r.ok)).toEqual([]);
  });

  it("createMockEffects answers a tool call from the tool mock only", async () => {
    const h = makeHarness();
    const fx = createMockEffects(h.effects, mocks);
    const s = new FlowSession(compileFlow(flow()), fx, {
      sessionId: "s",
      channel: "voice",
    });
    await s.start();
    await flush();
    expect(s.variables["name"]).toBe("Ana");
  });

  it("generateMock builds a deterministic result from the map", () => {
    const f = flow();
    const a = generateMock(f.nodes[0], { flow: f, seed: 3 });
    const b = generateMock(f.nodes[0], { flow: f, seed: 3 });
    expect(a).toEqual(b);
    expect(a.tool).toBeDefined();
    expect((a.tool as { result: any }).result.passenger.name).toMatch(/^name-/);
  });
});

describe("tool node: recording", () => {
  it("records a custom tool call as a tool case", async () => {
    const rec = createMockRecorder();
    const h = makeHarness();
    h.effects.tool = async () => ({ content: JSON.stringify({ found: true }) });
    const fx = wrapRecording(h.effects, rec.sink, { env: {} });
    const s = new FlowSession(
      compileFlow(flow({ map: { found: "/found" } })),
      fx,
      { sessionId: "s", channel: "voice" },
    );
    await s.start();
    await flush();
    const cases = rec.mocks().nodes["call"]!;
    expect(cases).toHaveLength(1);
    expect(cases[0]!.tool).toEqual({ result: { found: true } });
    expect(cases[0]!.mcp).toBeUndefined();
  });
});

describe("tool node: the name `custom` is reserved", () => {
  it("rejects an MCP source named custom, so an mcp node is never taken for a tool node", () => {
    const f = flow(
      { type: "mcp", source: "custom", tool: "lookup", args: undefined },
      {
        tools: {
          toolSources: [
            { kind: "mcp", name: "custom", url: "https://mcp.example.com/mcp" },
          ],
        },
      },
    );
    delete f.nodes[0].map;
    const v = validateFlow(f);
    expect(v.errors.map((e) => e.code)).toEqual(["FLOW_MCP_SOURCE_RESERVED"]);
    expect(v.errors[0]!.path).toBe("/tools/toolSources/0/name");
  });

  it("an mcp source with another name is still accepted", () => {
    const f = flow(
      { type: "mcp", source: "crm", tool: "lookup", args: undefined },
      {
        tools: {
          toolSources: [
            { kind: "mcp", name: "crm", url: "https://mcp.example.com/mcp" },
          ],
        },
      },
    );
    delete f.nodes[0].map;
    expect(validateFlow(f).errors).toEqual([]);
  });
});
