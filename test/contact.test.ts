import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  defineAgent,
  getContactHistory,
  getSessionContact,
  resetAgentIpcStateForTests,
  validateContactAccess,
} from "../src/runtime.js";
import type {
  ContactHistoryRequestMessage,
  ContactHistoryResponseMessage,
  ContactInfo,
} from "../src/protocol.js";
import { installProcessMessageCapture } from "./helpers/process-mock.js";

const CONTACT: ContactInfo = {
  id: "c-1",
  displayName: "Ada",
  attributes: { plan: "pro", secret: "x" },
  identities: [
    { kind: "phone", value: "+4915112345678", verified: true },
    { kind: "whatsapp", value: "***5678", verified: false },
  ],
};

describe("contact", () => {
  let capture: ReturnType<typeof installProcessMessageCapture>;
  const childBundleEnv = process.env.__CHILD_BUNDLE_PATH__;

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

  const sent = (type: string) =>
    capture.send.mock.calls
      .map((c) => c[0] as { type: string; [k: string]: unknown })
      .filter((m) => m?.type === type);

  async function start(
    sessionId: string,
    contact?: unknown,
    handlers: Parameters<typeof defineAgent>[0] = {},
  ) {
    defineAgent(handlers);
    capture.emit({
      type: "session_start",
      sessionId,
      env: {},
      ...(contact !== undefined ? { contact } : {}),
    });
    await vi.waitFor(() => expect(sent("session_start_ack")).toHaveLength(1));
  }

  it("ctx.contact is present on session_start", async () => {
    const seen: unknown[] = [];
    await start("s1", CONTACT, {
      onSessionStart: (c) => void seen.push(c.contact),
    });
    expect(seen[0]).toEqual(CONTACT);
    expect(getSessionContact("s1")).toEqual(CONTACT);
  });

  it("ctx.contact is absent without a contact or with a malformed one", async () => {
    const seen: unknown[] = [];
    defineAgent({ onSessionStart: (c) => void seen.push(c.contact) });
    capture.emit({ type: "session_start", sessionId: "a", env: {} });
    capture.emit({
      type: "session_start",
      sessionId: "b",
      env: {},
      contact: { id: "", attributes: {}, identities: [] },
    });
    await vi.waitFor(() => expect(seen).toHaveLength(2));
    expect(seen).toEqual([undefined, undefined]);
  });

  it("contact config narrows: profile false hides, attributes filters", async () => {
    const seen: unknown[] = [];
    await start("s2", CONTACT, {
      contact: { attributes: ["plan"] },
      onSessionStart: (c) => void seen.push(c.contact),
    });
    expect((seen[0] as ContactInfo).attributes).toEqual({ plan: "pro" });
    expect(sent("session_start_ack")[0]).toMatchObject({
      contactAccess: { attributes: ["plan"] },
    });
  });

  it("profile false drops the contact", async () => {
    const seen: unknown[] = [];
    await start("s3", CONTACT, {
      contact: { profile: false },
      onSessionStart: (c) => void seen.push(c.contact),
    });
    expect(seen[0]).toBeUndefined();
  });

  it("messaging turns carry ctx.contact", async () => {
    const onMessage = vi.fn();
    defineAgent({ onMessage });
    capture.emit({
      type: "messaging_message",
      sessionId: "m1",
      conversationId: "c1",
      channel: "whatsapp",
      messageId: "x1",
      kind: "text",
      text: "hi",
      receivedAt: "2026-12-09T10:00:00Z",
      user: { key: "u1" },
      contact: CONTACT,
    });
    await vi.waitFor(() => expect(onMessage).toHaveBeenCalled());
    expect(onMessage.mock.calls[0]![0].contact).toEqual(CONTACT);
    capture.emit({
      type: "messaging_message",
      sessionId: "m1",
      conversationId: "c1",
      channel: "whatsapp",
      messageId: "x2",
      kind: "text",
      text: "again",
      receivedAt: "2026-12-09T10:01:00Z",
      user: { key: "u1" },
    });
    await vi.waitFor(() => expect(onMessage).toHaveBeenCalledTimes(2));
    expect(onMessage.mock.calls[1]![0]).not.toHaveProperty("contact");
  });

  describe("user_identified", () => {
    const identify = (sessionId: string, contact?: unknown) =>
      capture.emit({
        type: "user_identified",
        sessionId,
        endUser: { id: "u1", verified: true },
        ...(contact !== undefined ? { contact } : {}),
      });

    it("with a contact updates the stored contact", async () => {
      const seen: unknown[] = [];
      await start("i1", undefined, {
        onUserIdentified: (c) => void seen.push(c.contact),
      });
      expect(getSessionContact("i1")).toBeUndefined();
      identify("i1", CONTACT);
      await vi.waitFor(() => expect(seen).toHaveLength(1));
      expect(getSessionContact("i1")).toEqual(CONTACT);
      expect(seen[0]).toEqual(CONTACT);
    });

    it("without a contact keeps the previous one", async () => {
      await start("i2", CONTACT);
      identify("i2");
      await vi.waitFor(() => expect(capture.send).toHaveBeenCalled());
      await new Promise((r) => setTimeout(r, 20));
      expect(getSessionContact("i2")).toEqual(CONTACT);
    });

    it("user_identified with contact null clears the stored contact", async () => {
      const seen: unknown[] = [];
      await start("i4", CONTACT, {
        onUserIdentified: (c) => void seen.push(c.contact),
      });
      expect(getSessionContact("i4")).toEqual(CONTACT);
      identify("i4", null);
      await vi.waitFor(() => expect(seen).toHaveLength(1));
      expect(getSessionContact("i4")).toBeUndefined();
      expect(seen[0]).toBeUndefined();
    });

    it("with profile false it stays undefined", async () => {
      const seen: unknown[] = [];
      await start("i3", undefined, {
        contact: { profile: false },
        onUserIdentified: () => void seen.push(1),
      });
      identify("i3", CONTACT);
      await vi.waitFor(() => expect(seen).toHaveLength(1));
      expect(getSessionContact("i3")).toBeUndefined();
    });
  });

  it("getContactHistory sends no ids, correlates the response", async () => {
    await start("h1", CONTACT);
    capture.send.mockClear();
    const p = getContactHistory("h1", {
      limit: 3,
      maxTurns: 10,
      channels: ["voice", "whatsapp"],
    });
    await vi.waitFor(() => expect(capture.send).toHaveBeenCalled());
    const req = capture.send.mock.calls[0]![0] as ContactHistoryRequestMessage;
    expect(req).toEqual({
      type: "contact_history_request",
      requestId: expect.any(String),
      sessionId: "h1",
      limit: 3,
      maxTurns: 10,
      channels: ["voice", "whatsapp"],
    });
    for (const k of ["contactId", "storeId", "contactStoreId", "userId"]) {
      expect(req).not.toHaveProperty(k);
    }
    const entries = [
      {
        channel: "voice" as const,
        projectId: "p1",
        startedAt: "2026-11-01T10:00:00Z",
        endedAt: "2026-11-01T10:05:00Z",
        turns: [
          { role: "user" as const, text: "hi", at: "2026-11-01T10:00:01Z" },
        ],
      },
    ];
    // A response with another request id is ignored.
    capture.emit({
      type: "contact_history_response",
      requestId: "other",
      ok: true,
      entries: [],
    } satisfies ContactHistoryResponseMessage);
    capture.emit({
      type: "contact_history_response",
      requestId: req.requestId,
      ok: true,
      entries,
    } satisfies ContactHistoryResponseMessage);
    await expect(p).resolves.toEqual({ ok: true, entries });
  });

  it("getContactHistory accepts instagram as a channel and returns its entries", async () => {
    await start("h1", CONTACT);
    capture.send.mockClear();
    const p = getContactHistory("h1", { channels: ["instagram"] });
    await vi.waitFor(() => expect(capture.send).toHaveBeenCalled());
    const req = capture.send.mock.calls[0]![0] as ContactHistoryRequestMessage;
    expect(req.channels).toEqual(["instagram"]);
    const entries = [
      {
        channel: "instagram" as const,
        projectId: "p1",
        startedAt: "2026-12-01T10:00:00Z",
        turns: [
          { role: "user" as const, text: "hi", at: "2026-12-01T10:00:01Z" },
        ],
      },
    ];
    capture.emit({
      type: "contact_history_response",
      requestId: req.requestId,
      ok: true,
      entries,
    });
    await expect(p).resolves.toMatchObject({ ok: true, entries });
  });

  it("getContactHistory defaults limit and maxTurns, omits channels", async () => {
    await start("h2", CONTACT);
    capture.send.mockClear();
    void getContactHistory("h2");
    await vi.waitFor(() => expect(capture.send).toHaveBeenCalled());
    const req = capture.send.mock.calls[0]![0] as Record<string, unknown>;
    expect(req).toMatchObject({ limit: 5, maxTurns: 50 });
    expect(req).not.toHaveProperty("channels");
  });

  it("getContactHistory surfaces the runner reason", async () => {
    await start("h3", CONTACT);
    capture.send.mockClear();
    const p = getContactHistory("h3");
    await vi.waitFor(() => expect(capture.send).toHaveBeenCalled());
    const req = capture.send.mock.calls[0]![0] as { requestId: string };
    capture.emit({
      type: "contact_history_response",
      requestId: req.requestId,
      ok: true,
      reason: "disabled",
      entries: [],
    });
    await expect(p).resolves.toEqual({
      ok: true,
      reason: "disabled",
      entries: [],
    });
  });

  it("getContactHistory times out", async () => {
    vi.useFakeTimers();
    try {
      defineAgent({});
      capture.emit({ type: "session_start", sessionId: "h4", env: {} });
      await vi.advanceTimersByTimeAsync(1000);
      const p = getContactHistory("h4");
      await vi.advanceTimersByTimeAsync(5001);
      await expect(p).resolves.toEqual({
        ok: false,
        reason: "timeout",
        entries: [],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("getContactHistory resolves session_ended when the session ends", async () => {
    await start("h5", CONTACT);
    const p = getContactHistory("h5");
    await vi.waitFor(() =>
      expect(sent("contact_history_request")).toHaveLength(1),
    );
    capture.emit({ type: "session_end", sessionId: "h5" });
    await expect(p).resolves.toEqual({
      ok: false,
      reason: "session_ended",
      entries: [],
    });
  });

  it("history false in config answers disabled without an IPC request", async () => {
    await start("h6", CONTACT, { contact: { history: false } });
    capture.send.mockClear();
    await expect(getContactHistory("h6")).resolves.toEqual({
      ok: true,
      reason: "disabled",
      entries: [],
    });
    expect(sent("contact_history_request")).toHaveLength(0);
  });

  it("local mode (not a runner child) is a mock like getUserHistory", async () => {
    delete process.env.__CHILD_BUNDLE_PATH__;
    await expect(getContactHistory("local")).resolves.toEqual({
      ok: true,
      reason: "local_mock",
      entries: [],
    });
  });
});

describe("validateContactAccess", () => {
  it("accepts valid configs", () => {
    expect(validateContactAccess({})).toEqual({});
    expect(
      validateContactAccess({
        profile: true,
        history: false,
        attributes: ["a"],
      }),
    ).toEqual({ profile: true, history: false, attributes: ["a"] });
  });

  it.each([
    [null],
    ["x"],
    [[]],
    [{ profile: "yes" }],
    [{ history: 1 }],
    [{ attributes: "a" }],
    [{ attributes: ["a", 2] }],
    [{ other: true }],
  ])("rejects %j", (bad) => {
    expect(() => validateContactAccess(bad)).toThrow(TypeError);
  });

  it("defineAgent rejects an invalid contact config", () => {
    expect(() => defineAgent({ contact: { profile: "x" as never } })).toThrow(
      TypeError,
    );
  });
});
