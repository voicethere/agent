import { describe, expect, it } from "vitest";
import {
  compileFlow,
  createMockEffects,
  FlowSession,
  validateMocks,
  type FlowMocks,
} from "../../src/flow/core/index.js";
import { flush, makeHarness } from "./harness.js";

const model = { provider: "openrouter", model: "m", apiKeySecret: "AGENT_K" };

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
      next: "fin",
    },
    { id: "fin", type: "end", reason: "done" },
  ],
};

const mocks = (key: string): unknown => ({
  version: 1,
  nodes: {
    [key]: [{ name: "ok", http: { status: 200, body: { v: "mocked" } } }],
  },
});

describe("sub-flow mocks", () => {
  it("uses a mock keyed by the qualified id", async () => {
    const m = validateMocks(mocks("add/fetch"), flow);
    expect(m.errors).toEqual([]);
    const h = makeHarness();
    const s = new FlowSession(
      compileFlow(flow),
      createMockEffects(h.effects, m.mocks as FlowMocks),
      { sessionId: "s1", channel: "voice" },
    );
    await s.start();
    await flush();
    expect(s.variables["got"]).toBe("mocked");
    expect(h.ends).toEqual(["done"]);
  });

  it("rejects an unqualified key", () => {
    const m = validateMocks(mocks("fetch"), flow);
    expect(m.ok).toBe(false);
    expect(m.errors[0]?.code).toBe("MOCK_UNKNOWN_NODE");
  });
});
