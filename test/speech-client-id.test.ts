import { afterEach, describe, expect, it, vi } from "vitest";

import type { SpeechEventMessage } from "../src/index.js";
import { defineAgent, resetAgentIpcStateForTests } from "../src/runtime.js";
import { installProcessMessageCapture } from "./helpers/process-mock.js";

const SESSION = "cid-1";

describe("clientId on speech events", () => {
  const childBundleEnv = process.env.__CHILD_BUNDLE_PATH__;

  afterEach(() => {
    resetAgentIpcStateForTests();
    if (childBundleEnv === undefined) delete process.env.__CHILD_BUNDLE_PATH__;
    else process.env.__CHILD_BUNDLE_PATH__ = childBundleEnv;
  });

  async function setup() {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    const capture = installProcessMessageCapture();
    const events: Record<string, unknown>[] = [];
    const finals: Record<string, unknown>[] = [];
    const langs: Record<string, unknown>[] = [];
    defineAgent({
      onSpeechEvent: (ctx) => void events.push({ ...ctx }),
      onUserSpeechFinal: (ctx) => void finals.push({ ...ctx }),
      onUserLanguage: (ctx) => void langs.push({ ...ctx }),
    });
    capture.emit({ type: "session_start", sessionId: SESSION, env: {} });
    await vi.waitFor(() =>
      expect(capture.send.mock.calls.map((c) => c[0].type)).toContain(
        "session_start_ack",
      ),
    );
    return { capture, events, finals, langs };
  }

  it("passes clientId to every speech handler and omits it when absent", async () => {
    const { capture, events, finals, langs } = await setup();
    capture.emit({
      type: "speech_event",
      sessionId: SESSION,
      clientId: "c-phone",
      event: { type: "user_speech_final", text: "hi" },
    });
    capture.emit({
      type: "speech_event",
      sessionId: SESSION,
      clientId: "c-phone",
      event: { type: "user_language", language: "de" },
    });
    capture.emit({
      type: "speech_event",
      sessionId: SESSION,
      event: { type: "user_speech_final", text: "old runner" },
    });
    await vi.waitFor(() => expect(finals).toHaveLength(2));
    expect(finals[0]).toMatchObject({ clientId: "c-phone", text: "hi" });
    expect(events[0]).toMatchObject({ clientId: "c-phone" });
    expect(langs[0]).toMatchObject({ clientId: "c-phone", language: "de" });
    expect(finals[1]).not.toHaveProperty("clientId");
    expect(events[2]).not.toHaveProperty("clientId");
    expect(finals[1]!.clientId).toBeUndefined();
  });

  it("exports the message type with an optional clientId", () => {
    const m: SpeechEventMessage = {
      type: "speech_event",
      sessionId: "s",
      event: { type: "user_speech_final", text: "x" },
    };
    expect(m.clientId).toBeUndefined();
  });
});
