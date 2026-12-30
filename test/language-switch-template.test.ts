import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetAgentIpcStateForTests } from "../src/runtime.js";
import { installProcessMessageCapture } from "./helpers/process-mock.js";

type Capture = ReturnType<typeof installProcessMessageCapture>;

const SESSION = "ls-1";

type Sent = Record<string, unknown>;

async function startTemplate(
  env: Record<string, string>,
  voiceLanguageSwitch?: Record<string, unknown>,
  languageId?: { available: boolean; enabled?: boolean },
): Promise<{
  capture: Capture;
  everything: () => string[];
  lidSets: () => Sent[];
  spoken: () => string[];
  speaks: () => Sent[];
  vlc: () => Sent[];
  prepares: () => Sent[];
  replays: () => Sent[];
  logs: () => Sent[];
}> {
  vi.resetModules();
  resetAgentIpcStateForTests();
  const capture = installProcessMessageCapture();
  await import("../templates/language-switch/agent.js");
  capture.emit({
    type: "session_start",
    sessionId: SESSION,
    env,
    ...(voiceLanguageSwitch ? { voiceLanguageSwitch } : {}),
    ...(languageId ? { languageId } : {}),
  });
  await vi.waitFor(() =>
    expect(capture.send.mock.calls.map((c) => c[0].type)).toContain(
      "session_start_ack",
    ),
  );
  const sent = () => capture.send.mock.calls.map((c) => c[0]);
  const allSpeaks = () => sent().filter((m) => m.type === "speak");
  // The template says "Hello!" at once and, when language ID cannot be
  // switched on, "How can I help you?". The older tests do not look at either,
  // so they count from after them.
  let skip = 0;
  if (!env.SHERPA_LID_AUTO_SWITCH) {
    skip = languageId ? 1 : 2;
    await vi.waitFor(() => expect(allSpeaks()).toHaveLength(skip));
  }
  return {
    capture,
    everything: () => allSpeaks().map((m) => m.text as string),
    lidSets: () => sent().filter((m) => m.type === "setLanguageId"),
    spoken: () =>
      allSpeaks()
        .slice(skip)
        .map((m) => m.text as string),
    speaks: () => allSpeaks().slice(skip),
    vlc: () => sent().filter((m) => m.type === "voice_language_control"),
    prepares: () => sent().filter((m) => m.type === "voice_language_prepare"),
    replays: () => sent().filter((m) => m.type === "voice_replay_last"),
    logs: () => sent().filter((m) => m.type === "log"),
  };
}

function speech(capture: Capture, event: Record<string, unknown>): void {
  capture.emit({ type: "speech_event", sessionId: SESSION, event });
}

type T = Awaited<ReturnType<typeof startTemplate>>;

const SETTINGS = {
  waitMessageMode: "end_of_utterance",
  waitMessageSkipWhenReady: true,
  waitMessages: {},
  readyMessageMinMs: 2000,
  readyMessages: {},
};

function detect(t: T, language = "de"): void {
  speech(t.capture, { type: "user_language", text: language, language });
}

function final(t: T, text = "guten tag", extra: Sent = {}): void {
  speech(t.capture, { type: "user_speech_final", text, ...extra });
}

async function answerPrepare(
  t: T,
  result: { ok: boolean; ready: boolean; reason: string },
  n = 1,
): Promise<void> {
  await vi.waitFor(() => expect(t.prepares()).toHaveLength(n));
  const req = t.prepares()[n - 1]!;
  t.capture.emit({
    type: "voice_language_prepare_result",
    sessionId: SESSION,
    requestId: req.requestId,
    ...result,
  });
}

async function ackSwap(
  t: T,
  ok = true,
  n = 1,
  reason = "timeout",
): Promise<void> {
  await vi.waitFor(() => expect(t.vlc()).toHaveLength(n));
  const req = t.vlc()[n - 1]!;
  t.capture.emit({
    type: "voice_language_control_ack",
    sessionId: SESSION,
    requestId: req.requestId,
    ok,
    ...(ok ? { language: "de" } : { reason }),
  });
}

async function answerReplay(t: T, ok = true): Promise<void> {
  await vi.waitFor(() => expect(t.replays()).toHaveLength(1));
  t.capture.emit({
    type: "voice_replay_last_result",
    sessionId: SESSION,
    requestId: t.replays()[0]!.requestId,
    ok,
    reason: ok ? "replayed" : "nothing_to_replay",
  });
}

const TIMEOUT = { ok: true, ready: false, reason: "timeout" } as const;

/** Both prepare attempts time out; returns once the unavailable notice is spoken. */
async function bothPreparesTimeOut(t: T): Promise<void> {
  detect(t);
  await vi.waitFor(() => expect(t.prepares()).toHaveLength(1));
  final(t);
  await vi.waitFor(() => expect(t.spoken()).toHaveLength(1));
  speech(t.capture, { type: "agent_speaking_end" });
  await answerPrepare(t, TIMEOUT, 1);
  await vi.waitFor(() => expect(t.spoken()).toHaveLength(2));
  await answerPrepare(t, TIMEOUT, 2);
  await vi.waitFor(() => expect(t.spoken()).toHaveLength(3));
}

const logNames = (t: T): string[] =>
  t
    .logs()
    .map((l) => l.message as string)
    .filter(
      (m) =>
        !m.startsWith("speak control not available") &&
        m !== "language_switch.ask_unavailable",
    );

describe("language-switch message helpers", () => {
  it("picks override, then default, then English", async () => {
    const { WAIT_MESSAGES, pickMessage } =
      await import("../templates/language-switch/agent.js");
    expect(pickMessage(WAIT_MESSAGES, {}, "de")).toBe(WAIT_MESSAGES.de);
    expect(pickMessage(WAIT_MESSAGES, { de: "X" }, "de")).toBe("X");
    expect(pickMessage(WAIT_MESSAGES, {}, "xx")).toBe(WAIT_MESSAGES.en);
    expect(pickMessage(WAIT_MESSAGES, { en: "Y" }, "xx")).toBe("Y");
  });

  it("holding message names the target in the language being left", async () => {
    const { holdingMessageFor } =
      await import("../templates/language-switch/agent.js");
    const state = { waitOverrides: {} };
    expect(holdingMessageFor(state, "en", "de", undefined)).toBe(
      "One moment, switching to German.",
    );
    expect(holdingMessageFor(state, "de", "fr", undefined)).toBe(
      "Einen Moment bitte, ich wechsle auf Französisch.",
    );
    // Unknown code: the code itself, never an empty or broken name.
    expect(holdingMessageFor(state, "en", "xx", undefined)).toBe(
      "One moment, switching to xx.",
    );
    expect(holdingMessageFor(state, "en", "x", undefined)).toBe(
      "One moment, switching to x.",
    );
  });

  it("keeps WAIT_MESSAGES as an alias of HOLDING_MESSAGES", async () => {
    const { HOLDING_MESSAGES, WAIT_MESSAGES } =
      await import("../templates/language-switch/agent.js");
    expect(WAIT_MESSAGES).toBe(HOLDING_MESSAGES);
  });

  it("parses env overrides and ignores invalid input", async () => {
    const { parseMessageOverrides } =
      await import("../templates/language-switch/agent.js");
    expect(parseMessageOverrides(undefined)).toEqual({});
    expect(parseMessageOverrides("not json")).toEqual({});
    expect(parseMessageOverrides("[1]")).toEqual({});
    expect(parseMessageOverrides('{"DE":" Hallo ","fr":3,"es":""}')).toEqual({
      de: "Hallo",
    });
  });
});

describe("language-switch template", () => {
  let capture: Capture | undefined;

  const childBundleEnv = process.env.__CHILD_BUNDLE_PATH__;

  beforeEach(() => {
    // setVoiceLanguage only talks to the runner from a forked agent child.
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
  });

  afterEach(async () => {
    if (childBundleEnv === undefined) delete process.env.__CHILD_BUNDLE_PATH__;
    else process.env.__CHILD_BUNDLE_PATH__ = childBundleEnv;
    vi.useRealTimers();
    // End the session so the template drops its echo timer instead of
    // speaking into a later test.
    capture?.emit({ type: "session_end", sessionId: SESSION });
    await new Promise((r) => setTimeout(r, 5));
    capture?.restore();
    capture = undefined;
    resetAgentIpcStateForTests();
  });

  describe("runner auto-switch", () => {
    it("echoes English text immediately with the English prefix", async () => {
      const t = await startTemplate({ SHERPA_LID_AUTO_SWITCH: "1" });
      capture = t.capture;
      speech(t.capture, { type: "user_speech_final", text: "hello there" });
      await vi.waitFor(() =>
        expect(t.spoken()).toEqual(["you said: hello there"]),
      );
      expect(t.vlc()).toEqual([]);
    });

    it("answers the German final in German after user_language de, without setVoiceLanguage or a fixed sentence", async () => {
      const t = await startTemplate({ SHERPA_LID_AUTO_SWITCH: "true" });
      capture = t.capture;
      speech(t.capture, { type: "user_language", text: "de", language: "de" });
      await new Promise((r) => setTimeout(r, 20));
      expect(t.spoken()).toEqual([]);
      speech(t.capture, {
        type: "user_speech_final",
        text: "guten Tag wie geht es dir",
      });
      await vi.waitFor(() =>
        expect(t.spoken()).toEqual([
          "Du hast gesagt: guten Tag wie geht es dir",
        ]),
      );
      expect(t.vlc()).toEqual([]);
    });

    it("uses the committed language from voice_language_changed", async () => {
      const t = await startTemplate({ SHERPA_LID_AUTO_SWITCH: "1" });
      capture = t.capture;
      speech(t.capture, {
        type: "voice_language_changed",
        text: "de",
        language: "de",
      });
      await new Promise((r) => setTimeout(r, 20));
      speech(t.capture, { type: "user_speech_final", text: "Hallo" });
      await vi.waitFor(() =>
        expect(t.spoken()).toEqual(["Du hast gesagt: Hallo"]),
      );
    });
  });

  describe("manual mode", () => {
    it("(a) ready and fast: swaps without a message, requests the replay, answers the replayed final in the new language", async () => {
      const t = await startTemplate({}, SETTINGS);
      capture = t.capture;
      vi.useFakeTimers({ toFake: ["Date"] });
      detect(t);
      await vi.waitFor(() => expect(t.prepares()).toHaveLength(1));
      expect(t.prepares()[0]!.options).toEqual({
        language: "de",
        scope: "both",
        sttVendor: { provider: "local-sherpa", language: "de" },
        ttsVendor: { provider: "local-sherpa", language: "de" },
      });
      expect(t.spoken()).toEqual([]);
      await answerPrepare(t, { ok: true, ready: true, reason: "ready" });
      vi.setSystemTime(Date.now() + 500);
      final(t);
      await ackSwap(t);
      expect(t.vlc()[0]).toMatchObject({ scope: "both", language: "de" });
      await answerReplay(t);
      await vi.waitFor(() =>
        expect(logNames(t)).toContain("language_switch.committed"),
      );
      expect(t.spoken()).toEqual([]);
      final(t, "guten tag", { replay: true });
      await vi.waitFor(() =>
        expect(t.spoken()).toEqual(["Du hast gesagt: guten tag"]),
      );
      expect(logNames(t)).toEqual([
        "language_switch.session_start",
        "language_switch.detected",
        "language_switch.prepare",
        "language_switch.swap",
        "language_switch.ready_message",
        "language_switch.replay",
        "language_switch.committed",
      ]);
      const ready = t
        .logs()
        .find((l) => l.message === "language_switch.ready_message")!;
      expect(ready.fields).toMatchObject({ played: false, reason: "fast" });
    });

    it("(b) ready but slow: plays the ready message in the new voice before the replay", async () => {
      const t = await startTemplate({}, SETTINGS);
      capture = t.capture;
      vi.useFakeTimers({ toFake: ["Date"] });
      detect(t);
      await answerPrepare(t, { ok: true, ready: true, reason: "ready" });
      vi.setSystemTime(Date.now() + 2500);
      final(t);
      await ackSwap(t);
      await vi.waitFor(() =>
        expect(t.spoken()).toEqual(["Okay, machen wir auf Deutsch weiter."]),
      );
      expect(t.speaks()[0]!.interruptible).toBe(false);
      // The replay waits for the ready message to finish.
      expect(t.replays()).toHaveLength(0);
      speech(t.capture, { type: "agent_speaking_end" });
      await answerReplay(t);
      const ready = t
        .logs()
        .find((l) => l.message === "language_switch.ready_message")!;
      expect(ready.fields).toMatchObject({ played: true, to: "de" });
    });

    it("(c) not ready at the end of the utterance: wait message in the old voice, swap after prepare, no ready message", async () => {
      const t = await startTemplate({}, SETTINGS);
      capture = t.capture;
      detect(t);
      await vi.waitFor(() => expect(t.prepares()).toHaveLength(1));
      final(t);
      await vi.waitFor(() =>
        expect(t.spoken()).toEqual(["One moment, switching to German."]),
      );
      expect("interruptible" in t.speaks()[0]!).toBe(false);
      expect(t.vlc()).toHaveLength(0);
      await answerPrepare(t, { ok: true, ready: true, reason: "ready" });
      speech(t.capture, { type: "agent_speaking_end" });
      await ackSwap(t);
      await answerReplay(t);
      await vi.waitFor(() =>
        expect(logNames(t)).toContain("language_switch.committed"),
      );
      expect(t.spoken()).toHaveLength(1);
      const ready = t
        .logs()
        .find((l) => l.message === "language_switch.ready_message")!;
      expect(ready.fields).toMatchObject({
        played: false,
        reason: "wait_message_played",
      });
    });

    it("(d) immediate mode: wait message at detection, not interruptible, nothing more at the end", async () => {
      const t = await startTemplate(
        {},
        { ...SETTINGS, waitMessageMode: "immediate" },
      );
      capture = t.capture;
      detect(t);
      await vi.waitFor(() => expect(t.spoken()).toHaveLength(1));
      expect(t.speaks()[0]!.interruptible).toBe(false);
      speech(t.capture, { type: "agent_speaking_end" });
      await answerPrepare(t, { ok: true, ready: true, reason: "ready" });
      final(t);
      await ackSwap(t);
      await answerReplay(t);
      await vi.waitFor(() =>
        expect(logNames(t)).toContain("language_switch.committed"),
      );
      expect(t.spoken()).toHaveLength(1);
      const wait = t
        .logs()
        .find((l) => l.message === "language_switch.wait_message")!;
      expect(wait.fields).toMatchObject({ played: true, reason: "immediate" });
    });

    it("(e) off mode and not ready: no message at all", async () => {
      const t = await startTemplate(
        {},
        { ...SETTINGS, waitMessageMode: "off" },
      );
      capture = t.capture;
      detect(t);
      await vi.waitFor(() => expect(t.prepares()).toHaveLength(1));
      final(t);
      await vi.waitFor(() =>
        expect(logNames(t)).toContain("language_switch.wait_message"),
      );
      expect(t.spoken()).toEqual([]);
      await answerPrepare(t, { ok: true, ready: true, reason: "ready" });
      await ackSwap(t);
      await answerReplay(t);
      await vi.waitFor(() =>
        expect(logNames(t)).toContain("language_switch.committed"),
      );
      expect(t.spoken().filter((x) => x.startsWith("One moment"))).toEqual([]);
    });

    it("(f) prepare fails: apologises in the old language and the language stays", async () => {
      const t = await startTemplate({}, SETTINGS);
      capture = t.capture;
      detect(t);
      await answerPrepare(t, {
        ok: false,
        ready: false,
        reason: "pool_failed",
      });
      final(t);
      await vi.waitFor(() =>
        expect(t.spoken()).toEqual([
          "Sorry, I couldn't switch languages. I'll keep going in English.",
        ]),
      );
      expect(t.vlc()).toHaveLength(0);
      expect(t.replays()).toHaveLength(0);
      const failed = t
        .logs()
        .find((l) => l.message === "language_switch.failed")!;
      expect(failed.fields).toMatchObject({
        step: "prepare",
        reason: "pool_failed",
      });
      // The next language event can start a new switch.
      detect(t);
      await vi.waitFor(() => expect(t.prepares()).toHaveLength(2));
    });

    it("(f2) prepare fails after the wait message: apology follows the wait message", async () => {
      const t = await startTemplate({}, SETTINGS);
      capture = t.capture;
      detect(t);
      await vi.waitFor(() => expect(t.prepares()).toHaveLength(1));
      final(t);
      await vi.waitFor(() => expect(t.spoken()).toHaveLength(1));
      await answerPrepare(t, {
        ok: false,
        ready: false,
        reason: "pool_failed",
      });
      await vi.waitFor(() => expect(t.spoken()).toHaveLength(2));
      expect(t.spoken()[1]).toContain("Sorry");
      expect(t.spoken()[1]).toContain("couldn't switch");
    });

    it("holding message names the target in the current language", async () => {
      const t = await startTemplate({}, SETTINGS);
      capture = t.capture;
      detect(t, "de");
      await vi.waitFor(() => expect(t.prepares()).toHaveLength(1));
      final(t);
      await vi.waitFor(() =>
        expect(t.spoken()).toEqual(["One moment, switching to German."]),
      );
    });

    it("first prepare times out: holding message repeats and prepare is called again; second prepare ready -> switch completes", async () => {
      const t = await startTemplate({}, SETTINGS);
      capture = t.capture;
      detect(t);
      await vi.waitFor(() => expect(t.prepares()).toHaveLength(1));
      final(t);
      await vi.waitFor(() =>
        expect(t.spoken()).toEqual(["One moment, switching to German."]),
      );
      // The first prepare times out while the first holding message still plays.
      await answerPrepare(t, TIMEOUT, 1);
      // Re-prepare starts at once ...
      await vi.waitFor(() => expect(t.prepares()).toHaveLength(2));
      const retry = t
        .logs()
        .find((l) => l.message === "language_switch.retry")!;
      expect(retry.fields).toMatchObject({
        from: "en",
        to: "de",
        attempt: 2,
        reason: "timeout",
      });
      // ... but the message is not repeated over the first one.
      await new Promise((r) => setTimeout(r, 30));
      expect(t.spoken()).toHaveLength(1);
      speech(t.capture, { type: "agent_speaking_end" });
      await vi.waitFor(() =>
        expect(t.spoken()).toEqual([
          "One moment, switching to German.",
          "One moment, switching to German.",
        ]),
      );
      expect(t.vlc()).toHaveLength(0);
      await answerPrepare(t, { ok: true, ready: true, reason: "ready" }, 2);
      // The swap waits for the repeated message to finish.
      await new Promise((r) => setTimeout(r, 30));
      expect(t.vlc()).toHaveLength(0);
      speech(t.capture, { type: "agent_speaking_end" });
      await ackSwap(t);
      await answerReplay(t);
      await vi.waitFor(() =>
        expect(logNames(t)).toContain("language_switch.committed"),
      );
      expect(t.prepares()).toHaveLength(2);
      expect(t.vlc()).toHaveLength(1);
      expect(t.replays()).toHaveLength(1);
      expect(t.spoken()).toHaveLength(2);
      expect(logNames(t)).not.toContain("language_switch.unavailable");
    });

    it("both prepares time out: unavailable notice, no setVoiceLanguage, stays in English", async () => {
      const t = await startTemplate({}, SETTINGS);
      capture = t.capture;
      await bothPreparesTimeOut(t);
      expect(t.spoken()).toEqual([
        "One moment, switching to German.",
        "One moment, switching to German.",
        "Sorry, that language isn't available right now. Let's continue in English.",
      ]);
      expect(t.prepares()).toHaveLength(2);
      expect(t.vlc()).toHaveLength(0);
      expect(t.replays()).toHaveLength(0);
      const unavailable = t
        .logs()
        .find((l) => l.message === "language_switch.unavailable")!;
      expect(unavailable.fields).toMatchObject({
        from: "en",
        to: "de",
        attempts: 2,
        reason: "timeout",
      });
      expect(logNames(t)).not.toContain("language_switch.failed");
      // The language stays English: a replayed final is answered in English.
      final(t, "hello", { replay: true });
      await vi.waitFor(() => expect(t.spoken()).toHaveLength(4));
      expect(t.spoken()[3]).toBe("you said: hello");
    });

    it("second prepare fails outright: unavailable notice", async () => {
      const t = await startTemplate({}, SETTINGS);
      capture = t.capture;
      detect(t);
      await vi.waitFor(() => expect(t.prepares()).toHaveLength(1));
      final(t);
      await vi.waitFor(() => expect(t.spoken()).toHaveLength(1));
      speech(t.capture, { type: "agent_speaking_end" });
      await answerPrepare(t, TIMEOUT, 1);
      await vi.waitFor(() => expect(t.spoken()).toHaveLength(2));
      await answerPrepare(
        t,
        { ok: false, ready: false, reason: "pool_failed" },
        2,
      );
      await vi.waitFor(() => expect(t.spoken()).toHaveLength(3));
      expect(t.spoken()[2]).toContain("isn't available");
      expect(t.vlc()).toHaveLength(0);
    });

    it("setVoiceLanguage returns language_unavailable: unavailable notice, not the generic failure text", async () => {
      const t = await startTemplate({}, SETTINGS);
      capture = t.capture;
      detect(t);
      await answerPrepare(t, { ok: true, ready: true, reason: "ready" });
      final(t);
      await ackSwap(t, false, 1, "language_unavailable");
      await vi.waitFor(() => expect(t.spoken()).toHaveLength(1));
      expect(t.spoken()).toEqual([
        "Sorry, that language isn't available right now. Let's continue in English.",
      ]);
      expect(t.replays()).toHaveLength(0);
      expect(logNames(t)).toContain("language_switch.unavailable");
      expect(logNames(t)).not.toContain("language_switch.failed");
      const unavailable = t
        .logs()
        .find((l) => l.message === "language_switch.unavailable")!;
      expect(unavailable.fields).toMatchObject({
        from: "en",
        to: "de",
        reason: "language_unavailable",
      });
    });

    it("project wait text with {language} is substituted", async () => {
      const t = await startTemplate(
        {},
        {
          ...SETTINGS,
          waitMessages: { en: "Hold on, {language} is loading." },
        },
      );
      capture = t.capture;
      detect(t);
      await vi.waitFor(() => expect(t.prepares()).toHaveLength(1));
      final(t);
      await vi.waitFor(() =>
        expect(t.spoken()).toEqual(["Hold on, German is loading."]),
      );
    });

    it("LANGUAGE_SWITCH_UNAVAILABLE_MESSAGES_JSON overrides the notice", async () => {
      const t = await startTemplate(
        {
          LANGUAGE_SWITCH_UNAVAILABLE_MESSAGES_JSON: JSON.stringify({
            en: "That language is not on offer.",
          }),
        },
        SETTINGS,
      );
      capture = t.capture;
      await bothPreparesTimeOut(t);
      expect(t.spoken()[2]).toBe("That language is not on offer.");
    });

    it("off mode: the retry is silent and the unavailable notice is still spoken", async () => {
      const t = await startTemplate(
        {},
        { ...SETTINGS, waitMessageMode: "off" },
      );
      capture = t.capture;
      detect(t);
      await vi.waitFor(() => expect(t.prepares()).toHaveLength(1));
      final(t);
      await vi.waitFor(() =>
        expect(logNames(t)).toContain("language_switch.wait_message"),
      );
      await answerPrepare(t, TIMEOUT, 1);
      await answerPrepare(t, TIMEOUT, 2);
      await vi.waitFor(() => expect(t.spoken()).toHaveLength(1));
      expect(t.spoken()[0]).toContain("isn't available");
    });

    it("replay failure after the swap asks to repeat in the new language", async () => {
      const t = await startTemplate({}, SETTINGS);
      capture = t.capture;
      detect(t);
      await answerPrepare(t, { ok: true, ready: true, reason: "ready" });
      final(t);
      await ackSwap(t);
      await answerReplay(t, false);
      await vi.waitFor(() =>
        expect(logNames(t)).toContain("language_switch.failed"),
      );
      const failed = t
        .logs()
        .find((l) => l.message === "language_switch.failed")!;
      expect(failed.fields).toMatchObject({
        step: "replay",
        reason: "nothing_to_replay",
      });
      expect(failed.fields).toMatchObject({ recovered: "asked_to_repeat" });
      expect(t.spoken()).toEqual([
        "Entschuldigung, können Sie das bitte wiederholen?",
      ]);
      expect(t.speaks()[0]!.interruptible).toBe(false);
      expect(logNames(t)).not.toContain("language_switch.committed");
      // The language stays German: the next replay-free final echoes in German.
      final(t, "hallo", { replay: true });
      await vi.waitFor(() => expect(t.spoken()).toHaveLength(2));
      expect(t.spoken()[1]).toBe("Du hast gesagt: hallo");
    });

    it("(g2) swap fails: apologises and does not replay", async () => {
      const t = await startTemplate({}, SETTINGS);
      capture = t.capture;
      detect(t);
      await answerPrepare(t, { ok: true, ready: true, reason: "ready" });
      final(t);
      await ackSwap(t, false);
      await vi.waitFor(() => expect(t.spoken()).toHaveLength(1));
      expect(t.replays()).toHaveLength(0);
      const failed = t
        .logs()
        .find((l) => l.message === "language_switch.failed")!;
      expect(failed.fields).toMatchObject({ step: "swap", reason: "timeout" });
    });

    it("(h) older runner without settings: defaults are used", async () => {
      const t = await startTemplate({});
      capture = t.capture;
      detect(t);
      await vi.waitFor(() => expect(t.prepares()).toHaveLength(1));
      final(t);
      await vi.waitFor(() =>
        expect(t.spoken()).toEqual(["One moment, switching to German."]),
      );
    });

    it("uses project texts from the session settings, and env overrides win", async () => {
      const t = await startTemplate(
        {},
        { ...SETTINGS, waitMessages: { en: "Hold the line." } },
      );
      capture = t.capture;
      detect(t);
      await vi.waitFor(() => expect(t.prepares()).toHaveLength(1));
      final(t);
      await vi.waitFor(() => expect(t.spoken()).toEqual(["Hold the line."]));
      capture.restore();
      const t2 = await startTemplate(
        {
          LANGUAGE_SWITCH_WAIT_MESSAGES_JSON: JSON.stringify({
            en: "Hold on.",
          }),
        },
        { ...SETTINGS, waitMessages: { en: "Hold the line." } },
      );
      capture = t2.capture;
      detect(t2);
      await vi.waitFor(() => expect(t2.prepares()).toHaveLength(1));
      final(t2);
      await vi.waitFor(() => expect(t2.spoken()).toEqual(["Hold on."]));
    });

    it("ready message falls back through settings, built-in text and an English template", async () => {
      const { readyMessageFor } =
        await import("../templates/language-switch/agent.js");
      expect(readyMessageFor("de", { de: "Weiter." })).toBe("Weiter.");
      expect(readyMessageFor("fr", undefined)).toBe(
        "D'accord, continuons en français.",
      );
      expect(readyMessageFor("ru", undefined)).toBe(
        "Okay, let's continue in Russian.",
      );
      expect(readyMessageFor("xx", undefined)).toBe(
        "Okay, let's continue in xx.",
      );
    });

    it("ignores a second language event while a switch is in flight", async () => {
      const t = await startTemplate({}, SETTINGS);
      capture = t.capture;
      detect(t, "de");
      await vi.waitFor(() => expect(t.prepares()).toHaveLength(1));
      detect(t, "fr");
      await new Promise((r) => setTimeout(r, 30));
      expect(t.prepares()).toHaveLength(1);
    });

    it("(i) log lines use language_switch.<decision> names and never contain the caller's text", async () => {
      const t = await startTemplate({}, SETTINGS);
      capture = t.capture;
      detect(t);
      await vi.waitFor(() => expect(t.prepares()).toHaveLength(1));
      final(t, "my secret phrase");
      await vi.waitFor(() => expect(t.spoken()).toHaveLength(1));
      await answerPrepare(t, { ok: true, ready: true, reason: "ready" });
      speech(t.capture, { type: "agent_speaking_end" });
      await ackSwap(t);
      await answerReplay(t);
      await vi.waitFor(() =>
        expect(logNames(t)).toContain("language_switch.committed"),
      );
      final(t, "my secret phrase", { replay: true });
      const switchLogs = t
        .logs()
        .filter(
          (l) =>
            String(l.message).startsWith("language_switch.") &&
            l.message !== "language_switch.ask_unavailable",
        );
      expect(switchLogs.map((l) => l.message)).toEqual([
        "language_switch.session_start",
        "language_switch.detected",
        "language_switch.wait_message",
        "language_switch.prepare",
        "language_switch.wait_message",
        "language_switch.swap",
        "language_switch.ready_message",
        "language_switch.replay",
        "language_switch.committed",
      ]);
      expect(JSON.stringify(t.logs())).not.toContain("secret phrase");
    });

    it("setVoiceLanguage is not called until the wait message finished", async () => {
      const t = await startTemplate({}, SETTINGS);
      capture = t.capture;
      detect(t);
      await vi.waitFor(() => expect(t.prepares()).toHaveLength(1));
      final(t);
      await vi.waitFor(() => expect(t.spoken()).toHaveLength(1));
      // Prepare resolves while the wait message is still playing.
      await answerPrepare(t, { ok: true, ready: true, reason: "ready" });
      await new Promise((r) => setTimeout(r, 50));
      expect(t.vlc()).toHaveLength(0);
      speech(t.capture, { type: "agent_speaking_end" });
      await vi.waitFor(() => expect(t.vlc()).toHaveLength(1));
      const types = t.capture.send.mock.calls.map((c) => c[0].type as string);
      expect(types.indexOf("speak")).toBeLessThan(
        types.indexOf("voice_language_control"),
      );
      const waited = t
        .logs()
        .find(
          (l) =>
            l.message === "language_switch.wait_message" &&
            (l.fields as Sent).reason === "finished",
        )!;
      expect(waited.fields).toMatchObject({ played: true });
      expect(typeof (waited.fields as Sent).waitedMs).toBe("number");
    });

    it("does not wait again when the immediate wait message already finished", async () => {
      const t = await startTemplate(
        {},
        { ...SETTINGS, waitMessageMode: "immediate" },
      );
      capture = t.capture;
      detect(t);
      await vi.waitFor(() => expect(t.spoken()).toHaveLength(1));
      speech(t.capture, { type: "agent_speaking_end" });
      await answerPrepare(t, { ok: true, ready: true, reason: "ready" });
      final(t);
      await ackSwap(t);
    });

    it("language detected after an unanswered final switches using that final", async () => {
      const t = await startTemplate({}, SETTINGS);
      capture = t.capture;
      final(t, "guten tag");
      await new Promise((r) => setTimeout(r, 30));
      detect(t);
      await vi.waitFor(() => expect(t.prepares()).toHaveLength(1));
      const detected = t
        .logs()
        .find((l) => l.message === "language_switch.detected")!;
      expect(detected.fields).toMatchObject({ afterFinal: true });
      // No second final is needed: the switch is already running.
      await vi.waitFor(() => expect(t.spoken()).toHaveLength(1));
      await answerPrepare(t, { ok: true, ready: true, reason: "ready" });
      speech(t.capture, { type: "agent_speaking_end" });
      await ackSwap(t);
      await answerReplay(t);
      await vi.waitFor(() =>
        expect(logNames(t)).toContain("language_switch.committed"),
      );
    });

    it("clears the speech waiter on session end so no replay is requested", async () => {
      const t = await startTemplate({}, SETTINGS);
      capture = t.capture;
      vi.useFakeTimers({ toFake: ["Date"] });
      detect(t);
      await answerPrepare(t, { ok: true, ready: true, reason: "ready" });
      vi.setSystemTime(Date.now() + 2500);
      final(t);
      await ackSwap(t);
      await vi.waitFor(() => expect(t.spoken()).toHaveLength(1));
      t.capture.emit({ type: "session_end", sessionId: SESSION });
      await new Promise((r) => setTimeout(r, 30));
      expect(t.replays()).toHaveLength(0);
    });

    it("keeps the delayed English echo", async () => {
      const t = await startTemplate({});
      capture = t.capture;
      vi.useFakeTimers();
      speech(t.capture, { type: "user_speech_final", text: "hello" });
      await vi.advanceTimersByTimeAsync(10);
      expect(t.spoken()).toEqual([]);
      await vi.advanceTimersByTimeAsync(4000);
      expect(t.spoken()).toEqual(["you said: hello"]);
    });
  });

  describe("uniform request shape", () => {
    it("profileFor builds the voicethere request", async () => {
      vi.resetModules();
      const { profileFor } =
        await import("../templates/language-switch/agent.js");
      expect(profileFor("de")).toEqual({
        scope: "both",
        language: "de",
        sttVendor: { provider: "voicethere", language: "de" },
        ttsVendor: { provider: "voicethere", language: "de" },
      });
    });

    it.each(["/stt voicethere de", "/stt sherpa de"])(
      "%s sends the uniform STT request",
      async (command) => {
        const t = await startTemplate({}, SETTINGS);
        capture = t.capture;
        t.capture.emit({
          type: "data_channel_message",
          sessionId: SESSION,
          payload: JSON.stringify({ type: "chat", text: command }),
        });
        await vi.waitFor(() => expect(t.vlc()).toHaveLength(1));
        expect(t.vlc()[0]).toMatchObject({
          scope: "stt",
          language: "de",
          sttVendor: { provider: "local-sherpa", language: "de" },
        });
        expect(t.vlc()[0]!.ttsVendor).toBeUndefined();
      },
    );

    it("/tts voicethere de sends the uniform TTS request", async () => {
      const t = await startTemplate({}, SETTINGS);
      capture = t.capture;
      t.capture.emit({
        type: "data_channel_message",
        sessionId: SESSION,
        payload: JSON.stringify({ type: "chat", text: "/tts voicethere de" }),
      });
      await vi.waitFor(() => expect(t.vlc()).toHaveLength(1));
      expect(t.vlc()[0]).toMatchObject({
        scope: "tts",
        language: "de",
        ttsVendor: { provider: "local-sherpa", language: "de" },
      });
    });
  });
});

describe("language-switch asks for the language", () => {
  const childBundleEnv = process.env.__CHILD_BUNDLE_PATH__;
  let capture: Capture | undefined;

  beforeEach(() => {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
  });

  afterEach(async () => {
    if (childBundleEnv === undefined) delete process.env.__CHILD_BUNDLE_PATH__;
    else process.env.__CHILD_BUNDLE_PATH__ = childBundleEnv;
    vi.useRealTimers();
    // End the session so the template drops its echo timer instead of
    // speaking into a later test.
    capture?.emit({ type: "session_end", sessionId: SESSION });
    await new Promise((r) => setTimeout(r, 5));
    capture?.restore();
    capture = undefined;
    resetAgentIpcStateForTests();
  });

  const LID_OFF = { available: true, enabled: false };

  async function answerLid(t: T, n: number, ok = true): Promise<void> {
    await vi.waitFor(() =>
      expect(t.lidSets().length).toBeGreaterThanOrEqual(n),
    );
    const req = t.lidSets()[n - 1]!;
    t.capture.emit({
      type: "setLanguageIdResult",
      requestId: req.requestId,
      ...(ok
        ? { ok: true, enabled: req.enabled, loadMs: 0 }
        : { ok: false, reason: "load_failed" }),
    });
  }

  /** Starts a session and completes the first question. */
  async function asked(env: Record<string, string> = {}): Promise<T> {
    const t = await startTemplate(env, SETTINGS, LID_OFF);
    capture = t.capture;
    await answerLid(t, 1);
    await vi.waitFor(() => expect(t.spoken()).toHaveLength(1));
    return t;
  }

  const QUESTION =
    "Which language would you like to speak? Please answer in that language, in a full sentence.";

  it.each([
    "I want to change my language",
    "can we switch the language",
    "Can you Change the language please",
    "switch languages",
    "another language please",
    "Können wir die Sprache wechseln",
    "Possiamo parlare un'altra lingua",
    "Can we speak another language",
    "Bitte eine andere Sprache",
    "Een andere taal graag",
    "Can we, please, use a different language",
    "On peut parler dans une autre langue",
    "¿Podemos cambiar de idioma?",
    "je voudrais changer de langue",
    "vorrei cambiare lingua",
    "quero mudar de idioma",
    "kunnen we van taal wisselen",
    "chcę zmienić język",
    "давайте сменить язык",
  ])("isLanguageRequest is true for %s", async (text) => {
    const { isLanguageRequest } =
      await import("../templates/language-switch/agent.js");
    expect(isLanguageRequest(text)).toBe(true);
  });

  it.each([
    "I speak another language at home",
    "My wife speaks a different language",
    "Hablo otro idioma en casa",
    "Meine Frau spricht eine andere Sprache",
    "I can speak another language",
    "Yes, I can. We speak another language at home",
    "Ik wil graag een andere taal leren",
    "I would like to learn another language",
    "Ich kann eine andere Sprache",
    "Ich möchte eine andere Sprache",
    "Quiero aprender otro idioma",
    "what is the weather",
  ])("isLanguageRequest is false for %s", async (text) => {
    const { isLanguageRequest } =
      await import("../templates/language-switch/agent.js");
    expect(isLanguageRequest(text)).toBe(false);
  });

  it("ASK_MESSAGES has the nine languages and no slash in a spoken text", async () => {
    const { ASK_MESSAGES } =
      await import("../templates/language-switch/agent.js");
    expect(Object.keys(ASK_MESSAGES).sort()).toEqual([
      "de",
      "en",
      "es",
      "fr",
      "it",
      "nl",
      "pl",
      "pt",
      "ru",
    ]);
    for (const text of Object.values(ASK_MESSAGES)) {
      expect(text).not.toContain("/");
    }
  });

  it("says Hello! once before the on call is answered", async () => {
    const t = await startTemplate({}, SETTINGS, LID_OFF);
    capture = t.capture;
    await vi.waitFor(() => expect(t.lidSets()).toHaveLength(1));
    expect(t.everything()).toEqual(["Hello!"]);
    await answerLid(t, 1);
    await vi.waitFor(() =>
      expect(t.everything()).toEqual(["Hello!", QUESTION]),
    );
  });

  it("a final while detection is still switching on is no answer", async () => {
    const t = await startTemplate({}, SETTINGS, LID_OFF);
    capture = t.capture;
    vi.useFakeTimers();
    final(t, "hello");
    await vi.advanceTimersByTimeAsync(4000);
    expect(t.spoken()).toEqual(["you said: hello"]);
    t.capture.emit({
      type: "setLanguageIdResult",
      requestId: t.lidSets()[0]!.requestId,
      ok: true,
      enabled: true,
      loadMs: 0,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.spoken()).toEqual(["you said: hello", QUESTION]);
    const attempts = t
      .logs()
      .filter((l) => l.message === "language_switch.ask")
      .map((l) => (l.fields as { attempt: number }).attempt);
    expect(attempts).toEqual([1]);
  });

  it("a final from before /language is not counted as an answer", async () => {
    const t = await asked();
    detect(t, "en");
    await answerLid(t, 2);
    vi.useFakeTimers();
    final(t, "what is the weather");
    await vi.advanceTimersByTimeAsync(0);
    t.capture.emit({
      type: "data_channel_message",
      sessionId: SESSION,
      payload: JSON.stringify({ type: "chat", text: "/language" }),
    });
    await vi.advanceTimersByTimeAsync(0);
    t.capture.emit({
      type: "setLanguageIdResult",
      requestId: t.lidSets()[2]!.requestId,
      ok: true,
      enabled: true,
      loadMs: 0,
    });
    await vi.advanceTimersByTimeAsync(4000);
    expect(t.spoken()).toEqual([
      QUESTION,
      QUESTION,
      "you said: what is the weather",
    ]);
    const attempts = t
      .logs()
      .filter((l) => l.message === "language_switch.ask")
      .map((l) => (l.fields as { attempt: number }).attempt);
    expect(attempts).toEqual([1, 1]);
  });

  it("a request phrase as the answer counts as an answer", async () => {
    const t = await asked();
    vi.useFakeTimers();
    final(t, "another language please");
    await vi.advanceTimersByTimeAsync(4000);
    expect(t.spoken()).toEqual([QUESTION, QUESTION]);
    const attempts = t
      .logs()
      .filter((l) => l.message === "language_switch.ask")
      .map((l) => (l.fields as { attempt: number }).attempt);
    expect(attempts).toEqual([1, 2]);
  });

  it("a request phrase in the new language is the switch utterance", async () => {
    const t = await asked();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    final(t, "Ich möchte die Sprache wechseln, Deutsch bitte");
    await vi.advanceTimersByTimeAsync(0);
    detect(t);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.prepares()).toHaveLength(1);
    expect(t.spoken()).toEqual([QUESTION, expect.stringContaining("German")]);
  });

  it("a failed switch-on in the middle of a call speaks the failed text in the current language", async () => {
    const t = await asked();
    detect(t);
    await answerLid(t, 2);
    await answerPrepare(t, { ok: true, ready: true, reason: "ready" });
    final(t, "deutsch bitte");
    await ackSwap(t);
    await answerReplay(t);
    await vi.waitFor(() =>
      expect(logNames(t)).toContain("language_switch.committed"),
    );
    t.capture.emit({
      type: "data_channel_message",
      sessionId: SESSION,
      payload: JSON.stringify({ type: "chat", text: "/language" }),
    });
    await answerLid(t, 3, false);
    await vi.waitFor(() =>
      expect(t.spoken().at(-1)).toContain("Ich bleibe bei Deutsch"),
    );
  });

  it("switches detection on before it speaks the question, in manual mode", async () => {
    const t = await startTemplate({}, SETTINGS, LID_OFF);
    capture = t.capture;
    await vi.waitFor(() => expect(t.lidSets()).toHaveLength(1));
    expect(t.lidSets()[0]).toMatchObject({ enabled: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(t.spoken()).toEqual([]);
    await answerLid(t, 1);
    await vi.waitFor(() => expect(t.spoken()).toEqual([QUESTION]));
    expect(logNames(t)).toContain("language_switch.ask");
  });

  it("speaks a greeting and logs ask_unavailable when detection cannot be switched on", async () => {
    const t = await startTemplate({}, SETTINGS, LID_OFF);
    capture = t.capture;
    await answerLid(t, 1, false);
    await vi.waitFor(() =>
      expect(t.everything()).toEqual(["Hello!", "How can I help you?"]),
    );
    expect(t.logs().map((l) => l.message)).toContain(
      "language_switch.ask_unavailable",
    );
    expect(t.lidSets()).toHaveLength(1);
  });

  it("asks anyway when detection is already on after a failed switch-on", async () => {
    const t = await startTemplate({}, SETTINGS, {
      available: true,
      enabled: true,
    });
    capture = t.capture;
    await answerLid(t, 1, false);
    await vi.waitFor(() => expect(t.spoken()).toEqual([QUESTION]));
  });

  it("uses the env override for the question", async () => {
    const t = await startTemplate(
      { LANGUAGE_SWITCH_ASK_MESSAGES_JSON: '{"en":"Which one?"}' },
      SETTINGS,
      LID_OFF,
    );
    capture = t.capture;
    await answerLid(t, 1);
    await vi.waitFor(() => expect(t.spoken()).toEqual(["Which one?"]));
  });

  it("Mode B never calls setLanguageId and speaks no question", async () => {
    const t = await startTemplate(
      { SHERPA_LID_AUTO_SWITCH: "1" },
      SETTINGS,
      LID_OFF,
    );
    capture = t.capture;
    detect(t);
    final(t);
    await vi.waitFor(() => expect(t.spoken()).toHaveLength(1));
    expect(t.lidSets()).toHaveLength(0);
    expect(t.spoken()[0]).toContain("Du hast gesagt");
  });

  it("a language other than the current one ends the ask, turns detection off and runs the switch", async () => {
    const t = await asked();
    detect(t);
    await answerLid(t, 2);
    expect(t.lidSets()[1]).toMatchObject({ enabled: false });
    await answerPrepare(t, { ok: true, ready: true, reason: "ready" });
    expect(logNames(t)).toContain("language_switch.detection_off");
    expect(
      t.logs().find((l) => l.message === "language_switch.detection_off"),
    ).toMatchObject({ fields: { reason: "detected" } });
    final(t, "ich möchte deutsch sprechen");
    await ackSwap(t);
  });

  it("another language before the question is spoken starts the switch and drops the question", async () => {
    const t = await startTemplate({}, SETTINGS, {
      available: true,
      enabled: true,
    });
    capture = t.capture;
    detect(t, "de");
    await vi.waitFor(() => expect(t.prepares()).toHaveLength(1));
    await answerLid(t, 1);
    await answerPrepare(t, { ok: true, ready: true, reason: "ready" });
    final(t, "ich möchte deutsch sprechen");
    await ackSwap(t);
    await answerReplay(t);
    await vi.waitFor(() =>
      expect(logNames(t)).toContain("language_switch.committed"),
    );
    expect(t.lidSets().map((m) => m.enabled)).toEqual([true, false]);
    expect(t.everything()).not.toContain(QUESTION);
    expect(
      t.logs().filter((l) => l.message === "language_switch.detection_off"),
    ).toHaveLength(1);
    expect(
      t.logs().find((l) => l.message === "language_switch.detection_off"),
    ).toMatchObject({ fields: { reason: "detected" } });
  });

  it("the current language before the question is spoken keeps the ask", async () => {
    const t = await startTemplate({}, SETTINGS, {
      available: true,
      enabled: true,
    });
    capture = t.capture;
    detect(t, "en");
    await answerLid(t, 1);
    await vi.waitFor(() =>
      expect(t.everything().filter((x) => x === QUESTION)).toHaveLength(1),
    );
    expect(t.lidSets().map((m) => m.enabled)).toEqual([true]);
  });

  it("does not wait for the off call before preparing the switch", async () => {
    const t = await asked();
    detect(t);
    // The off call is never answered; prepare is sent anyway.
    await vi.waitFor(() => expect(t.prepares()).toHaveLength(1));
    expect(t.lidSets()).toHaveLength(2);
  });

  it("the same language as now stays, answers the final normally and turns detection off", async () => {
    const t = await asked();
    vi.useFakeTimers();
    final(t, "english please");
    detect(t, "en");
    await vi.advanceTimersByTimeAsync(0);
    expect(t.lidSets()[1]).toMatchObject({ enabled: false });
    expect(t.spoken()).toEqual([QUESTION, "you said: english please"]);
    expect(t.prepares()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.spoken()).toHaveLength(2);
  });

  it("a language event before the final ends the ask and the final is echoed normally", async () => {
    const t = await asked();
    vi.useFakeTimers();
    detect(t, "en");
    await vi.advanceTimersByTimeAsync(0);
    expect(t.lidSets()[1]).toMatchObject({ enabled: false });
    final(t, "english please");
    await vi.advanceTimersByTimeAsync(4000);
    expect(t.spoken()).toEqual([QUESTION, "you said: english please"]);
  });

  it("a language event after the final starts the switch with that final as the utterance", async () => {
    const t = await asked();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    final(t, "ich möchte deutsch");
    detect(t);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.prepares()).toHaveLength(1);
    expect(t.lidSets()[1]).toMatchObject({ enabled: false });
    expect(t.spoken()).toEqual([QUESTION, expect.stringContaining("German")]);
  });

  it("asks again after a final with no language, up to three times, then gives up and answers", async () => {
    const t = await asked();
    vi.useFakeTimers();
    final(t, "hmm");
    await vi.advanceTimersByTimeAsync(4000);
    expect(t.spoken()).toEqual([QUESTION, QUESTION]);
    final(t, "hmm");
    await vi.advanceTimersByTimeAsync(4000);
    expect(t.spoken()).toEqual([QUESTION, QUESTION, QUESTION]);
    expect(t.lidSets()).toHaveLength(1);
    final(t, "hmm again");
    await vi.advanceTimersByTimeAsync(4000);
    expect(t.spoken()).toEqual([
      QUESTION,
      QUESTION,
      QUESTION,
      "you said: hmm again",
    ]);
    expect(t.lidSets()[1]).toMatchObject({ enabled: false });
    expect(
      t.logs().find((l) => l.message === "language_switch.detection_off"),
    ).toMatchObject({ fields: { reason: "gave_up" } });
    const attempts = t
      .logs()
      .filter((l) => l.message === "language_switch.ask")
      .map((l) => (l.fields as { attempt: number }).attempt);
    expect(attempts).toEqual([1, 2, 3]);
  });

  it("the question interrupted by the caller keeps the ask open", async () => {
    const t = await asked();
    vi.useFakeTimers();
    speech(t.capture, { type: "barge_in" });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.lidSets()).toHaveLength(1);
    detect(t);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.lidSets()[1]).toMatchObject({ enabled: false });
  });

  it("a request to change the language asks, is not echoed, and detection stays off until then", async () => {
    const t = await startTemplate({}, SETTINGS, LID_OFF);
    capture = t.capture;
    await answerLid(t, 1);
    await vi.waitFor(() => expect(t.spoken()).toHaveLength(1));
    // Finish the first ask so the request starts a second one.
    detect(t, "en");
    await answerLid(t, 2);
    vi.useFakeTimers();
    final(t, "can you change the language");
    await vi.advanceTimersByTimeAsync(0);
    expect(t.lidSets()[2]).toMatchObject({ enabled: true });
    await answerLid(t, 3);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.spoken()).toEqual([QUESTION, QUESTION]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.spoken()).toHaveLength(2);
  });

  it("/language asks", async () => {
    const t = await startTemplate({}, SETTINGS, LID_OFF);
    capture = t.capture;
    await answerLid(t, 1);
    await vi.waitFor(() => expect(t.spoken()).toHaveLength(1));
    detect(t, "en");
    await answerLid(t, 2);
    t.capture.emit({
      type: "data_channel_message",
      sessionId: SESSION,
      payload: JSON.stringify({ type: "chat", text: "/language" }),
    });
    await vi.waitFor(() => expect(t.lidSets()).toHaveLength(3));
    await answerLid(t, 3);
    await vi.waitFor(() => expect(t.spoken()).toEqual([QUESTION, QUESTION]));
  });

  it("/language during a switch does nothing", async () => {
    const t = await asked();
    detect(t);
    await vi.waitFor(() => expect(t.prepares()).toHaveLength(1));
    t.capture.emit({
      type: "data_channel_message",
      sessionId: SESSION,
      payload: JSON.stringify({ type: "chat", text: "/language" }),
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(t.lidSets()).toHaveLength(2); // on, off: nothing new
    expect(t.spoken()).toEqual([QUESTION]);
  });

  it("a request phrase during a switch is the switch utterance", async () => {
    const t = await asked();
    detect(t);
    await vi.waitFor(() => expect(t.prepares()).toHaveLength(1));
    final(t, "Sprache wechseln bitte");
    await vi.waitFor(() => expect(t.spoken()).toHaveLength(2));
    expect(t.spoken()[1]).toContain("German");
    expect(t.lidSets()).toHaveLength(2);
    expect(t.spoken().filter((x) => x === QUESTION)).toHaveLength(1);
  });

  it("asks a second time after a completed switch", async () => {
    const t = await asked();
    detect(t);
    await answerLid(t, 2);
    await answerPrepare(t, { ok: true, ready: true, reason: "ready" });
    final(t, "deutsch bitte");
    await ackSwap(t);
    await answerReplay(t);
    await vi.waitFor(() =>
      expect(logNames(t)).toContain("language_switch.committed"),
    );
    t.capture.emit({
      type: "data_channel_message",
      sessionId: SESSION,
      payload: JSON.stringify({ type: "chat", text: "/language" }),
    });
    await vi.waitFor(() => expect(t.lidSets()).toHaveLength(3));
    expect(t.lidSets()[2]).toMatchObject({ enabled: true });
  });

  it("session end while asking leaves no timer, speech or call", async () => {
    const t = await asked();
    vi.useFakeTimers();
    final(t, "hmm");
    t.capture.emit({ type: "session_end", sessionId: SESSION });
    await vi.advanceTimersByTimeAsync(20000);
    expect(t.spoken()).toEqual([QUESTION]);
    expect(t.lidSets()).toHaveLength(1);
  });

  it("session end while detection is switching on speaks nothing", async () => {
    const t = await startTemplate({}, SETTINGS, LID_OFF);
    capture = t.capture;
    await vi.waitFor(() => expect(t.lidSets()).toHaveLength(1));
    t.capture.emit({ type: "session_end", sessionId: SESSION });
    await answerLid(t, 1);
    await new Promise((r) => setTimeout(r, 20));
    expect(t.spoken()).toEqual([]);
  });

  it("a failed off call is logged once as a warning and not retried", async () => {
    const t = await asked();
    detect(t, "en");
    await answerLid(t, 2, false);
    await vi.waitFor(() =>
      expect(logNames(t)).toContain("language_switch.detection_off_failed"),
    );
    expect(
      logNames(t).filter((n) => n === "language_switch.detection_off_failed"),
    ).toHaveLength(1);
    expect(t.lidSets()).toHaveLength(2);
  });
});
