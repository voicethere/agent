import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  defineAgent,
  reply,
  resetAgentIpcStateForTests,
  sendButtons,
  sendList,
  sendMedia,
  sendTemplate,
  sendText,
  setMessagingStateProvider,
} from "../src/runtime.js";
import { MessagingError } from "../src/messaging.js";
import { installProcessMessageCapture } from "./helpers/process-mock.js";

type Sent = { type: string; [key: string]: unknown };

describe("messaging runtime", () => {
  let capture: ReturnType<typeof installProcessMessageCapture>;
  const childBundleEnv = process.env.__CHILD_BUNDLE_PATH__;

  const sentOf = (type: string): Sent[] =>
    capture.send.mock.calls
      .map((call) => call[0] as Sent)
      .filter((m) => m?.type === type);

  const inbound = (over: Record<string, unknown> = {}) => ({
    type: "messaging_message",
    sessionId: "s1",
    conversationId: "c1",
    channel: "whatsapp",
    messageId: "m1",
    kind: "text",
    text: "hello",
    receivedAt: "2026-12-07T10:00:00.000Z",
    user: { key: "u1", waId: "491700000000" },
    ...over,
  });

  beforeEach(() => {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    capture = installProcessMessageCapture();
  });

  afterEach(async () => {
    // Settle turns still waiting on a send before the process.send mock goes away.
    resetAgentIpcStateForTests();
    await new Promise((r) => setTimeout(r, 20));
    capture.restore();
    if (childBundleEnv === undefined) delete process.env.__CHILD_BUNDLE_PATH__;
    else process.env.__CHILD_BUNDLE_PATH__ = childBundleEnv;
  });

  it("a code agent's onMessage sees ctx.trigger on a trigger turn and none otherwise", async () => {
    const onMessage = vi.fn();
    defineAgent({ onMessage });
    const trigger = {
      entry: "welcome",
      type: "message.received",
      provider: "telegram",
      automationId: "a1",
      text: "hello",
    };
    capture.emit(inbound({ messageId: "m1", trigger }));
    capture.emit(inbound({ messageId: "m2" }));
    await vi.waitFor(() =>
      expect(sentOf("messaging_turn_done")).toHaveLength(2),
    );
    expect(onMessage.mock.calls[0]![0].trigger).toEqual(trigger);
    expect("trigger" in onMessage.mock.calls[1]![0]).toBe(false);
  });

  it.each([
    ["a non-object", "oops"],
    [
      "a missing entry",
      {
        type: "message.received",
        provider: "telegram",
        automationId: "a1",
        text: "hi",
      },
    ],
    [
      "an oversized text",
      {
        entry: "welcome",
        type: "message.received",
        provider: "telegram",
        automationId: "a1",
        text: "x".repeat(4097),
      },
    ],
  ])(
    "%s trigger is dropped and the turn runs as a plain message",
    async (_n, trigger) => {
      const onMessage = vi.fn();
      defineAgent({ onMessage });
      capture.emit(inbound({ trigger }));
      await vi.waitFor(() =>
        expect(sentOf("messaging_turn_done")).toHaveLength(1),
      );
      expect(onMessage).toHaveBeenCalledTimes(1);
      expect("trigger" in onMessage.mock.calls[0]![0]).toBe(false);
      expect(sentOf("messaging_turn_done")[0]!.error).toBeUndefined();
    },
  );

  describe("trigger payload", () => {
    const base = {
      entry: "welcome",
      type: "schedule.tick",
      provider: "telegram",
      automationId: "a1",
      text: "",
    };
    const run = async (trigger: unknown) => {
      const onMessage = vi.fn();
      defineAgent({ onMessage });
      capture.emit(inbound({ text: "", trigger }));
      await vi.waitFor(() =>
        expect(sentOf("messaging_turn_done")).toHaveLength(1),
      );
      return onMessage;
    };

    it("passes the payload to ctx.trigger.payload as a frozen copy", async () => {
      const payload = {
        order: { id: "o-1", lines: [1, 2] },
        ok: true,
        n: null,
      };
      const onMessage = await run({ ...base, payload });
      const t = onMessage.mock.calls[0]![0].trigger;
      expect(t).toEqual({ ...base, payload });
      expect(Object.isFrozen(t.payload)).toBe(true);
      expect(Object.isFrozen(t.payload.order)).toBe(true);
      expect(Object.isFrozen(t.payload.order.lines)).toBe(true);
    });

    it("a trigger without payload has no payload key (old shape unchanged)", async () => {
      const onMessage = await run(base);
      const t = onMessage.mock.calls[0]![0].trigger;
      expect(t).toEqual(base);
      expect("payload" in t).toBe(false);
    });

    it("a payload over 16 KiB drops the trigger", async () => {
      const onMessage = await run({
        ...base,
        payload: { blob: "x".repeat(16 * 1024) },
      });
      expect("trigger" in onMessage.mock.calls[0]![0]).toBe(false);
    });

    it.each([
      ["a string", "text"],
      ["an array", [1, 2]],
      ["a number", 5],
    ])("a payload that is %s drops the trigger", async (_n, payload) => {
      const onMessage = await run({ ...base, payload });
      expect("trigger" in onMessage.mock.calls[0]![0]).toBe(false);
    });

    it("a __proto__ key stays an own key", async () => {
      const onMessage = await run({
        ...base,
        payload: JSON.parse('{"__proto__":{"x":1},"a":2}'),
      });
      const t = onMessage.mock.calls[0]![0].trigger;
      expect(Object.keys(t.payload)).toEqual(["__proto__", "a"]);
      expect(Object.getPrototypeOf(t.payload)).toBe(Object.prototype);
      expect(t.payload.x).toBeUndefined();
    });

    it("a payload of exactly 16384 bytes of JSON is accepted", async () => {
      const filler = "x".repeat(16 * 1024 - '{"b":""}'.length);
      const payload = { b: filler };
      expect(Buffer.byteLength(JSON.stringify(payload), "utf8")).toBe(16384);
      const onMessage = await run({ ...base, payload });
      expect(onMessage.mock.calls[0]![0].trigger.payload).toEqual(payload);
    });

    it("an unknown key beside the payload is not carried", async () => {
      const onMessage = await run({ ...base, payload: { a: 1 }, extra: "x" });
      const t = onMessage.mock.calls[0]![0].trigger;
      expect(t).toEqual({ ...base, payload: { a: 1 } });
      expect("extra" in t).toBe(false);
    });
  });

  describe("trigger ids", () => {
    const base = {
      entry: "welcome",
      type: "comment.received",
      provider: "instagram",
      automationId: "a1",
      text: "price?",
    };
    const run = async (trigger: unknown) => {
      const onMessage = vi.fn();
      defineAgent({ onMessage });
      capture.emit(inbound({ trigger }));
      await vi.waitFor(() =>
        expect(sentOf("messaging_turn_done")).toHaveLength(1),
      );
      return onMessage.mock.calls[0]![0];
    };

    it("activityId and objectId of up to 128 characters reach ctx.trigger", async () => {
      const ids = { activityId: "c".repeat(128), objectId: "post-1" };
      const ctx = await run({ ...base, ...ids });
      expect(ctx.trigger).toEqual({ ...base, ...ids });
    });

    it("ids and a payload are carried together", async () => {
      const full = { ...base, activityId: "c-1", payload: { a: 1 } };
      const ctx = await run(full);
      expect(ctx.trigger).toEqual(full);
    });

    it.each([
      ["absent", {}],
      ["null", { activityId: null, objectId: null }],
    ])("ids that are %s give a trigger without id keys", async (_n, ids) => {
      const ctx = await run({ ...base, ...ids });
      expect(ctx.trigger).toStrictEqual(base);
    });

    it.each([
      ["activityId", "too long", "S".repeat(129)],
      ["objectId", "too long", "S".repeat(129)],
      ["activityId", "not a string", 4711],
      ["objectId", "not a string", { id: "SECRET" }],
    ])(
      "%s that is %s drops the trigger and the warning has no value",
      async (key, reason, value) => {
        const ctx = await run({ ...base, [key]: value });
        expect("trigger" in ctx).toBe(false);
        expect(sentOf("messaging_turn_done")[0]!.error).toBeUndefined();
        const logs = JSON.stringify(
          capture.send.mock.calls.map((call) => call[0]),
        );
        expect(logs).toContain(
          `messaging trigger dropped: ${key} is ${reason}`,
        );
        expect(logs).not.toMatch(/SSS|4711|SECRET/);
      },
    );
  });

  it("passes photo bytes as ctx.media.data, and nothing for a bad data field or a voice note", async () => {
    const onMessage = vi.fn();
    defineAgent({ onMessage });
    const bytes = Buffer.from([9, 8, 7]);
    capture.emit(
      inbound({
        messageId: "p1",
        kind: "media",
        text: "caption",
        media: { mimeType: "image/png", bytes: 3, data: bytes },
      }),
    );
    capture.emit(
      inbound({
        messageId: "p2",
        kind: "media",
        media: { mimeType: "image/png", bytes: 3, data: { 0: 9 } },
      }),
    );
    capture.emit(
      inbound({
        messageId: "p3",
        kind: "audio",
        media: { mimeType: "audio/ogg", bytes: 3 },
      }),
    );
    await vi.waitFor(() =>
      expect(sentOf("messaging_turn_done")).toHaveLength(3),
    );
    const media = (i: number) => onMessage.mock.calls[i]![0].media;
    expect(Array.from(media(0).data)).toEqual([9, 8, 7]);
    expect(media(0).mimeType).toBe("image/png");
    expect(media(1)).toEqual({ mimeType: "image/png", bytes: 3 });
    expect("data" in media(2)).toBe(false);
  });

  it("maps messaging_message to onMessage and ends the turn once", async () => {
    const onMessage = vi.fn();
    defineAgent({ onMessage });
    capture.emit(
      inbound({ kind: "audio", transcript: "hi there", text: undefined }),
    );
    await vi.waitFor(() =>
      expect(sentOf("messaging_turn_done")).toHaveLength(1),
    );
    expect(onMessage).toHaveBeenCalledWith({
      sessionId: "s1",
      conversationId: "c1",
      channel: "whatsapp",
      messageId: "m1",
      type: "audio",
      transcript: "hi there",
      receivedAt: "2026-12-07T10:00:00.000Z",
      user: { key: "u1", waId: "491700000000" },
    });
    expect(sentOf("messaging_turn_done")[0]).toEqual({
      type: "messaging_turn_done",
      sessionId: "s1",
      messageId: "m1",
      flowState: null,
    });
  });

  it("sends turn_done only after every send resolved, and resolves {messageId}", async () => {
    let sendPromise: Promise<unknown> | undefined;
    defineAgent({
      onMessage: (ctx) => {
        sendPromise = sendText(ctx.sessionId, "pong");
      },
    });
    capture.emit(inbound());
    await vi.waitFor(() => expect(sentOf("messaging_send")).toHaveLength(1));
    const send = sentOf("messaging_send")[0]!;
    expect(send).toMatchObject({
      kind: "text",
      sessionId: "s1",
      payload: { text: "pong" },
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(sentOf("messaging_turn_done")).toHaveLength(0);
    capture.emit({
      type: "messaging_send_result",
      sessionId: "s1",
      requestId: send.requestId,
      ok: true,
      messageId: "wamid-1",
      status: "accepted",
    });
    await expect(sendPromise).resolves.toEqual({ messageId: "wamid-1" });
    await vi.waitFor(() =>
      expect(sentOf("messaging_turn_done")).toHaveLength(1),
    );
  });

  it("throws an error carrying the code on ok:false", async () => {
    let result: unknown;
    defineAgent({
      onMessage: async (ctx) => {
        try {
          await sendText(ctx.sessionId, "x");
        } catch (error) {
          result = error;
        }
      },
    });
    capture.emit(inbound());
    await vi.waitFor(() => expect(sentOf("messaging_send")).toHaveLength(1));
    capture.emit({
      type: "messaging_send_result",
      sessionId: "s1",
      requestId: sentOf("messaging_send")[0]!.requestId,
      ok: false,
      code: "MSG_WINDOW_CLOSED",
    });
    await vi.waitFor(() =>
      expect(sentOf("messaging_turn_done")).toHaveLength(1),
    );
    expect(result).toBeInstanceOf(MessagingError);
    expect((result as MessagingError).code).toBe("MSG_WINDOW_CLOSED");
  });

  it("sends turn_done with the error when the handler throws", async () => {
    defineAgent({
      onMessage: () => {
        throw new Error("boom");
      },
    });
    capture.emit(inbound());
    await vi.waitFor(() =>
      expect(sentOf("messaging_turn_done")).toHaveLength(1),
    );
    expect(sentOf("messaging_turn_done")[0]).toMatchObject({
      messageId: "m1",
      flowState: null,
      error: "boom",
    });
  });

  it("reports the registered state provider's snapshot as flowState", async () => {
    defineAgent({ onMessage: () => {} });
    setMessagingStateProvider((id) => ({ v: 1, session: id }));
    capture.emit(inbound());
    await vi.waitFor(() =>
      expect(sentOf("messaging_turn_done")).toHaveLength(1),
    );
    expect(sentOf("messaging_turn_done")[0]!.flowState).toEqual({
      v: 1,
      session: "s1",
    });
  });

  it("rejects 4 buttons on WhatsApp with MSG_INVALID_MESSAGE before any IPC", async () => {
    const buttons = [1, 2, 3, 4].map((n) => ({ id: `b${n}`, title: `B${n}` }));
    await expect(
      sendButtons("s1", { body: "pick", buttons }),
    ).rejects.toMatchObject({ code: "MSG_INVALID_MESSAGE" });
    await expect(
      sendButtons("s1", {
        body: "pick",
        buttons: [{ id: "a", title: "x".repeat(21) }],
      }),
    ).rejects.toMatchObject({ code: "MSG_INVALID_MESSAGE" });
    expect(sentOf("messaging_send")).toHaveLength(0);
  });

  it("accepts 3 valid buttons", async () => {
    defineAgent({
      onMessage: (ctx) => {
        void sendButtons(ctx.sessionId, {
          body: "pick",
          buttons: [
            { id: "a", title: "A" },
            { id: "b", title: "B" },
            { id: "c", title: "C" },
          ],
        }).catch(() => undefined);
      },
    });
    capture.emit(inbound());
    await vi.waitFor(() => expect(sentOf("messaging_send")).toHaveLength(1));
    expect(sentOf("messaging_send")[0]).toMatchObject({
      kind: "interactive_buttons",
    });
  });

  it("validates templates", async () => {
    await expect(
      sendTemplate("s1", { name: "", language: "en" }),
    ).rejects.toMatchObject({ code: "MSG_INVALID_MESSAGE" });
  });

  it("reply match answers an audio inbound with voice and text otherwise", async () => {
    defineAgent({
      onMessage: (ctx) => {
        void reply(ctx.sessionId, "ok").catch(() => undefined);
      },
    });
    capture.emit(inbound({ kind: "audio", messageId: "m1" }));
    await vi.waitFor(() => expect(sentOf("messaging_send")).toHaveLength(1));
    expect(sentOf("messaging_send")[0]).toMatchObject({
      kind: "audio",
      payload: { text: "ok" },
    });
    capture.emit({
      type: "messaging_send_result",
      sessionId: "s1",
      requestId: sentOf("messaging_send")[0]!.requestId,
      ok: true,
      messageId: "w1",
      status: "accepted",
    });
    await vi.waitFor(() =>
      expect(sentOf("messaging_turn_done")).toHaveLength(1),
    );
    capture.emit(inbound({ kind: "text", messageId: "m2" }));
    await vi.waitFor(() => expect(sentOf("messaging_send")).toHaveLength(2));
    expect(sentOf("messaging_send")[1]).toMatchObject({ kind: "text" });
  });

  it("session_end rejects a pending send with MSG_SESSION_ENDED", async () => {
    let result: unknown;
    defineAgent({
      onMessage: async (ctx) => {
        try {
          await sendText(ctx.sessionId, "x");
        } catch (error) {
          result = error;
        }
      },
    });
    capture.emit(inbound());
    await vi.waitFor(() => expect(sentOf("messaging_send")).toHaveLength(1));
    capture.emit({ type: "session_end", sessionId: "s1" });
    await vi.waitFor(() => expect(result).toBeInstanceOf(MessagingError));
    expect((result as MessagingError).code).toBe("MSG_SESSION_ENDED");
  });

  it("validates list limits", async () => {
    const row = (id: string, title = "Row") => ({ id, title });
    const rows = (n: number, p: string) =>
      Array.from({ length: n }, (_, i) => row(`${p}${i}`));
    const list = (over: Record<string, unknown>) => ({
      body: "pick",
      buttonText: "Open",
      sections: [{ title: "A", rows: rows(2, "a") }],
      ...over,
    });
    await expect(
      sendList("s1", list({ body: "x".repeat(4097) })),
    ).rejects.toMatchObject({ code: "MSG_INVALID_MESSAGE" });
    await expect(
      sendList(
        "s1",
        list({
          sections: [
            { title: "A", rows: rows(6, "a") },
            { title: "B", rows: rows(6, "b") },
          ],
        }),
      ),
    ).rejects.toMatchObject({ code: "MSG_INVALID_MESSAGE" });
    await expect(
      sendList(
        "s1",
        list({ sections: [{ title: "A", rows: [row("a", "x".repeat(25))] }] }),
      ),
    ).rejects.toMatchObject({ code: "MSG_INVALID_MESSAGE" });
    expect(sentOf("messaging_send")).toHaveLength(0);

    defineAgent({
      onMessage: (ctx) => {
        void sendList(ctx.sessionId, list({ body: "x".repeat(4096) })).catch(
          () => undefined,
        );
        void sendList(
          ctx.sessionId,
          list({
            sections: [
              { title: "A", rows: rows(5, "a") },
              { title: "B", rows: rows(5, "b") },
            ],
          }),
        ).catch(() => undefined);
      },
    });
    capture.emit(inbound());
    await vi.waitFor(() => expect(sentOf("messaging_send")).toHaveLength(2));
  });

  it("sendMedia accepts only image and document", async () => {
    await expect(
      sendMedia("s1", {
        mediaType: "video" as never,
        url: "https://example.com/a.mp4",
      }),
    ).rejects.toMatchObject({ code: "MSG_INVALID_MESSAGE" });
    expect(sentOf("messaging_send")).toHaveLength(0);

    defineAgent({
      onMessage: (ctx) => {
        void sendMedia(ctx.sessionId, {
          mediaType: "image",
          url: "https://example.com/a.png",
        }).catch(() => undefined);
      },
    });
    capture.emit(inbound());
    await vi.waitFor(() => expect(sentOf("messaging_send")).toHaveLength(1));
    expect(sentOf("messaging_send")[0]).toMatchObject({ kind: "media" });
  });

  it("package entry exposes messaging only as a namespace", async () => {
    const pkg = await import("../src/index.js");
    expect(typeof pkg.messaging.reply).toBe("function");
    expect(Object.keys(pkg)).not.toContain("reply");
    expect(Object.keys(pkg)).not.toContain("sendText");
  });
});
