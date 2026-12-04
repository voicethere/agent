import { describe, expect, it } from "vitest";
import {
  compileFlow,
  FlowSession,
  validateFlow,
} from "../../src/flow/core/index.js";
import { flush, makeHarness } from "./harness.js";

const model = { provider: "openrouter", model: "m", apiKeySecret: "AGENT_K" };

type Ev = { nodeId: string; flow?: string; code: string; handled: boolean };

const http = (id: string, extra: Record<string, unknown> = {}): any => ({
  id,
  type: "http",
  method: "GET",
  url: "https://api.example.com/x",
  next: "fin",
  ...extra,
});

const fin: any = { id: "fin", type: "end", reason: "done" };
const rescue: any = { id: "rescue", type: "end", reason: "rescued" };

function doc(extra: Record<string, unknown>, nodes: any[]): any {
  return {
    version: 1,
    start: nodes[0].id,
    models: { default: model },
    nodes,
    ...extra,
  };
}

async function run(
  d: any,
  ok = false,
  withHook = true,
  more: {
    hook?: (e: Ev) => void;
    maxStepsPerTurn?: number;
    tweak?: (fx: any) => void;
    skipValidate?: boolean;
  } = {},
) {
  if (!more.skipValidate) {
    const v = validateFlow(d, {} as any);
    expect(v.errors ?? []).toEqual([]);
  }
  const h = makeHarness();
  const events: Ev[] = [];
  if (ok) h.effects.http = () => Promise.resolve({ status: 200, body: {} });
  more.tweak?.(h.effects);
  if (withHook)
    h.effects.flowError =
      more.hook ??
      ((e) => {
        events.push(e);
      });
  const s = new FlowSession(compileFlow(d), h.effects, {
    sessionId: "s1",
    channel: "voice",
    ...(more.maxStepsPerTurn !== undefined
      ? { maxStepsPerTurn: more.maxStepsPerTurn }
      : {}),
  });
  await s.start();
  await flush();
  return { h, events };
}

const callNode = (extra: Record<string, unknown> = {}): any => ({
  id: "call",
  type: "subflow",
  flow: "s",
  next: "fin",
  ...extra,
});
const sA = (extra: Record<string, unknown> = {}): any => ({
  start: "a",
  nodes: [http("a", { next: "x" }), { id: "x", type: "exit" }],
  ...extra,
});

describe("flow error counting", () => {
  it("counts one handled error when the node has its own onError", async () => {
    const { events, h } = await run(
      doc({}, [http("call", { onError: "rescue" }), fin, rescue]),
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ nodeId: "call", handled: true });
    expect(typeof events[0]!.code).toBe("string");
    expect(h.ends).toEqual(["rescued"]);
  });

  it("an error that reaches the flow-wide onError is one unhandled event", async () => {
    const { events, h } = await run(
      doc({ onError: "rescue" }, [http("call"), fin, rescue]),
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ nodeId: "call", handled: false });
    expect(h.ends).toEqual(["rescued"]);
  });

  it("an error in the errorSubflow itself ends with flow_error, each error counted once unhandled", async () => {
    const withErrSub = doc(
      {
        errorSubflow: "boom",
        subflows: {
          s: {
            start: "a",
            nodes: [http("a", { next: "x" }), { id: "x", type: "exit" }],
          },
          boom: {
            start: "b",
            nodes: [
              http("b", { next: "e" }),
              { id: "e", type: "end", reason: "x" },
            ],
          },
        },
      },
      [{ id: "call", type: "subflow", flow: "s", next: "fin" }, fin],
    );
    const { events, h } = await run(withErrSub);
    expect(events.map((e) => e.handled)).toEqual([false, false]);
    expect(events.map((e) => e.nodeId)).toEqual(["s/a", "boom/b"]);
    expect(h.ends).toEqual(["flow_error"]);
  });

  it("a successful call counts nothing", async () => {
    const { events, h } = await run(
      doc({}, [http("call", { onError: "rescue" }), fin, rescue]),
      true,
    );
    expect(events).toEqual([]);
    expect(h.ends).toEqual(["done"]);
  });

  it("an error inside a sub-flow caught by the call node's onError is one handled event", async () => {
    const d = doc(
      {
        subflows: {
          s: {
            start: "a",
            nodes: [http("a", { next: "x" }), { id: "x", type: "exit" }],
          },
        },
      },
      [
        {
          id: "call",
          type: "subflow",
          flow: "s",
          next: "fin",
          onError: "rescue",
        },
        fin,
        rescue,
      ],
    );
    const { events, h } = await run(d);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      nodeId: "s/a",
      flow: "s",
      handled: true,
    });
    expect(h.ends).toEqual(["rescued"]);
  });

  it("a sub-flow error reaching the errorSubflow is one unhandled event", async () => {
    const d = doc(
      {
        errorSubflow: "oops",
        subflows: {
          s: {
            start: "a",
            nodes: [http("a", { next: "x" }), { id: "x", type: "exit" }],
          },
          oops: {
            start: "e",
            nodes: [{ id: "e", type: "end", reason: "oops" }],
          },
        },
      },
      [{ id: "call", type: "subflow", flow: "s", next: "fin" }, fin],
    );
    const { events, h } = await run(d);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      nodeId: "s/a",
      flow: "s",
      handled: false,
    });
    expect(h.ends).toEqual(["oops"]);
  });

  it("a node of the main flow and a node in a sub-flow count the same way", async () => {
    const mainD = doc({}, [http("call", { onError: "rescue" }), fin, rescue]);
    const subD = doc(
      {
        subflows: {
          s: {
            start: "a",
            nodes: [
              http("a", { next: "x", onError: "r2" }),
              { id: "x", type: "exit" },
              { id: "r2", type: "exit" },
            ],
          },
        },
      },
      [{ id: "call", type: "subflow", flow: "s", next: "fin" }, fin],
    );
    const a = await run(mainD);
    const b = await run(subD);
    expect(a.events.map((e) => e.handled)).toEqual([true]);
    expect(b.events.map((e) => e.handled)).toEqual([true]);
  });

  it("does not throw when flowError is absent", async () => {
    const { h } = await run(
      doc({}, [http("call", { onError: "rescue" }), fin, rescue]),
      false,
      false,
    );
    expect(h.ends).toEqual(["rescued"]);
  });

  it("a throwing flowError hook does not change the path", async () => {
    const { h } = await run(
      doc({}, [http("call", { onError: "rescue" }), fin, rescue]),
      false,
      true,
      {
        hook: () => {
          throw new Error("hook boom");
        },
      },
    );
    expect(h.ends).toEqual(["rescued"]);
  });

  it("no handler and no errorSubflow ends flow_error with one unhandled", async () => {
    const { events, h } = await run(doc({}, [http("call"), fin]), false, true, {
      skipValidate: true,
    });
    expect(events).toEqual([
      expect.objectContaining({ nodeId: "call", handled: false }),
    ]);
    expect(h.ends).toEqual(["flow_error"]);
  });

  it("a sub-flow's own onError is one unhandled event", async () => {
    const d = doc(
      {
        subflows: {
          s: {
            start: "a",
            onError: "r",
            nodes: [
              http("a", { next: "x" }),
              { id: "x", type: "exit" },
              { id: "r", type: "exit" },
            ],
          },
        },
      },
      [callNode(), fin],
    );
    const { events } = await run(d);
    expect(events).toEqual([
      expect.objectContaining({ nodeId: "s/a", handled: false }),
    ]);
  });

  it("a call node whose onError is the flow-wide default counts unhandled", async () => {
    const d = doc({ onError: "rescue", subflows: { s: sA() } }, [
      callNode(),
      fin,
      rescue,
    ]);
    const { events, h } = await run(d);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ nodeId: "s/a", handled: false });
    expect(h.ends).toEqual(["rescued"]);
  });

  it("an error unwinds two frames and counts once", async () => {
    const d = doc(
      {
        subflows: {
          s: {
            start: "c",
            nodes: [
              { id: "c", type: "subflow", flow: "t", next: "x" },
              { id: "x", type: "exit" },
            ],
          },
          t: sA(),
        },
      },
      [callNode({ onError: "rescue" }), fin, rescue],
    );
    const { events, h } = await run(d);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ nodeId: "t/a", handled: true });
    expect(h.ends).toEqual(["rescued"]);
  });

  it("an error in a loop body counts once", async () => {
    const d = doc({ subflows: { s: sA() } }, [
      {
        id: "call",
        type: "loop",
        flow: "s",
        times: 3,
        next: "fin",
        onError: "rescue",
      },
      fin,
      rescue,
    ]);
    const { events, h } = await run(d);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ nodeId: "s/a", handled: true });
    expect(h.ends).toEqual(["rescued"]);
  });

  it("an effect failure counts one unhandled event", async () => {
    const d = doc({}, [
      { id: "hi", type: "speak", text: "hello", next: "fin" },
      fin,
    ]);
    const { events, h } = await run(d, false, true, {
      tweak: (fx) => {
        fx.speak = () => {
          throw new Error("speak boom");
        };
      },
    });
    expect(h.ends).toEqual(["error"]);
    expect(events).toEqual([
      {
        nodeId: "hi",
        code: "FLOW_EFFECT_ERROR",
        handled: false,
      },
    ]);
  });

  it("the step limit counts one unhandled event", async () => {
    const d = doc({}, [
      { id: "a", type: "speak", text: "a", next: "b" },
      { id: "b", type: "speak", text: "b", next: "a" },
    ]);
    const { events, h } = await run(d, false, true, {
      maxStepsPerTurn: 5,
      skipValidate: true,
    });
    expect(h.ends).toEqual(["step_limit"]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      code: "FLOW_STEP_LIMIT",
      handled: false,
    });
  });
});
