import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FLOW_NODE_CHANNEL_SUPPORT,
  isMessagingChannel,
} from "../src/flow/core/channel-support.js";
import { CHANNEL_LIMITS } from "../src/messaging.js";
import {
  compileFlow,
  createMockEffects,
  validateFlow,
} from "../src/flow/core/index.js";
import { createFlowAgent } from "../src/flow/create-flow-agent.js";
import { makeHarness } from "./flow/harness.js";
import { flowEntryIndex } from "../src/flow/core/interpreter.js";
import {
  defineAgent,
  messaging,
  reply,
  resetAgentIpcStateForTests,
  sendButtons,
  sendList,
  sendMedia,
  sendPrivateReply,
  ignoreComments,
  sendVoice,
  setMessagingStateProvider,
} from "../src/runtime.js";
import { installProcessMessageCapture } from "./helpers/process-mock.js";

type Sent = { type: string; [key: string]: unknown };

describe("instagram messaging runtime", () => {
  let capture: ReturnType<typeof installProcessMessageCapture>;
  const childBundleEnv = process.env.__CHILD_BUNDLE_PATH__;

  const sentOf = (type: string): Sent[] =>
    capture.send.mock.calls
      .map((call) => call[0] as Sent)
      .filter((m) => m?.type === type);

  const inbound = {
    type: "messaging_message",
    sessionId: "s1",
    conversationId: "c1",
    channel: "instagram",
    messageId: "m1",
    kind: "text",
    text: "hello",
    receivedAt: "2026-12-22T10:00:00.000Z",
    user: { key: "17841400000000001" },
  };

  beforeEach(() => {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    capture = installProcessMessageCapture();
  });

  afterEach(async () => {
    resetAgentIpcStateForTests();
    await new Promise((r) => setTimeout(r, 20));
    capture.restore();
    if (childBundleEnv === undefined) delete process.env.__CHILD_BUNDLE_PATH__;
    else process.env.__CHILD_BUNDLE_PATH__ = childBundleEnv;
  });

  it("an instagram session_start makes a messaging session with ctx.channel instagram", async () => {
    const onMessage = vi.fn();
    const onSessionStart = vi.fn();
    defineAgent({ onMessage, onSessionStart });
    capture.emit({
      type: "session_start",
      sessionId: "s1",
      channel: "instagram",
    });
    capture.emit(inbound);
    await vi.waitFor(() =>
      expect(sentOf("messaging_turn_done")).toHaveLength(1),
    );
    expect(onMessage).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "instagram" }),
    );
    expect(onSessionStart).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "instagram" }),
    );
  });

  it("sendList on instagram is refused with MSG_UNSUPPORTED_ON_CHANNEL naming Instagram", async () => {
    let error: { code?: string; message?: string } | undefined;
    defineAgent({
      onMessage: async (ctx) => {
        try {
          await sendList(ctx.sessionId, {
            body: "pick",
            buttonText: "Open",
            sections: [{ rows: [{ id: "a", title: "A" }] }],
          });
        } catch (e) {
          error = e as { code?: string; message?: string };
        }
      },
    });
    capture.emit(inbound);
    await vi.waitFor(() =>
      expect(sentOf("messaging_turn_done")).toHaveLength(1),
    );
    expect(error?.code).toBe("MSG_UNSUPPORTED_ON_CHANNEL");
    expect(error?.message).toContain("Instagram");
    expect(sentOf("messaging_send")).toHaveLength(0);
  });

  it("buttons are refused on instagram before any IPC", async () => {
    let error: { code?: string } | undefined;
    defineAgent({
      onMessage: async (ctx) => {
        try {
          await sendButtons(ctx.sessionId, {
            body: "pick",
            buttons: [{ id: "a", title: "A" }],
          });
        } catch (e) {
          error = e as { code?: string };
        }
      },
    });
    capture.emit(inbound);
    await vi.waitFor(() =>
      expect(sentOf("messaging_turn_done")).toHaveLength(1),
    );
    expect(error?.code).toBe("MSG_INVALID_MESSAGE");
    expect(sentOf("messaging_send")).toHaveLength(0);
  });
  it("reply after an inbound voice message sends text on instagram, never audio", async () => {
    defineAgent({
      onMessage: async (ctx) => {
        void reply(ctx.sessionId, "hi").catch(() => undefined);
      },
    });
    capture.emit({
      ...inbound,
      kind: "audio",
      transcript: "hello",
      text: undefined,
    });
    await vi.waitFor(() => expect(sentOf("messaging_send")).toHaveLength(1));
    expect(sentOf("messaging_send")[0]).toMatchObject({
      kind: "text",
      payload: { text: "hi" },
    });
    expect(
      sentOf("messaging_send").filter((m) => m.kind === "audio"),
    ).toHaveLength(0);
  });

  it("sendVoice and sendMedia on instagram throw MSG_UNSUPPORTED_ON_CHANNEL before any IPC", async () => {
    const codes: (string | undefined)[] = [];
    defineAgent({
      onMessage: async (ctx) => {
        for (const f of [
          () => sendVoice(ctx.sessionId, "hi"),
          () =>
            sendMedia(ctx.sessionId, {
              mediaType: "image",
              url: "https://example.com/a.png",
            }),
        ]) {
          try {
            await f();
          } catch (e) {
            codes.push((e as { code?: string }).code);
          }
        }
      },
    });
    capture.emit(inbound);
    await vi.waitFor(() =>
      expect(sentOf("messaging_turn_done")).toHaveLength(1),
    );
    expect(codes).toEqual([
      "MSG_UNSUPPORTED_ON_CHANNEL",
      "MSG_UNSUPPORTED_ON_CHANNEL",
    ]);
    expect(sentOf("messaging_send")).toHaveLength(0);
  });

  const answer = (req: Sent, result: Record<string, unknown>) =>
    capture.emit({
      type: "messaging_send_result",
      sessionId: "s1",
      requestId: req.requestId,
      ...result,
    });

  it("sendPrivateReply sends kind private_reply with only the text and resolves the message id", async () => {
    let result: unknown;
    defineAgent({
      onMessage: (ctx) => {
        void sendPrivateReply(ctx.sessionId, "See your inbox").then((r) => {
          result = r;
        });
      },
    });
    capture.emit(inbound);
    await vi.waitFor(() => expect(sentOf("messaging_send")).toHaveLength(1));
    const req = sentOf("messaging_send")[0]!;
    expect(req).toStrictEqual({
      type: "messaging_send",
      sessionId: "s1",
      requestId: expect.any(String),
      kind: "private_reply",
      payload: { text: "See your inbox" },
    });
    answer(req, { ok: true, messageId: "ig-1", status: "queued" });
    await vi.waitFor(() => expect(result).toEqual({ messageId: "ig-1" }));
    expect(messaging.sendPrivateReply).toBe(sendPrivateReply);
  });

  it.each([
    ["telegram", "hi", "MSG_UNSUPPORTED_ON_CHANNEL"],
    ["whatsapp", "hi", "MSG_UNSUPPORTED_ON_CHANNEL"],
    ["instagram", "  ", "MSG_INVALID_MESSAGE"],
    ["instagram", "é".repeat(501), "MSG_INVALID_MESSAGE"],
  ])(
    "sendPrivateReply on %s with %j throws %s before any IPC",
    async (channel, text, code) => {
      let error: { code?: string } | undefined;
      defineAgent({
        onMessage: async (ctx) => {
          await sendPrivateReply(ctx.sessionId, text).catch((e) => {
            error = e;
          });
        },
      });
      capture.emit({ ...inbound, channel });
      await vi.waitFor(() =>
        expect(sentOf("messaging_turn_done")).toHaveLength(1),
      );
      expect(error?.code).toBe(code);
      expect(sentOf("messaging_send")).toHaveLength(0);
    },
  );

  it("ignoreComments sends kind ignore_comments with scope post by default and resolves to nothing", async () => {
    let result: unknown = "pending";
    defineAgent({
      onMessage: (ctx) => {
        void ignoreComments(ctx.sessionId).then((r) => {
          result = r;
        });
      },
    });
    capture.emit(inbound);
    await vi.waitFor(() => expect(sentOf("messaging_send")).toHaveLength(1));
    const req = sentOf("messaging_send")[0]!;
    expect(req).toStrictEqual({
      type: "messaging_send",
      sessionId: "s1",
      requestId: expect.any(String),
      kind: "ignore_comments",
      payload: { scope: "post" },
    });
    answer(req, { ok: true, messageId: "ig-1", status: "applied" });
    await vi.waitFor(() => expect(result).toBeUndefined());
    expect(messaging.ignoreComments).toBe(ignoreComments);
  });

  it("ignoreComments sends scope and days as given", async () => {
    defineAgent({
      onMessage: (ctx) => {
        void ignoreComments(ctx.sessionId, {
          scope: "account",
          days: 365,
        }).catch(() => undefined);
      },
    });
    capture.emit(inbound);
    await vi.waitFor(() => expect(sentOf("messaging_send")).toHaveLength(1));
    expect(sentOf("messaging_send")[0]).toMatchObject({
      kind: "ignore_comments",
      payload: { scope: "account", days: 365 },
    });
  });

  it("ignoreComments rejects with the gateway code", async () => {
    let error: { code?: string } | undefined;
    defineAgent({
      onMessage: (ctx) => {
        void ignoreComments(ctx.sessionId).catch((e) => {
          error = e;
        });
      },
    });
    capture.emit(inbound);
    await vi.waitFor(() => expect(sentOf("messaging_send")).toHaveLength(1));
    answer(sentOf("messaging_send")[0]!, { ok: false, code: "MSG_NO_COMMENT" });
    await vi.waitFor(() => expect(error?.code).toBe("MSG_NO_COMMENT"));
  });

  it.each([
    ["telegram", undefined, "MSG_UNSUPPORTED_ON_CHANNEL"],
    ["whatsapp", undefined, "MSG_UNSUPPORTED_ON_CHANNEL"],
    ["instagram", { scope: "thread" }, "MSG_INVALID_MESSAGE"],
    ["instagram", { scope: 1 }, "MSG_INVALID_MESSAGE"],
    ["instagram", { days: 0 }, "MSG_INVALID_MESSAGE"],
    ["instagram", { days: 366 }, "MSG_INVALID_MESSAGE"],
    ["instagram", { days: 1.5 }, "MSG_INVALID_MESSAGE"],
    ["instagram", { days: "7" }, "MSG_INVALID_MESSAGE"],
    ["instagram", { days: null }, "MSG_INVALID_MESSAGE"],
  ])(
    "ignoreComments on %s with %j throws %s before any IPC",
    async (channel, options, code) => {
      let error: { code?: string } | undefined;
      defineAgent({
        onMessage: async (ctx) => {
          await ignoreComments(ctx.sessionId, options as any).catch((e) => {
            error = e;
          });
        },
      });
      capture.emit({ ...inbound, channel });
      await vi.waitFor(() =>
        expect(sentOf("messaging_turn_done")).toHaveLength(1),
      );
      expect(error?.code).toBe(code);
      expect(sentOf("messaging_send")).toHaveLength(0);
    },
  );

  it("sendPrivateReply sends a text of exactly 1000 bytes", async () => {
    const text = "é".repeat(500);
    defineAgent({
      onMessage: (ctx) => {
        void sendPrivateReply(ctx.sessionId, text).catch(() => undefined);
      },
    });
    capture.emit(inbound);
    await vi.waitFor(() => expect(sentOf("messaging_send")).toHaveLength(1));
    expect(sentOf("messaging_send")[0]).toMatchObject({
      kind: "private_reply",
      payload: { text },
    });
  });

  describe("msg_private_reply in a flow", () => {
    const commentFlow = {
      version: 2,
      start: "ask",
      channels: ["instagram"],
      models: {
        default: {
          provider: "openrouter",
          model: "m",
          apiKeySecret: "AGENT_K",
        },
      },
      nodes: [
        { id: "ask", type: "msg_listen", next: "bye" },
        { id: "t", type: "trigger_entry", name: "comment", next: "priv" },
        {
          id: "priv",
          type: "msg_private_reply",
          text: "Re {{trigger.text}} ({{trigger.activityId}} on {{trigger.objectId}})",
          next: "ask",
          onError: "failed",
        },
        {
          id: "failed",
          type: "msg_send_text",
          text: "failed: {{lastError.code}}",
          next: "bye",
          onError: "bye",
        },
        { id: "bye", type: "end", reason: "done" },
      ],
    };
    const comment = {
      ...inbound,
      trigger: {
        entry: "comment",
        type: "comment.received",
        provider: "instagram",
        automationId: "auto-1",
        text: "price?",
        activityId: "c-1",
        objectId: "post-1",
      },
    };

    const boot = () => {
      expect(validateFlow(commentFlow).errors).toEqual([]);
      defineAgent(
        createFlowAgent({
          flow: commentFlow,
          effectsFactory: () => makeHarness().effects,
          provider: {} as any,
          env: () => ({}),
        }),
      );
      capture.emit({
        type: "session_start",
        sessionId: "s1",
        env: { SESSION_ID: "s1" },
        channel: "instagram",
      });
    };

    afterEach(() => setMessagingStateProvider(null));

    it("a comment turn sends exactly one private_reply with the rendered text", async () => {
      boot();
      capture.emit(comment);
      await vi.waitFor(() => expect(sentOf("messaging_send")).toHaveLength(1));
      const req = sentOf("messaging_send")[0]!;
      expect(req.kind).toBe("private_reply");
      expect(req.payload).toStrictEqual({ text: "Re price? (c-1 on post-1)" });
      answer(req, { ok: true, messageId: "ig-1", status: "queued" });
      await vi.waitFor(() =>
        expect(sentOf("messaging_turn_done")).toHaveLength(1),
      );
      const done = sentOf("messaging_turn_done")[0]!;
      expect(done.error).toBeUndefined();
      expect(done.flowState).toMatchObject({ nodeId: "ask" });
      expect(sentOf("messaging_send")).toHaveLength(1);
    });

    it("msg_ignore_comments sends ignore_comments, nothing else, and the turn waits", async () => {
      const flow = {
        ...commentFlow,
        nodes: [
          { id: "ask", type: "msg_listen", next: "bye" },
          { id: "t", type: "trigger_entry", name: "comment", next: "ig" },
          {
            id: "ig",
            type: "msg_ignore_comments",
            scope: "account",
            days: 7,
            next: "ask",
            onError: "bye",
          },
          { id: "bye", type: "end", reason: "done" },
        ],
      };
      expect(validateFlow(flow).errors).toEqual([]);
      defineAgent(
        createFlowAgent({
          flow,
          effectsFactory: () => makeHarness().effects,
          provider: {} as any,
          env: () => ({}),
        }),
      );
      capture.emit({
        type: "session_start",
        sessionId: "s1",
        env: { SESSION_ID: "s1" },
        channel: "instagram",
      });
      capture.emit(comment);
      await vi.waitFor(() => expect(sentOf("messaging_send")).toHaveLength(1));
      const req = sentOf("messaging_send")[0]!;
      expect(req.kind).toBe("ignore_comments");
      expect(req.payload).toStrictEqual({ scope: "account", days: 7 });
      answer(req, { ok: true, messageId: "ig-1", status: "applied" });
      await vi.waitFor(() =>
        expect(sentOf("messaging_turn_done")).toHaveLength(1),
      );
      expect(sentOf("messaging_turn_done")[0]!.flowState).toMatchObject({
        nodeId: "ask",
      });
      expect(sentOf("messaging_send")).toHaveLength(1);
    });

    it("a refused send takes onError with the code and is not repeated", async () => {
      boot();
      capture.emit(comment);
      await vi.waitFor(() => expect(sentOf("messaging_send")).toHaveLength(1));
      answer(sentOf("messaging_send")[0]!, {
        ok: false,
        code: "SOME_REFUSAL",
      });
      await vi.waitFor(() => expect(sentOf("messaging_send")).toHaveLength(2));
      const second = sentOf("messaging_send")[1]!;
      expect(second).toMatchObject({
        kind: "text",
        payload: { text: "failed: SOME_REFUSAL" },
      });
      answer(second, { ok: true, messageId: "ig-2", status: "queued" });
      await vi.waitFor(() =>
        expect(sentOf("messaging_turn_done")).toHaveLength(1),
      );
      expect(sentOf("messaging_send")).toHaveLength(2);
    });
  });
});

describe("instagram flow channel", () => {
  const model = { provider: "openrouter", model: "m", apiKeySecret: "AGENT_K" };
  const igDoc = (second: Record<string, unknown>): any => ({
    version: 2,
    start: "hi",
    channels: ["instagram"],
    models: { default: model },
    nodes: [second, { id: "bye", type: "end", reason: "done" }],
  });

  it("a flow serving instagram with msg_send_text validates and enters at start", () => {
    const d = igDoc({
      id: "hi",
      type: "msg_send_text",
      text: "hello",
      next: "bye",
      onError: "bye",
    });
    const v = validateFlow(d);
    expect(v.errors).toEqual([]);
    const compiled = compileFlow(v.flow!);
    expect(flowEntryIndex(compiled, "instagram")).toBe(compiled.start);
  });

  it("msg_buttons on an instagram flow is FLOW_NODE_UNSUPPORTED_ON_CHANNEL", () => {
    const d = igDoc({
      id: "hi",
      type: "msg_buttons",
      body: "pick",
      buttons: [{ id: "a", title: "A", next: "bye" }],
      onOther: "bye",
      onError: "bye",
    });
    expect(validateFlow(d).errors).toContainEqual(
      expect.objectContaining({
        code: "FLOW_NODE_UNSUPPORTED_ON_CHANNEL",
        nodeId: "hi",
      }),
    );
  });

  const privateReply = {
    id: "hi",
    type: "msg_private_reply",
    text: "hello",
    next: "bye",
    onError: "bye",
  };

  it("msg_private_reply validates on Instagram and Facebook only", () => {
    expect(FLOW_NODE_CHANNEL_SUPPORT.msg_private_reply).toEqual([
      "instagram",
      "facebook",
    ]);
    expect(validateFlow(igDoc(privateReply)).errors).toEqual([]);
    for (const channel of ["telegram", "whatsapp", "chat", "voice"]) {
      const d = { ...igDoc(privateReply), channels: [channel] };
      expect(validateFlow(d).errors, channel).toContainEqual(
        expect.objectContaining({
          code: "FLOW_NODE_UNSUPPORTED_ON_CHANNEL",
          nodeId: "hi",
        }),
      );
    }
  });

  it("msg_private_reply needs text and next, refuses other fields and checks its template", () => {
    const { text: _t, ...noText } = privateReply;
    const { next: _n, ...noNext } = privateReply;
    for (const n of [noText, noNext, { ...privateReply, commentId: "c-1" }]) {
      expect(validateFlow(igDoc(n)).errors).toContainEqual(
        expect.objectContaining({ code: "FLOW_SCHEMA" }),
      );
    }
    const typo = { ...privateReply, text: "{{trigger.activityIdd}}" };
    const v = validateFlow(igDoc(typo));
    expect([...v.errors, ...v.warnings]).toContainEqual(
      expect.objectContaining({ code: "FLOW_UNKNOWN_VARIABLE" }),
    );
    const known = {
      ...privateReply,
      text: "{{trigger.activityId}} {{trigger.objectId}}",
    };
    const ok = validateFlow(igDoc(known));
    expect([...ok.errors, ...ok.warnings]).toEqual([]);
  });

  it.each([
    ["1000 one-byte characters", "x".repeat(1000)],
    ["500 two-byte characters", "é".repeat(500)],
    ["a long text with a template", "x".repeat(1001) + "{{trigger.text}}"],
  ])("msg_private_reply accepts %s", (_n, text) => {
    expect(validateFlow(igDoc({ ...privateReply, text })).errors).toEqual([]);
  });

  it.each([
    ["1001 one-byte characters", "x".repeat(1001)],
    ["501 two-byte characters", "é".repeat(501)],
  ])("msg_private_reply with %s is FLOW_SCHEMA", (_n, text) => {
    expect(validateFlow(igDoc({ ...privateReply, text })).errors).toEqual([
      expect.objectContaining({
        code: "FLOW_SCHEMA",
        nodeId: "hi",
        path: "/nodes/0/text",
        message: expect.stringContaining("1000 bytes"),
      }),
    ]);
  });

  it("mocked effects pass sendPrivateReply through", async () => {
    const sendPrivateReply = vi.fn(async () => {});
    const fx = createMockEffects(
      { ...makeHarness().effects, sendPrivateReply },
      { version: 1, nodes: {} } as any,
    );
    await fx.sendPrivateReply!("hi", { turnId: "t1" });
    expect(sendPrivateReply).toHaveBeenCalledWith("hi", { turnId: "t1" });
  });

  it("is a messaging channel for text nodes, not for buttons, media or voice notes", () => {
    expect(isMessagingChannel("instagram")).toBe(true);
    for (const t of [
      "msg_send_text",
      "msg_listen",
      "msg_reply",
      "trigger_entry",
      "llm",
    ] as const) {
      expect(FLOW_NODE_CHANNEL_SUPPORT[t]).toContain("instagram");
    }
    for (const t of [
      "msg_buttons",
      "msg_media",
      "msg_send_voice",
      "wa_template",
      "speak",
    ] as const) {
      expect(FLOW_NODE_CHANNEL_SUPPORT[t]).not.toContain("instagram");
    }
  });

  it("runtime limits allow no buttons, lists or templates on instagram", () => {
    expect(CHANNEL_LIMITS.instagram).toMatchObject({
      maxButtons: 0,
      supportsTemplates: false,
      supportsLists: false,
    });
  });
});
