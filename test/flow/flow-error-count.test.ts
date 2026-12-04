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

async function run(d: any, ok = false, withHook = true) {
  const v = validateFlow(d, {} as any);
  expect(v.errors ?? []).toEqual([]);
  const h = makeHarness();
  const events: Ev[] = [];
  if (ok) h.effects.http = () => Promise.resolve({ status: 200, body: {} });
  if (withHook) h.effects.flowError = (e) => void events.push(e);
  const s = new FlowSession(compileFlow(d), h.effects, {
    sessionId: "s1",
    channel: "voice",
  });
  await s.start();
  await flush();
  return { h, events };
}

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
});
