import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createNodeEffects } from "../../src/flow/effects-node.js";
import { FLOW_LANGUAGE_WAIT_MESSAGE_AFTER_MS } from "../../src/flow/language-wait.js";
import {
  SESSION_START_INIT_DELAY_ENABLED_ENV,
  defineAgent,
  getAppliedVoiceLanguage,
  getVoiceLanguage,
  setVoiceLanguage,
  resetAgentIpcStateForTests,
} from "../../src/runtime.js";
import { installProcessMessageCapture } from "../helpers/process-mock.js";

let capture: ReturnType<typeof installProcessMessageCapture>;
beforeEach(() => {
  resetAgentIpcStateForTests();
  process.env[SESSION_START_INIT_DELAY_ENABLED_ENV] = "false";
  process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
  capture = installProcessMessageCapture();
});
afterEach(() => {
  capture.restore();
  resetAgentIpcStateForTests();
  delete process.env[SESSION_START_INIT_DELAY_ENABLED_ENV];
  delete process.env.__CHILD_BUNDLE_PATH__;
});

it("from wins over a language the runtime detected", async () => {
  defineAgent({});
  capture.emit({
    type: "session_start",
    sessionId: "s1",
    env: { SESSION_ID: "s1" },
  });
  capture.emit({
    type: "speech_event",
    sessionId: "s1",
    event: { type: "user_language", language: "es" },
  });
  await vi.waitFor(() => expect(getVoiceLanguage("s1")).toBe("es"));
  const speaks: string[] = [];
  const fx = createNodeEffects({
    sessionId: "s1",
    env: {},
    providerFor: () => {
      throw new Error("unused");
    },
    log: () => {},
    voiceLanguageSwitchAvailable: true,
    languageSwitchSettingsImpl: () => ({
      waitMessageMode: "end_of_utterance",
      waitMessageSkipWhenReady: true,
      waitMessages: {},
      readyMessageMinMs: 0,
      readyMessages: {},
    }),
    prepareVoiceLanguageImpl: () =>
      new Promise((res) =>
        setTimeout(
          () => res({ ok: true, ready: true, reason: "ready" }),
          FLOW_LANGUAGE_WAIT_MESSAGE_AFTER_MS + 100,
        ),
      ),
    setVoiceLanguageImpl: async () => ({ ok: true, requestId: "r" }),
    waitMessageSpeakImpl: (_s, text) => {
      speaks.push(text);
      return {
        requestId: "q",
        done: Promise.resolve({
          requestId: "q",
          status: "played",
          playedMs: 1,
        }),
        cancel() {},
      };
    },
  });
  await fx.setLanguage!("fr", new AbortController().signal, { from: "en" });
  expect(speaks).toEqual(["One moment, switching to French."]);
});

it("the applied voice language ignores detection and follows real switches", async () => {
  defineAgent({});
  capture.emit({
    type: "session_start",
    sessionId: "s2",
    env: { SESSION_ID: "s2" },
  });
  capture.emit({
    type: "speech_event",
    sessionId: "s2",
    event: { type: "user_language", language: "es" },
  });
  await vi.waitFor(() => expect(getVoiceLanguage("s2")).toBe("es"));
  expect(getAppliedVoiceLanguage("s2")).toBeUndefined();

  capture.emit({
    type: "speech_event",
    sessionId: "s2",
    event: { type: "voice_language_changed", language: "es" },
  });
  await vi.waitFor(() => expect(getAppliedVoiceLanguage("s2")).toBe("es"));

  capture.emit({ type: "session_end", sessionId: "s2" });
  await vi.waitFor(() => expect(getAppliedVoiceLanguage("s2")).toBeUndefined());
});

it("an ok ack stores the language; a one-sided ack stores an empty value", async () => {
  defineAgent({});
  capture.emit({
    type: "session_start",
    sessionId: "s3",
    env: { SESSION_ID: "s3" },
  });
  const ackFor = async (
    req: Parameters<typeof setVoiceLanguage>[1],
    ack: Record<string, unknown>,
  ) => {
    const before = capture.send.mock.calls.filter(
      (c) => (c[0] as { type: string }).type === "voice_language_control",
    ).length;
    const p = setVoiceLanguage("s3", req);
    await vi.waitFor(() =>
      expect(
        capture.send.mock.calls.filter(
          (c) => (c[0] as { type: string }).type === "voice_language_control",
        ).length,
      ).toBeGreaterThan(before),
    );
    const sent = capture.send.mock.calls
      .map((c) => c[0] as { type: string; requestId: string })
      .filter((m) => m.type === "voice_language_control")
      .at(-1)!;
    capture.emit({
      type: "voice_language_control_ack",
      requestId: sent.requestId,
      sessionId: "s3",
      ok: true,
      reason: "applied",
      language: "de",
      ...ack,
    });
    await p;
  };
  await ackFor({ language: "de" }, {});
  expect(getAppliedVoiceLanguage("s3")).toBe("de");
  await ackFor(
    {
      scope: "stt",
      sttVendor: { provider: "deepgram", model: "nova-3", language: "de" },
    },
    { scope: "stt" },
  );
  expect(getAppliedVoiceLanguage("s3")).toBe("");
});
