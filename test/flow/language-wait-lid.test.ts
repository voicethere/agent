import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createNodeEffects } from "../../src/flow/effects-node.js";
import { FLOW_LANGUAGE_WAIT_MESSAGE_AFTER_MS } from "../../src/flow/language-wait.js";
import {
  SESSION_START_INIT_DELAY_ENABLED_ENV,
  defineAgent,
  getVoiceLanguage,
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
