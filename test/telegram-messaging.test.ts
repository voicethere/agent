import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  defineAgent,
  messaging,
  resetAgentIpcStateForTests,
  sendButtons,
  sendCallButton,
  requestCallPermission,
  sendList,
  sendTemplate,
} from "../src/runtime.js";
import { installProcessMessageCapture } from "./helpers/process-mock.js";

type Sent = { type: string; [key: string]: unknown };

describe("telegram messaging runtime", () => {
  let capture: ReturnType<typeof installProcessMessageCapture>;
  const childBundleEnv = process.env.__CHILD_BUNDLE_PATH__;

  const sentOf = (type: string): Sent[] =>
    capture.send.mock.calls
      .map((call) => call[0] as Sent)
      .filter((m) => m?.type === type);

  const inbound = (channel: "telegram" | "whatsapp", over = {}) => ({
    type: "messaging_message",
    sessionId: "s1",
    conversationId: "c1",
    channel,
    messageId: "m1",
    kind: "text",
    text: "hello",
    receivedAt: "2026-12-08T10:00:00.000Z",
    user:
      channel === "telegram"
        ? { key: "42", telegramId: "42" }
        : { key: "u1", waId: "4917" },
    ...over,
  });

  /** Runs `fn` inside an onMessage turn of a session on `channel`; returns what it threw. */
  async function inTurn(
    channel: "telegram" | "whatsapp",
    fn: (sessionId: string) => Promise<unknown>,
  ): Promise<{ error?: { code?: string } }> {
    let result: { error?: { code?: string } } = {};
    defineAgent({
      onMessage: async (ctx) => {
        try {
          await fn(ctx.sessionId);
        } catch (e) {
          result = { error: e as { code?: string } };
        }
      },
    });
    capture.emit(inbound(channel));
    await vi.waitFor(() =>
      expect(sentOf("messaging_turn_done")).toHaveLength(1),
    );
    return result;
  }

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

  it("a telegram message reaches onMessage with channel telegram and user.telegramId", async () => {
    const onMessage = vi.fn();
    defineAgent({ onMessage });
    capture.emit(inbound("telegram"));
    await vi.waitFor(() =>
      expect(sentOf("messaging_turn_done")).toHaveLength(1),
    );
    expect(onMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: "telegram",
        user: { key: "42", telegramId: "42" },
      }),
    );
  });

  it("callback_data of 64 ASCII bytes passes", async () => {
    defineAgent({
      onMessage: (ctx) => {
        void sendButtons(ctx.sessionId, {
          body: "pick",
          buttons: [{ id: "a".repeat(64), title: "A" }],
        }).catch(() => undefined);
      },
    });
    capture.emit(inbound("telegram"));
    await vi.waitFor(() => expect(sentOf("messaging_send")).toHaveLength(1));
    expect(sentOf("messaging_send")[0]).toMatchObject({
      kind: "interactive_buttons",
    });
  });

  it("callback_data of 22 three-byte chars (66 bytes) throws", async () => {
    const r = await inTurn("telegram", (sid) =>
      sendButtons(sid, {
        body: "pick",
        buttons: [{ id: "€".repeat(22), title: "A" }],
      }),
    );
    expect(r.error?.code).toBe("MSG_INVALID_MESSAGE");
    expect(sentOf("messaging_send")).toHaveLength(0);
  });

  const eight = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ id: `b${i}`, title: `B${i}` }));

  it("rejects 9 buttons on telegram before any IPC", async () => {
    const r = await inTurn("telegram", (sid) =>
      sendButtons(sid, { body: "pick", buttons: eight(9) }),
    );
    expect(r.error?.code).toBe("MSG_INVALID_MESSAGE");
    expect(sentOf("messaging_send")).toHaveLength(0);
  });

  it("accepts 8 buttons on telegram", async () => {
    defineAgent({
      onMessage: (ctx) => {
        void sendButtons(ctx.sessionId, {
          body: "pick",
          buttons: eight(8),
        }).catch(() => undefined);
      },
    });
    capture.emit(inbound("telegram"));
    await vi.waitFor(() => expect(sentOf("messaging_send")).toHaveLength(1));
  });

  it("sendList and sendTemplate on telegram throw MSG_UNSUPPORTED_ON_CHANNEL", async () => {
    const r = await inTurn("telegram", async (sid) => {
      await sendList(sid, {
        body: "b",
        buttonText: "o",
        sections: [{ rows: [{ id: "a", title: "A" }] }],
      }).then(
        () => {
          throw new Error("list should throw");
        },
        (e: { code?: string }) => {
          expect(e.code).toBe("MSG_UNSUPPORTED_ON_CHANNEL");
        },
      );
      await sendTemplate(sid, { name: "n", language: "en" });
    });
    expect(r.error?.code).toBe("MSG_UNSUPPORTED_ON_CHANNEL");
    expect(sentOf("messaging_send")).toHaveLength(0);
  });

  it("sendCallButton sends an IPC message with kind call_button", async () => {
    defineAgent({
      onMessage: (ctx) => {
        void messaging
          .sendCallButton(ctx.sessionId, { text: "Call us", label: "Call" })
          .catch(() => undefined);
      },
    });
    capture.emit(inbound("telegram"));
    await vi.waitFor(() => expect(sentOf("messaging_send")).toHaveLength(1));
    expect(sentOf("messaging_send")[0]).toMatchObject({
      kind: "call_button",
      payload: { text: "Call us", label: "Call" },
    });
  });

  it("sendCallButton validates text (1-4096) and label (1-64)", async () => {
    const r = await inTurn("telegram", async (sid) => {
      await sendCallButton(sid, { text: "x".repeat(4097), label: "Call" }).then(
        () => {
          throw new Error("should throw");
        },
        (e: { code?: string }) => expect(e.code).toBe("MSG_INVALID_MESSAGE"),
      );
      await sendCallButton(sid, { text: "x", label: "" });
    });
    expect(r.error?.code).toBe("MSG_INVALID_MESSAGE");
    expect(sentOf("messaging_send")).toHaveLength(0);
  });

  it("sendCallButton on a whatsapp session throws MSG_UNSUPPORTED_ON_CHANNEL", async () => {
    const r = await inTurn("whatsapp", (sid) =>
      sendCallButton(sid, { text: "x", label: "Call" }),
    );
    expect(r.error?.code).toBe("MSG_UNSUPPORTED_ON_CHANNEL");
    expect(sentOf("messaging_send")).toHaveLength(0);
  });

  it("requestCallPermission sends kind call_permission_request with its body", async () => {
    defineAgent({
      onMessage: (ctx) => {
        void requestCallPermission(ctx.sessionId, {
          body: "May we call you?",
        }).catch(() => undefined);
      },
    });
    capture.emit(inbound("whatsapp"));
    await vi.waitFor(() => expect(sentOf("messaging_send")).toHaveLength(1));
    expect(sentOf("messaging_send")[0]).toMatchObject({
      kind: "call_permission_request",
      payload: { body: "May we call you?" },
    });
  });

  it("requestCallPermission on telegram throws MSG_UNSUPPORTED_ON_CHANNEL", async () => {
    const r = await inTurn("telegram", (sid) => requestCallPermission(sid));
    expect(r.error?.code).toBe("MSG_UNSUPPORTED_ON_CHANNEL");
    expect(sentOf("messaging_send")).toHaveLength(0);
  });

  it("requestCallPermission with a body over 1024 characters throws MSG_INVALID_MESSAGE", async () => {
    const r = await inTurn("whatsapp", (sid) =>
      requestCallPermission(sid, { body: "x".repeat(1025) }),
    );
    expect(r.error?.code).toBe("MSG_INVALID_MESSAGE");
    expect(sentOf("messaging_send")).toHaveLength(0);
  });
});
