import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FLOW_CHANNEL_LIMITS,
  FLOW_NODE_CHANNEL_SUPPORT,
  isMessagingChannel,
} from "../src/flow/core/channel-support.js";
import {
  compileFlow,
  META_TEXT_CHANNELS,
  validateFlow,
} from "../src/flow/core/index.js";
import { flowEntryIndex } from "../src/flow/core/interpreter.js";
import { createFlowAgent } from "../src/flow/create-flow-agent.js";
import { CHANNEL_LIMITS } from "../src/messaging.js";
import {
  defineAgent,
  reply,
  resetAgentIpcStateForTests,
  sendButtons,
  sendList,
  sendMedia,
  sendPrivateReply,
  sendVoice,
  setMessagingStateProvider,
} from "../src/runtime.js";
import { makeHarness } from "./flow/harness.js";
import { installProcessMessageCapture } from "./helpers/process-mock.js";

type Sent = { type: string; [key: string]: unknown };

// Facebook Messenger is text only, like Instagram: media and audio are refused, a
// text over 1000 bytes is split and a private reply is one message of at most
// 1000 bytes. Public replies and hiding a comment are quick actions of an
// automation; the agent package has no call or node for them.
describe("facebook messaging runtime", () => {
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
    channel: "facebook",
    messageId: "m1",
    kind: "text",
    text: "hello",
    receivedAt: "2026-12-26T10:00:00.000Z",
    user: { key: "1000000000000001" },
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

  const answer = (req: Sent, result: Record<string, unknown>) =>
    capture.emit({
      type: "messaging_send_result",
      sessionId: "s1",
      requestId: req.requestId,
      ...result,
    });

  it("a facebook session_start makes a messaging session with ctx.channel facebook", async () => {
    const onMessage = vi.fn();
    const onSessionStart = vi.fn();
    defineAgent({ onMessage, onSessionStart });
    capture.emit({
      type: "session_start",
      sessionId: "s1",
      channel: "facebook",
    });
    capture.emit(inbound);
    await vi.waitFor(() =>
      expect(sentOf("messaging_turn_done")).toHaveLength(1),
    );
    expect(onMessage).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "facebook" }),
    );
    expect(onSessionStart).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "facebook" }),
    );
  });

  it("buttons are refused on facebook before any IPC", async () => {
    let error: { code?: string; message?: string } | undefined;
    defineAgent({
      onMessage: async (ctx) => {
        try {
          await sendButtons(ctx.sessionId, {
            body: "pick",
            buttons: [{ id: "a", title: "A" }],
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
    expect(error?.code).toBe("MSG_INVALID_MESSAGE");
    expect(error?.message).toContain("Facebook");
    expect(error?.message).not.toContain("characters");
    expect(sentOf("messaging_send")).toHaveLength(0);
  });

  it("sendList on facebook is refused with MSG_UNSUPPORTED_ON_CHANNEL naming Facebook", async () => {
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
    expect(error?.message).toContain("Facebook");
    expect(sentOf("messaging_send")).toHaveLength(0);
  });

  it("reply after an inbound voice message sends text on facebook, never audio", async () => {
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

  it("sendVoice and sendMedia on facebook throw MSG_UNSUPPORTED_ON_CHANNEL naming Facebook, before any IPC", async () => {
    const errors: { code?: string; message?: string }[] = [];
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
            errors.push(e as { code?: string; message?: string });
          }
        }
      },
    });
    capture.emit(inbound);
    await vi.waitFor(() =>
      expect(sentOf("messaging_turn_done")).toHaveLength(1),
    );
    expect(errors.map((e) => e.code)).toEqual([
      "MSG_UNSUPPORTED_ON_CHANNEL",
      "MSG_UNSUPPORTED_ON_CHANNEL",
    ]);
    for (const e of errors) expect(e.message).toContain("Facebook");
    expect(sentOf("messaging_send")).toHaveLength(0);
  });

  it("sendPrivateReply sends kind private_reply with only the text", async () => {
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
    answer(req, { ok: true, messageId: "fb-1", status: "queued" });
    await vi.waitFor(() => expect(result).toEqual({ messageId: "fb-1" }));
  });

  it.each([
    ["1000 one-byte characters", "x".repeat(1000)],
    ["500 two-byte characters", "é".repeat(500)],
    ["250 four-byte characters", "😀".repeat(250)],
  ])("sendPrivateReply on facebook accepts %s", async (_n, text) => {
    defineAgent({
      onMessage: (ctx) => {
        void sendPrivateReply(ctx.sessionId, text).catch(() => undefined);
      },
    });
    capture.emit(inbound);
    await vi.waitFor(() => expect(sentOf("messaging_send")).toHaveLength(1));
    expect(sentOf("messaging_send")[0]).toMatchObject({ payload: { text } });
  });

  it.each([
    ["1001 one-byte characters", "x".repeat(1001)],
    ["501 two-byte characters", "é".repeat(501)],
    ["251 four-byte characters", "😀".repeat(251)],
    ["blank text", "  "],
  ])(
    "sendPrivateReply on facebook with %s throws MSG_INVALID_MESSAGE before any IPC",
    async (_n, text) => {
      let error: { code?: string } | undefined;
      defineAgent({
        onMessage: async (ctx) => {
          await sendPrivateReply(ctx.sessionId, text).catch((e) => {
            error = e;
          });
        },
      });
      capture.emit(inbound);
      await vi.waitFor(() =>
        expect(sentOf("messaging_turn_done")).toHaveLength(1),
      );
      expect(error?.code).toBe("MSG_INVALID_MESSAGE");
      expect(sentOf("messaging_send")).toHaveLength(0);
    },
  );

  describe("a flow through createFlowAgent", () => {
    const model = {
      provider: "openrouter",
      model: "m",
      apiKeySecret: "AGENT_K",
    };
    const flow = {
      version: 2,
      start: "greet",
      channels: ["facebook"],
      models: { default: model },
      nodes: [
        {
          id: "greet",
          type: "msg_send_text",
          text: "Hi from Facebook",
          next: "bye",
          onError: "bye",
        },
        { id: "t", type: "trigger_entry", name: "comment", next: "priv" },
        {
          id: "priv",
          type: "msg_private_reply",
          text: "Re {{trigger.text}} ({{trigger.activityId}})",
          next: "bye",
          onError: "bye",
        },
        { id: "bye", type: "end", reason: "done" },
      ],
    };

    const boot = (effectsFactory: () => any = () => makeHarness().effects) => {
      expect(validateFlow(flow).errors).toEqual([]);
      defineAgent(
        createFlowAgent({
          flow,
          effectsFactory,
          provider: {} as any,
          env: () => ({}),
        }),
      );
      capture.emit({
        type: "session_start",
        sessionId: "s1",
        env: { SESSION_ID: "s1" },
        channel: "facebook",
      });
    };

    afterEach(() => setMessagingStateProvider(null));

    it("a Messenger message flow sends one text", async () => {
      const sentTexts: string[] = [];
      boot(() => ({
        ...makeHarness().effects,
        sendText: async (text: string) => {
          sentTexts.push(text);
        },
      }));
      capture.emit(inbound);
      await vi.waitFor(() =>
        expect(sentOf("messaging_turn_done")).toHaveLength(1),
      );
      expect(sentOf("messaging_turn_done")[0]!.error).toBeUndefined();
      expect(sentTexts).toEqual(["Hi from Facebook"]);
      expect(sentOf("messaging_send")).toHaveLength(0);
    });

    it("a Facebook comment flow sends one private_reply with the rendered text", async () => {
      boot();
      capture.emit({
        ...inbound,
        trigger: {
          entry: "comment",
          type: "comment.created",
          provider: "facebook",
          automationId: "auto-1",
          text: "price?",
          activityId: "c-1",
          objectId: "post-1",
        },
      });
      await vi.waitFor(() => expect(sentOf("messaging_send")).toHaveLength(1));
      const req = sentOf("messaging_send")[0]!;
      expect(req.kind).toBe("private_reply");
      expect(req.payload).toStrictEqual({ text: "Re price? (c-1)" });
      answer(req, { ok: true, messageId: "fb-2", status: "queued" });
      await vi.waitFor(() =>
        expect(sentOf("messaging_turn_done")).toHaveLength(1),
      );
      expect(sentOf("messaging_turn_done")[0]!.error).toBeUndefined();
    });
  });
});

describe("facebook flow channel", () => {
  const model = { provider: "openrouter", model: "m", apiKeySecret: "AGENT_K" };
  const bye = { id: "bye", type: "end", reason: "done" };
  const fbDoc = (
    second: Record<string, unknown>,
    channels: string[] = ["facebook"],
  ): any => ({
    version: 2,
    start: "hi",
    channels,
    models: { default: model },
    nodes: [second, bye],
  });
  const privateReply = {
    id: "hi",
    type: "msg_private_reply",
    text: "hello",
    next: "bye",
    onError: "bye",
  };
  const sendText = {
    id: "hi",
    type: "msg_send_text",
    text: "hello",
    next: "bye",
    onError: "bye",
  };
  /** A flow whose comment automation enters at `trigger_entry` and answers with `node`. */
  const triggerDoc = (
    node: Record<string, unknown>,
    channels: string[],
  ): any => ({
    version: 2,
    start: "bye",
    channels,
    models: { default: model },
    nodes: [
      { id: "t", type: "trigger_entry", name: "on-comment", next: "hi" },
      node,
      bye,
    ],
  });

  it("a flow serving facebook with msg_send_text validates and enters at start", () => {
    const v = validateFlow(fbDoc(sendText));
    expect(v.errors).toEqual([]);
    const compiled = compileFlow(v.flow!);
    expect(flowEntryIndex(compiled, "facebook")).toBe(compiled.start);
  });

  it("a flow serving Instagram and Facebook validates with the same text node", () => {
    const v = validateFlow(fbDoc(sendText, ["instagram", "facebook"]));
    expect(v.errors).toEqual([]);
    expect(v.warnings).toEqual([]);
  });

  it("a comment flow answers with a private reply on Facebook, and on Instagram and Facebook together", () => {
    for (const channels of [["facebook"], ["instagram", "facebook"]]) {
      const v = validateFlow(triggerDoc(privateReply, channels));
      expect(v.errors, channels.join()).toEqual([]);
      expect(v.warnings, channels.join()).toEqual([]);
    }
  });

  it("a private reply behind a trigger on Telegram + Facebook is a warning naming telegram", () => {
    const v = validateFlow(triggerDoc(privateReply, ["telegram", "facebook"]));
    expect(v.errors).toEqual([]);
    expect(v.warnings).toEqual([
      expect.objectContaining({ code: "FLOW_TRIGGER_NODE_CHANNEL" }),
    ]);
    expect(v.warnings[0]!.message).toContain("telegram");
  });

  it("msg_private_reply runs on Instagram and Facebook only", () => {
    expect(FLOW_NODE_CHANNEL_SUPPORT.msg_private_reply).toEqual([
      ...META_TEXT_CHANNELS,
    ]);
    for (const channel of ["instagram", "facebook"]) {
      expect(validateFlow(fbDoc(privateReply, [channel])).errors).toEqual([]);
    }
    for (const channel of ["telegram", "whatsapp", "chat", "voice"]) {
      expect(
        validateFlow(fbDoc(privateReply, [channel])).errors,
        channel,
      ).toContainEqual(
        expect.objectContaining({
          code: "FLOW_NODE_UNSUPPORTED_ON_CHANNEL",
          nodeId: "hi",
        }),
      );
    }
  });

  const unsupported: [string, Record<string, unknown>][] = [
    [
      "msg_buttons",
      {
        id: "hi",
        type: "msg_buttons",
        body: "pick",
        buttons: [{ id: "a", title: "A", next: "bye" }],
        onOther: "bye",
        onError: "bye",
      },
    ],
    [
      "msg_media",
      {
        id: "hi",
        type: "msg_media",
        mediaType: "image",
        url: "https://example.com/a.png",
        next: "bye",
        onError: "bye",
      },
    ],
    [
      "msg_send_voice",
      {
        id: "hi",
        type: "msg_send_voice",
        text: "hi",
        next: "bye",
        onError: "bye",
      },
    ],
    [
      "wa_template",
      {
        id: "hi",
        type: "wa_template",
        name: "welcome",
        language: "en",
        next: "bye",
        onError: "bye",
      },
    ],
  ];

  it.each(unsupported)(
    "%s on a facebook flow is refused and the message names facebook",
    (_type, node) => {
      const r = validateFlow(fbDoc(node));
      expect(r.errors).toContainEqual(
        expect.objectContaining({
          code: "FLOW_NODE_UNSUPPORTED_ON_CHANNEL",
          nodeId: "hi",
          message: expect.stringContaining("facebook"),
        }),
      );
    },
  );

  it.each([
    ["1000 one-byte characters", "x".repeat(1000)],
    ["500 two-byte characters", "é".repeat(500)],
    ["250 four-byte characters", "😀".repeat(250)],
  ])("msg_private_reply accepts %s on facebook", (_n, text) => {
    expect(validateFlow(fbDoc({ ...privateReply, text })).errors).toEqual([]);
  });

  it.each([
    ["1001 one-byte characters", "x".repeat(1001)],
    ["501 two-byte characters", "é".repeat(501)],
    ["251 four-byte characters", "😀".repeat(251)],
  ])("msg_private_reply with %s is FLOW_SCHEMA", (_n, text) => {
    expect(validateFlow(fbDoc({ ...privateReply, text })).errors).toEqual([
      expect.objectContaining({
        code: "FLOW_SCHEMA",
        nodeId: "hi",
        path: "/nodes/0/text",
        message: expect.stringContaining("1000 bytes"),
      }),
    ]);
  });

  it("a private reply over 1000 bytes behind a trigger is an error that names facebook", () => {
    const v = validateFlow(
      triggerDoc({ ...privateReply, text: "é".repeat(501) }, [
        "telegram",
        "facebook",
      ]),
    );
    expect(v.errors).toEqual([
      expect.objectContaining({ code: "FLOW_SCHEMA", nodeId: "hi" }),
    ]);
    expect(v.errors[0]!.message).toContain("facebook");
  });

  it("is a messaging channel for text nodes, not for buttons, media or voice notes", () => {
    expect(isMessagingChannel("facebook")).toBe(true);
    for (const t of [
      "msg_send_text",
      "msg_listen",
      "msg_reply",
      "trigger_entry",
      "llm",
    ] as const) {
      expect(FLOW_NODE_CHANNEL_SUPPORT[t]).toContain("facebook");
    }
    for (const t of [
      "msg_buttons",
      "msg_media",
      "msg_send_voice",
      "wa_template",
      "speak",
    ] as const) {
      expect(FLOW_NODE_CHANNEL_SUPPORT[t]).not.toContain("facebook");
    }
  });

  it("Facebook has the limits of Instagram, in the flow validator and in the runtime", () => {
    expect(FLOW_CHANNEL_LIMITS.facebook).toEqual(FLOW_CHANNEL_LIMITS.instagram);
    expect(CHANNEL_LIMITS.facebook).toEqual(CHANNEL_LIMITS.instagram);
    expect(CHANNEL_LIMITS.facebook).toMatchObject({
      maxButtons: 0,
      privateReplyBytes: 1000,
      supportsTemplates: false,
      supportsLists: false,
    });
  });
});
