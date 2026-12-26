import { describe, expect, it } from "vitest";
import {
  compileFlow,
  createMockEffects,
  FLOW_NODE_CHANNEL_SUPPORT,
  FlowSession,
  validateFlow,
  type FlowEffects,
} from "../../src/flow/core/index.js";
import { reportableFlowErrorCode } from "../../src/flow/core/error-codes.js";
import { makeHarness } from "./harness.js";

const model = { provider: "openrouter", model: "m", apiKeySecret: "AGENT_K" };

const ignoreNode = (extra: Record<string, unknown> = {}): any => ({
  id: "ig",
  type: "msg_ignore_comments",
  next: "bye",
  onError: "err",
  ...extra,
});

function doc(
  node: any,
  channels: string[] = ["instagram"],
  extra: Record<string, unknown> = {},
): any {
  return {
    ...extra,
    version: 2,
    start: "ig",
    channels,
    models: { default: model },
    nodes: [
      node,
      { id: "bye", type: "end", reason: "done" },
      { id: "err", type: "end", reason: "err" },
    ],
  };
}

function run(
  node: any,
  ignoreComments?: FlowEffects["ignoreComments"],
  channel: "instagram" | "telegram" = "instagram",
) {
  const h = makeHarness();
  const spoken: string[] = [];
  const effects: FlowEffects = {
    ...h.effects,
    sendText: async (t: string) => {
      spoken.push(t);
    },
    sendPrivateReply: async (t: string) => {
      spoken.push(t);
    },
    ...(ignoreComments ? { ignoreComments } : {}),
  };
  const v = validateFlow(doc(node, ["instagram"], { onError: "err" }));
  expect(v.errors).toEqual([]);
  const s = new FlowSession(compileFlow(v.flow!), effects, {
    sessionId: "s1",
    channel,
  });
  return { h, s, spoken };
}

describe("msg_ignore_comments: validation", () => {
  it("is an Instagram-only node with the same shape as other message nodes", () => {
    expect(FLOW_NODE_CHANNEL_SUPPORT.msg_ignore_comments).toEqual([
      "instagram",
    ]);
    expect(validateFlow(doc(ignoreNode())).errors).toEqual([]);
    expect(
      validateFlow(doc(ignoreNode({ scope: "account", days: 365 }))).errors,
    ).toEqual([]);
    for (const channel of ["telegram", "whatsapp", "chat", "voice"]) {
      expect(
        validateFlow(doc(ignoreNode(), [channel])).errors,
        channel,
      ).toContainEqual(
        expect.objectContaining({
          code: "FLOW_NODE_UNSUPPORTED_ON_CHANNEL",
          nodeId: "ig",
        }),
      );
    }
  });

  it.each([
    ["an unknown scope", { scope: "thread" }],
    ["scope as a number", { scope: 1 }],
    ["days 0", { days: 0 }],
    ["days 366", { days: 366 }],
    ["days -1", { days: -1 }],
    ["days 1.5", { days: 1.5 }],
    ["days as text", { days: "7" }],
    ["days null", { days: null }],
    ["another field", { commentId: "c-1" }],
  ])("%s is FLOW_SCHEMA", (_n, extra) => {
    expect(validateFlow(doc(ignoreNode(extra))).errors).toContainEqual(
      expect.objectContaining({ code: "FLOW_SCHEMA", nodeId: "ig" }),
    );
  });

  it("without onError it needs a flow-wide error target, as other message nodes do", () => {
    const { onError: _e, ...noOnError } = ignoreNode();
    expect(validateFlow(doc(noOnError)).errors).toContainEqual(
      expect.objectContaining({
        code: "FLOW_MISSING_ERROR_TARGET",
        nodeId: "ig",
      }),
    );
    expect(
      validateFlow(doc(noOnError, ["instagram"], { onError: "err" })).errors,
    ).toEqual([]);
  });

  it("needs next and refuses a next that does not exist", () => {
    const { next: _n, ...noNext } = ignoreNode();
    expect(validateFlow(doc(noNext)).errors).toContainEqual(
      expect.objectContaining({ code: "FLOW_SCHEMA" }),
    );
    expect(
      validateFlow(doc(ignoreNode({ next: "nowhere" }))).errors,
    ).toContainEqual(expect.objectContaining({ code: "FLOW_UNKNOWN_TARGET" }));
    expect(
      validateFlow(doc(ignoreNode({ onError: "nowhere" }))).errors,
    ).toContainEqual(expect.objectContaining({ code: "FLOW_UNKNOWN_TARGET" }));
  });

  it("MSG_NO_COMMENT is reported as itself, not as EXTERNAL", () => {
    expect(reportableFlowErrorCode("MSG_NO_COMMENT")).toBe("MSG_NO_COMMENT");
  });
});

describe("msg_ignore_comments: running", () => {
  it("defaults to scope post and forever, goes to next, speaks nothing and adds no history", async () => {
    const calls: unknown[][] = [];
    const t = run(ignoreNode(), async (...a) => {
      calls.push(a);
    });
    await t.s.start();
    expect(calls).toEqual([
      [{ scope: "post" }, { turnId: expect.any(String) }],
    ]);
    expect(t.h.ends).toEqual(["done"]);
    expect(t.spoken).toEqual([]);
    expect(t.s.conversation).toEqual([]);
  });

  it("passes scope and days as set", async () => {
    const calls: unknown[][] = [];
    const t = run(ignoreNode({ scope: "account", days: 30 }), async (...a) => {
      calls.push(a);
    });
    await t.s.start();
    expect(calls[0]![0]).toEqual({ scope: "account", days: 30 });
    expect(t.h.ends).toEqual(["done"]);
  });

  it("a refusal takes onError with the gateway code and keeps the history clean", async () => {
    const t = run(ignoreNode(), async () => {
      throw Object.assign(new Error("MSG_NO_COMMENT"), {
        code: "MSG_NO_COMMENT",
      });
    });
    await t.s.start();
    expect(t.h.ends).toEqual(["err"]);
    expect(t.s.variables["lastError.code"]).toBe("MSG_NO_COMMENT");
    expect(t.s.conversation).toEqual([]);
  });

  it("a failure without a code is MSG_SEND_FAILED", async () => {
    const t = run(ignoreNode(), async () => {
      throw new Error("boom");
    });
    await t.s.start();
    expect(t.s.variables["lastError.code"]).toBe("MSG_SEND_FAILED");
  });

  it("a host without the effect takes onError with FLOW_NODE_UNSUPPORTED_ON_CHANNEL", async () => {
    const t = run(ignoreNode());
    await t.s.start();
    expect(t.h.ends).toEqual(["err"]);
    expect(t.s.variables["lastError.code"]).toBe(
      "FLOW_NODE_UNSUPPORTED_ON_CHANNEL",
    );
  });

  it("without onError the flow-wide error target takes the error", async () => {
    const { onError: _e, ...noOnError } = ignoreNode();
    const t = run(noOnError, async () => {
      throw Object.assign(new Error("x"), { code: "MSG_NO_COMMENT" });
    });
    await t.s.start();
    expect(t.s.variables["lastError.code"]).toBe("MSG_NO_COMMENT");
    expect(t.h.ends).toEqual(["err"]);
  });

  it("mocked effects pass ignoreComments through", async () => {
    const seen: unknown[][] = [];
    const fx = createMockEffects(
      {
        ...makeHarness().effects,
        ignoreComments: async (...a: unknown[]) => {
          seen.push(a);
        },
      } as FlowEffects,
      { version: 1, nodes: {} } as any,
    );
    await fx.ignoreComments!({ scope: "post", days: 2 }, { turnId: "t1" });
    expect(seen).toEqual([[{ scope: "post", days: 2 }, { turnId: "t1" }]]);
  });
});
