import { describe, expect, it } from "vitest";
import {
  compileFlow,
  FlowSession,
  validateFlow,
} from "../../src/flow/core/index.js";
import { flush, makeHarness } from "./harness.js";

const model = { provider: "openrouter", model: "m", apiKeySecret: "AGENT_K" };

function doc(extra: Record<string, unknown>, nodes: any[]): any {
  return {
    version: 1,
    start: nodes[0].id,
    models: { default: model },
    nodes,
    ...extra,
  };
}

const bad = (id: string): any => ({
  id,
  type: "http",
  method: "GET",
  url: "https://api.example.com/x",
  next: "never",
});

async function run(d: any, opts: { maxStepsPerTurn?: number } = {}) {
  const v = validateFlow(d, {} as any);
  expect(v.errors ?? []).toEqual([]);
  const h = makeHarness();
  const s = new FlowSession(compileFlow(d), h.effects, {
    sessionId: "s1",
    channel: "voice",
    ...opts,
  });
  await s.start();
  await flush();
  return { h, s };
}

const nodeIds = (h: ReturnType<typeof makeHarness>): string[] =>
  h.traces.filter((e) => e.phase === "enter").map((e) => e.nodeId);

describe("sub-flow scopes", () => {
  const add = (): any =>
    doc(
      {
        variables: { x: { type: "number" }, y: { type: "number" } },
        subflows: {
          add: {
            start: "sumIt",
            inputs: { a: { type: "string" } },
            variables: { sum: { type: "string" } },
            outputs: ["sum"],
            nodes: [
              {
                id: "sumIt",
                type: "set",
                assign: { sum: "{{a}}!" },
                next: "back",
              },
              { id: "back", type: "exit" },
            ],
          },
        },
      },
      [
        { id: "init", type: "set", assign: { x: 1 }, next: "call" },
        {
          id: "call",
          type: "subflow",
          flow: "add",
          inputs: { a: "{{x}}" },
          outputs: { y: "sum" },
          next: "say",
        },
        { id: "say", type: "speak", text: "{{y}}", next: "fin" },
        { id: "fin", type: "end", reason: "done" },
      ],
    );

  it("isolated call returns outputs", async () => {
    const { h, s } = await run(add());
    expect(h.speaks.map((x) => x.text)).toEqual(["1!"]);
    expect(s.variables["y"]).toBe("1!");
    expect(s.variables["sum"]).toBeUndefined();
    expect(h.ends).toEqual(["done"]);
  });

  it("trace ids are qualified and carry the sub-flow", async () => {
    const { h } = await run(add());
    const ev = h.traces.find(
      (e) => e.nodeId === "add/sumIt" && e.phase === "enter",
    );
    expect(ev?.flow).toBe("add");
    expect(nodeIds(h)).toEqual([
      "init",
      "call",
      "add/sumIt",
      "add/back",
      "say",
      "fin",
    ]);
  });

  it("isolated scope hides caller vars at runtime", async () => {
    const d = add();
    d.subflows.add.nodes[0].assign = { sum: "{{x}}" };
    const h = makeHarness();
    const s = new FlowSession(compileFlow(d), h.effects, {
      sessionId: "s1",
      channel: "voice",
    });
    await s.start();
    await flush();
    expect(s.variables["y"]).toBe("");
  });

  it("shared sub-flow writes caller vars", async () => {
    const d = doc(
      {
        variables: { x: { type: "number" } },
        subflows: {
          common: {
            start: "w",
            shareVariables: true,
            nodes: [
              { id: "w", type: "set", assign: { x: 2 }, next: "back" },
              { id: "back", type: "exit" },
            ],
          },
        },
      },
      [
        { id: "call", type: "subflow", flow: "common", next: "fin" },
        { id: "fin", type: "end", reason: "done" },
      ],
    );
    const { s } = await run(d);
    expect(s.variables["x"]).toBe(2);
  });

  it("built-ins are visible in an isolated frame", async () => {
    const d = doc(
      {
        subflows: {
          hear: {
            start: "say",
            nodes: [
              {
                id: "say",
                type: "speak",
                text: "{{session.id}}",
                next: "back",
              },
              { id: "back", type: "exit" },
            ],
          },
        },
      },
      [
        { id: "call", type: "subflow", flow: "hear", next: "fin" },
        { id: "fin", type: "end", reason: "done" },
      ],
    );
    const { h } = await run(d);
    expect(h.speaks.map((x) => x.text)).toEqual(["s1"]);
  });

  it("listen inside a sub-flow resumes in the frame", async () => {
    const d = doc(
      {
        subflows: {
          ask: {
            start: "l",
            nodes: [
              { id: "l", type: "listen", next: "echo", onNoInput: "echo" },
              {
                id: "echo",
                type: "speak",
                text: "got {{last.transcript}}",
                next: "back",
              },
              { id: "back", type: "exit" },
            ],
          },
        },
      },
      [
        { id: "call", type: "subflow", flow: "ask", next: "fin" },
        { id: "fin", type: "end", reason: "done" },
      ],
    );
    const { h, s } = await run(d);
    expect(h.ends).toEqual([]);
    await s.onUserText("hello");
    await flush();
    expect(h.speaks.map((x) => x.text)).toEqual(["got hello"]);
    expect(h.ends).toEqual(["done"]);
  });
});

describe("sub-flow errors", () => {
  const handlerMain = (subExtra: Record<string, unknown> = {}): any =>
    doc(
      {
        subflows: {
          boom: {
            start: "h",
            nodes: [
              { ...bad("h"), next: "back" },
              { id: "back", type: "exit" },
            ],
            ...subExtra,
          },
        },
      },
      [
        {
          id: "call",
          type: "subflow",
          flow: "boom",
          next: "fin",
          onError: "caught",
        },
        { id: "caught", type: "speak", text: "main handler", next: "fin" },
        { id: "fin", type: "end", reason: "done" },
      ],
    );

  it("unhandled error leaves through the call node error", async () => {
    const { h, s } = await run(handlerMain());
    const exits = h.traces.filter(
      (e) => e.nodeId === "call" && e.phase === "exit",
    );
    expect(exits.at(-1)?.error).toBe("HTTP_NETWORK");
    expect(h.speaks.map((x) => x.text)).toEqual(["main handler"]);
    expect(s.variables["lastError.code"]).toBe("HTTP_NETWORK");
    expect(s.variables["lastError.node"]).toBe("boom/h");
  });

  it("sub-flow onError catches inside", async () => {
    const d = handlerMain({ onError: "fix" });
    d.subflows.boom.nodes[0].next = "back";
    d.subflows.boom.nodes.push({
      id: "fix",
      type: "speak",
      text: "inner",
      next: "back",
    });
    const { h } = await run(d);
    expect(h.speaks.map((x) => x.text)).toEqual(["inner"]);
    expect(h.ends).toEqual(["done"]);
  });

  it("propagates through nested calls", async () => {
    const d = doc(
      {
        subflows: {
          a: {
            start: "ca",
            nodes: [
              { id: "ca", type: "subflow", flow: "b", next: "ea" },
              { id: "ea", type: "exit" },
            ],
          },
          b: { start: "h", nodes: [bad("h"), { id: "eb", type: "exit" }] },
        },
      },
      [
        {
          id: "call",
          type: "subflow",
          flow: "a",
          next: "fin",
          onError: "caught",
        },
        { id: "caught", type: "speak", text: "main handler", next: "fin" },
        { id: "fin", type: "end", reason: "done" },
      ],
    );
    d.subflows.b.nodes[0].next = "eb";
    const { h, s } = await run(d);
    expect(h.speaks.map((x) => x.text)).toEqual(["main handler"]);
    expect((s as any).frames).toEqual([]);
  });

  const withHandler = (handlerNodes: any[]): any =>
    doc(
      {
        errorSubflow: "oops",
        subflows: { oops: { start: handlerNodes[0].id, nodes: handlerNodes } },
      },
      [bad("call"), { id: "fin", type: "end", reason: "done" }],
    );

  it("error-handler sub-flow ends the call with its own reason", async () => {
    const d = withHandler([
      {
        id: "sorry",
        type: "speak",
        text: "{{lastError.code}} at {{lastError.node}}",
        next: "bye",
      },
      { id: "bye", type: "end", reason: "apology" },
    ]);
    d.nodes[0].next = "fin";
    const { h } = await run(d);
    expect(h.speaks.map((x) => x.text)).toEqual(["HTTP_NETWORK at call"]);
    expect(h.ends).toEqual(["apology"]);
  });

  it("an unhandled error inside the error handler ends the session", async () => {
    const d = withHandler([bad("again")]);
    d.nodes[0].next = "fin";
    d.subflows.oops.nodes[0].next = "stop";
    d.subflows.oops.nodes.push({ id: "stop", type: "end", reason: "never" });
    const { h } = await run(d);
    expect(h.ends).toEqual(["flow_error"]);
  });
});

describe("loop", () => {
  const loopDoc = (times: unknown, until?: unknown, vars: any = {}): any =>
    doc(
      {
        variables: {
          log: { type: "string", default: "" },
          n: { type: "number" },
          ...vars,
        },
        subflows: {
          pass: {
            start: "add",
            inputs: { acc: { type: "string" } },
            outputs: ["acc"],
            nodes: [
              {
                id: "add",
                type: "set",
                assign: { acc: "{{acc}}{{loop.index}}" },
                next: "back",
              },
              { id: "back", type: "exit" },
            ],
          },
        },
      },
      [
        {
          id: "lp",
          type: "loop",
          flow: "pass",
          times,
          ...(until ? { until } : {}),
          inputs: { acc: "{{log}}" },
          outputs: { log: "acc" },
          next: "fin",
          onError: "fin",
        },
        { id: "fin", type: "end", reason: "done" },
      ],
    );

  it("runs N passes", async () => {
    const { s } = await run(loopDoc(3));
    expect(s.variables["log"]).toBe("012");
  });

  it("until stops early", async () => {
    const { s } = await run(
      loopDoc(5, { all: [{ var: "log", op: "contains", value: "1" }] }),
    );
    expect(s.variables["log"]).toBe("01");
  });

  it("times from a variable is capped at 100", async () => {
    const d = loopDoc("{{n}}");
    d.variables.n.default = 500;
    const { h, s } = await run(d, { maxStepsPerTurn: 10_000 });
    expect(
      h.traces.filter((e) => e.nodeId === "pass/add" && e.phase === "enter"),
    ).toHaveLength(100);
    expect(h.traces.some((e) => e.warning === "FLOW_LOOP_CAPPED")).toBe(true);
    expect(String(s.variables["log"]).length).toBeGreaterThan(100);
  });

  it("a failing pass leaves through the loop error", async () => {
    const d = loopDoc(3);
    d.subflows.pass.nodes.splice(0, 1, bad("add"));
    d.subflows.pass.nodes[0].next = "back";
    const { h } = await run(d);
    expect(
      h.traces.filter((e) => e.nodeId === "pass/add" && e.phase === "enter"),
    ).toHaveLength(1);
    expect(h.ends).toEqual(["done"]);
    const lp = h.traces.filter((e) => e.nodeId === "lp" && e.phase === "exit");
    expect(lp.at(-1)?.error).toBe("HTTP_NETWORK");
  });
});

describe("scope fixes", () => {
  it("nested isolated call inside a shared sub-flow keeps its own scope", async () => {
    const d = doc(
      {
        variables: { z: { type: "string" } },
        subflows: {
          A: {
            start: "cb",
            shareVariables: true,
            nodes: [
              {
                id: "cb",
                type: "subflow",
                flow: "B",
                outputs: { z: "r" },
                next: "ea",
              },
              { id: "ea", type: "exit" },
            ],
          },
          B: {
            start: "sb",
            variables: { r: { type: "string" }, z: { type: "string" } },
            outputs: ["r"],
            nodes: [
              {
                id: "sb",
                type: "set",
                assign: { z: "LEAK", r: "fromB" },
                next: "eb",
              },
              { id: "eb", type: "exit" },
            ],
          },
        },
      },
      [
        { id: "callA", type: "subflow", flow: "A", next: "fin" },
        { id: "fin", type: "end", reason: "done" },
      ],
    );
    const { h, s } = await run(d);
    expect(s.variables["z"]).toBe("fromB");
    expect("r" in s.variables).toBe(false);
    expect(
      h.traces
        .filter((e) => e.nodeId === "callA")
        .every((e) => e.flow === undefined),
    ).toBe(true);
  });

  it("caller error.<id> is not visible in an isolated frame", async () => {
    const http500 = (id: string): any => ({
      id,
      type: "http",
      method: "GET",
      url: "https://api.example.com/x",
      next: "call",
      onError: "call",
    });
    const d = doc(
      {
        subflows: {
          sub: {
            start: "fetch",
            nodes: [
              {
                id: "fetch",
                type: "http",
                method: "GET",
                url: "https://api.example.com/y",
                next: "say",
                onError: "say",
              },
              {
                id: "say",
                type: "speak",
                text: "[{{error.fetch}}]",
                next: "back",
              },
              { id: "back", type: "exit" },
            ],
          },
        },
      },
      [
        http500("fetch"),
        { id: "call", type: "subflow", flow: "sub", next: "fin" },
        { id: "fin", type: "end", reason: "done" },
      ],
    );
    const h = makeHarness();
    h.effects.http = (req: any) =>
      Promise.resolve(
        req.url.endsWith("/x")
          ? { status: 500, body: {} }
          : { status: 200, body: {} },
      );
    const v = validateFlow(d, {} as any);
    expect(v.errors ?? []).toEqual([]);
    const s = new FlowSession(compileFlow(d), h.effects, {
      sessionId: "s1",
      channel: "voice",
    });
    await s.start();
    await flush();
    expect(h.speaks.map((x) => x.text)).toEqual(["[]"]);
  });
});
