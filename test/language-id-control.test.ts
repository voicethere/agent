import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  defineAgent,
  getLanguageId,
  resetAgentIpcStateForTests,
  setLanguageId,
} from "../src/runtime.js";
import { installProcessMessageCapture } from "./helpers/process-mock.js";

const SESSION = "lid-1";

type Capture = ReturnType<typeof installProcessMessageCapture>;

async function startSession(
  capture: Capture,
  languageId?: Record<string, unknown>,
  sessionId = SESSION,
): Promise<void> {
  capture.send.mockClear();
  capture.emit({
    type: "session_start",
    sessionId,
    env: {},
    ...(languageId ? { languageId } : {}),
  });
  await vi.waitFor(() =>
    expect(capture.send.mock.calls.map((c) => c[0].type)).toContain(
      "session_start_ack",
    ),
  );
  capture.send.mockClear();
}

function sentSwitches(capture: Capture): Array<Record<string, unknown>> {
  return capture.send.mock.calls
    .map((c) => c[0] as Record<string, unknown>)
    .filter((m) => m.type === "setLanguageId");
}

describe("language id control", () => {
  const childBundleEnv = process.env.__CHILD_BUNDLE_PATH__;

  afterEach(() => {
    vi.useRealTimers();
    resetAgentIpcStateForTests();
    if (childBundleEnv === undefined) delete process.env.__CHILD_BUNDLE_PATH__;
    else process.env.__CHILD_BUNDLE_PATH__ = childBundleEnv;
  });

  it("is not available outside an agent child, without sending", async () => {
    expect(await setLanguageId(SESSION, { enabled: true })).toEqual({
      ok: false,
      reason: "not_available",
    });
    expect(getLanguageId(SESSION)).toEqual({ available: false });
  });

  it("older runner: no languageId in session_start sends nothing", async () => {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    const capture = installProcessMessageCapture();
    defineAgent({});
    await startSession(capture);
    expect(getLanguageId(SESSION)).toEqual({ available: false });
    expect(await setLanguageId(SESSION, { enabled: true })).toEqual({
      ok: false,
      reason: "not_available",
    });
    expect(capture.send).not.toHaveBeenCalled();
  });

  it("available: false sends nothing", async () => {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    const capture = installProcessMessageCapture();
    defineAgent({});
    await startSession(capture, { available: false });
    expect(await setLanguageId(SESSION, { enabled: true })).toEqual({
      ok: false,
      reason: "not_available",
    });
    expect(capture.send).not.toHaveBeenCalled();
  });

  it("rejects a non-boolean enabled as invalid without sending", async () => {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    const capture = installProcessMessageCapture();
    defineAgent({});
    await startSession(capture, { available: true, enabled: false });
    expect(await setLanguageId(SESSION, { enabled: "yes" as never })).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(
      await setLanguageId(
        SESSION,
        undefined as unknown as { enabled: boolean },
      ),
    ).toEqual({ ok: false, reason: "invalid" });
    expect(capture.send).not.toHaveBeenCalled();
  });

  it("sends setLanguageId and resolves ok with loadMs, updating the state", async () => {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    const capture = installProcessMessageCapture();
    defineAgent({});
    await startSession(capture, { available: true, enabled: false });
    expect(getLanguageId(SESSION)).toEqual({ available: true, enabled: false });

    const pending = setLanguageId(SESSION, { enabled: true });
    await vi.waitFor(() => expect(capture.send).toHaveBeenCalled());
    const sent = capture.send.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(sent).toEqual({
      type: "setLanguageId",
      requestId: expect.any(String),
      sessionId: SESSION,
      enabled: true,
    });
    capture.emit({
      type: "setLanguageIdResult",
      requestId: sent.requestId,
      ok: true,
      enabled: true,
      loadMs: 850,
    });
    expect(await pending).toEqual({ ok: true, enabled: true, loadMs: 850 });
    expect(getLanguageId(SESSION)).toEqual({ available: true, enabled: true });
  });

  it.each(["not_available", "load_failed", "timeout"] as const)(
    "passes the runner reason %s through and keeps the state",
    async (reason) => {
      process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
      const capture = installProcessMessageCapture();
      defineAgent({});
      await startSession(capture, { available: true, enabled: false });
      const pending = setLanguageId(SESSION, { enabled: true });
      await vi.waitFor(() => expect(capture.send).toHaveBeenCalled());
      const sent = capture.send.mock.calls[0]?.[0] as { requestId: string };
      capture.emit({
        type: "setLanguageIdResult",
        requestId: sent.requestId,
        ok: false,
        reason,
      });
      expect(await pending).toEqual({ ok: false, reason });
      expect(getLanguageId(SESSION).enabled).toBe(false);
    },
  );

  it("resolves timeout after 25 seconds when the runner never answers", async () => {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    const capture = installProcessMessageCapture();
    defineAgent({});
    await startSession(capture, { available: true, enabled: false });
    vi.useFakeTimers();
    const pending = setLanguageId(SESSION, { enabled: true });
    await vi.advanceTimersByTimeAsync(24_999);
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toEqual({ ok: false, reason: "timeout" });
  });

  it("resolves session_ended for a pending request when the session ends", async () => {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    const capture = installProcessMessageCapture();
    defineAgent({});
    await startSession(capture, { available: true, enabled: false });
    const pending = setLanguageId(SESSION, { enabled: true });
    await vi.waitFor(() => expect(capture.send).toHaveBeenCalled());
    capture.emit({ type: "session_end", sessionId: SESSION });
    expect(await pending).toEqual({ ok: false, reason: "session_ended" });
    expect(getLanguageId(SESSION)).toEqual({ available: false });
  });

  it("a switch with clientId sends it and leaves the session state alone", async () => {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    const capture = installProcessMessageCapture();
    defineAgent({});
    await startSession(capture, { available: true, enabled: false });
    const pending = setLanguageId(SESSION, { enabled: true, clientId: "c1" });
    await vi.waitFor(() => expect(capture.send).toHaveBeenCalled());
    const sent = capture.send.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(sent).toMatchObject({
      type: "setLanguageId",
      enabled: true,
      clientId: "c1",
    });
    capture.emit({
      type: "setLanguageIdResult",
      requestId: sent.requestId,
      ok: true,
      enabled: true,
      loadMs: 0,
    });
    expect(await pending).toEqual({ ok: true, enabled: true, loadMs: 0 });
    expect(getLanguageId(SESSION)).toEqual({ available: true, enabled: false });
  });

  it("languageIdState updates the cached state", async () => {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    const capture = installProcessMessageCapture();
    defineAgent({});
    await startSession(capture, { available: true, enabled: false });
    capture.emit({
      type: "languageIdState",
      sessionId: SESSION,
      enabled: true,
    });
    await vi.waitFor(() =>
      expect(getLanguageId(SESSION)).toEqual({
        available: true,
        enabled: true,
      }),
    );
  });

  it("languageIdState does not make an unavailable session available", async () => {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    const capture = installProcessMessageCapture();
    defineAgent({});
    await startSession(capture, { available: false });
    capture.emit({
      type: "languageIdState",
      sessionId: SESSION,
      enabled: true,
    });
    capture.emit({
      type: "languageIdState",
      sessionId: "other",
      enabled: true,
    });
    await Promise.resolve();
    expect(getLanguageId(SESSION)).toEqual({ available: false });
    expect(getLanguageId("other")).toEqual({ available: false });
  });

  it("overlapping switches answered in reverse order: the last sent wins", async () => {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    const capture = installProcessMessageCapture();
    defineAgent({});
    await startSession(capture, { available: true, enabled: false });
    const first = setLanguageId(SESSION, { enabled: true });
    const second = setLanguageId(SESSION, { enabled: false });
    await vi.waitFor(() => expect(sentSwitches(capture)).toHaveLength(2));
    const [a, b] = sentSwitches(capture);
    // Answer the later request first, then the earlier one.
    capture.emit({
      type: "setLanguageIdResult",
      requestId: b?.requestId,
      ok: true,
      enabled: false,
      loadMs: 0,
    });
    expect(await second).toEqual({ ok: true, enabled: false, loadMs: 0 });
    capture.emit({
      type: "setLanguageIdResult",
      requestId: a?.requestId,
      ok: true,
      enabled: true,
      loadMs: 900,
    });
    expect(await first).toEqual({ ok: true, enabled: true, loadMs: 900 });
    expect(getLanguageId(SESSION)).toEqual({ available: true, enabled: false });
  });

  it("overlapping switches answered in order end on the last sent", async () => {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    const capture = installProcessMessageCapture();
    defineAgent({});
    await startSession(capture, { available: true, enabled: false });
    const first = setLanguageId(SESSION, { enabled: true });
    const second = setLanguageId(SESSION, { enabled: false });
    await vi.waitFor(() => expect(sentSwitches(capture)).toHaveLength(2));
    const [a, b] = sentSwitches(capture);
    capture.emit({
      type: "setLanguageIdResult",
      requestId: a?.requestId,
      ok: true,
      enabled: true,
      loadMs: 900,
    });
    await first;
    expect(getLanguageId(SESSION).enabled).toBe(true);
    capture.emit({
      type: "setLanguageIdResult",
      requestId: b?.requestId,
      ok: true,
      enabled: false,
      loadMs: 0,
    });
    await second;
    expect(getLanguageId(SESSION).enabled).toBe(false);
  });

  describe("shared protocol fixtures", () => {
    function fixture<T>(name: string): T {
      return JSON.parse(
        readFileSync(
          new URL(`./fixtures/protocol/${name}`, import.meta.url),
          "utf8",
        ),
      ) as T;
    }

    it("parses languageIdState through the real dispatch", async () => {
      process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
      const capture = installProcessMessageCapture();
      defineAgent({});
      const state = fixture<{ sessionId: string }>("language-id-state.json");
      await startSession(
        capture,
        { available: true, enabled: false },
        state.sessionId,
      );
      capture.emit(state);
      await vi.waitFor(() =>
        expect(getLanguageId(state.sessionId)).toEqual({
          available: true,
          enabled: true,
        }),
      );
    });

    it("parses setLanguageIdResult through the real dispatch", async () => {
      process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
      const capture = installProcessMessageCapture();
      defineAgent({});
      const result = fixture<{ sessionId: string }>(
        "set-language-id-result.json",
      );
      await startSession(
        capture,
        { available: true, enabled: false },
        result.sessionId,
      );
      const pending = setLanguageId(result.sessionId, { enabled: true });
      await vi.waitFor(() => expect(capture.send).toHaveBeenCalled());
      const sent = capture.send.mock.calls[0]?.[0] as { requestId: string };
      capture.emit({ ...result, requestId: sent.requestId });
      expect(await pending).toEqual({ ok: true, enabled: true, loadMs: 1200 });
    });
  });
});
