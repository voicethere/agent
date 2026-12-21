import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FLOW_NODE_CHANNEL_SUPPORT,
  isMessagingChannel,
} from "../src/flow/core/channel-support.js";
import { CHANNEL_LIMITS } from "../src/messaging.js";
import { compileFlow, validateFlow } from "../src/flow/core/index.js";
import { flowEntryIndex } from "../src/flow/core/interpreter.js";
import {
  defineAgent,
  reply,
  resetAgentIpcStateForTests,
  sendButtons,
  sendMedia,
  sendVoice,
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
    defineAgent({ onMessage });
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
