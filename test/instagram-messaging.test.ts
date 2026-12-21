import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FLOW_NODE_CHANNEL_SUPPORT,
  isMessagingChannel,
} from "../src/flow/core/channel-support.js";
import { CHANNEL_LIMITS } from "../src/messaging.js";
import {
  defineAgent,
  resetAgentIpcStateForTests,
  sendButtons,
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
});

describe("instagram flow channel", () => {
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
