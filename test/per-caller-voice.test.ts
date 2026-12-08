import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  SESSION_START_INIT_DELAY_ENABLED_ENV,
  announce,
  defineAgent,
  disconnectClient,
  endSession,
  getClientVoice,
  getVoiceLanguage,
  resetAgentIpcStateForTests,
  setVoiceLanguage,
  speak,
  speakAndChat,
} from "../src/runtime.js";
import { installProcessMessageCapture } from "./helpers/process-mock.js";

type Capture = ReturnType<typeof installProcessMessageCapture>;

const SESSION = "peer-1";

const voice = (lang: string) => ({
  stt: { provider: "voicethere", model: lang, language: lang },
  tts: { provider: "voicethere", voice: `${lang}-voice`, language: lang },
});

function sent(capture: Capture): Array<Record<string, unknown>> {
  return capture.send.mock.calls.map((c) => c[0] as Record<string, unknown>);
}
function sentOfType(capture: Capture, type: string) {
  return sent(capture).filter((m) => m.type === type);
}

async function start(
  capture: Capture,
  options: {
    clientVoiceAvailable?: boolean;
    handlers?: Parameters<typeof defineAgent>[0];
  } = {},
): Promise<void> {
  defineAgent(options.handlers ?? {});
  capture.emit({
    type: "session_start",
    sessionId: SESSION,
    env: { SESSION_ID: SESSION },
    speakControlAvailable: true,
    voiceLanguageSwitchAvailable: true,
    ...(options.clientVoiceAvailable ? { clientVoiceAvailable: true } : {}),
    client: { clientId: "c1", kind: "phone", voice: voice("en") },
  });
  await vi.waitFor(() =>
    expect(sentOfType(capture, "session_start_ack")).toHaveLength(1),
  );
  capture.send.mockClear();
}

describe("per-caller voice", () => {
  let capture: Capture;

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

  describe("old runner (no clientVoiceAvailable)", () => {
    it("audience all with a clientId sends a plain speak and warns once", async () => {
      await start(capture);
      speak(SESSION, "one", { clientId: "c1", audience: "all" });
      speak(SESSION, "two", { clientId: "c1" });
      const speaks = sentOfType(capture, "speak");
      expect(speaks).toHaveLength(2);
      for (const m of speaks) {
        expect(m).not.toHaveProperty("clientId");
        expect(m).not.toHaveProperty("audience");
      }
      const warns = sentOfType(capture, "log").filter((m) =>
        String(m.message).includes("per-client voice not available"),
      );
      expect(warns).toHaveLength(1);
    });

    it("audience target never sends and resolves unsupported", async () => {
      await start(capture);
      const h = speak(SESSION, "private", {
        clientId: "c1",
        audience: "target",
      });
      expect(await h.done).toMatchObject({
        status: "unsupported",
        errorCode: "client_voice_unavailable",
      });
      expect(sentOfType(capture, "speak")).toHaveLength(0);
    });

    it("announce and speakAndChat with target send nothing, not even the chat text", async () => {
      await start(capture);
      const a = announce(SESSION, "private", {
        clientId: "c1",
        audience: "target",
      });
      expect((await a.done).errorCode).toBe("client_voice_unavailable");
      const h = speakAndChat(SESSION, "private", {
        clientId: "c1",
        audience: "target",
      });
      expect((await h!.done).errorCode).toBe("client_voice_unavailable");
      expect(sentOfType(capture, "speak")).toHaveLength(0);
      expect(sentOfType(capture, "send_to_client")).toHaveLength(0);
    });

    it("setVoiceLanguage with a clientId returns unsupported without sending", async () => {
      await start(capture);
      const r = await setVoiceLanguage(SESSION, {
        clientId: "c1",
        language: "de",
      });
      expect(r).toMatchObject({ ok: false, reason: "unsupported" });
      expect(sentOfType(capture, "voice_language_control")).toHaveLength(0);
    });

    it("setVoiceLanguage without a clientId is unchanged", async () => {
      await start(capture);
      void setVoiceLanguage(SESSION, { language: "de", timeoutMs: 50 });
      const msgs = sentOfType(capture, "voice_language_control");
      expect(msgs).toHaveLength(1);
      expect(msgs[0]).not.toHaveProperty("clientId");
    });
  });

  describe("new runner", () => {
    it("speak carries clientId and audience; without them neither is sent", async () => {
      await start(capture, { clientVoiceAvailable: true });
      speak(SESSION, "a");
      speak(SESSION, "b", { clientId: "c2" });
      speak(SESSION, "c", { clientId: "c2", audience: "target" });
      announce(SESSION, "d", { clientId: "c2", audience: "all" });
      const speaks = sentOfType(capture, "speak");
      expect(speaks[0]).not.toHaveProperty("clientId");
      expect(speaks[0]).not.toHaveProperty("audience");
      expect(speaks[1]).toMatchObject({ clientId: "c2" });
      expect(speaks[1]).not.toHaveProperty("audience");
      expect(speaks[2]).toMatchObject({ clientId: "c2", audience: "target" });
      expect(speaks[3]).toMatchObject({
        clientId: "c2",
        audience: "all",
        interruptible: false,
      });
    });

    it("a bad audience or empty clientId fails locally with invalid_options", async () => {
      await start(capture, { clientVoiceAvailable: true });
      const bad = speak(SESSION, "x", { audience: "some" as never });
      expect(await bad.done).toMatchObject({
        status: "failed",
        errorCode: "invalid_options",
      });
      const empty = speak(SESSION, "x", { clientId: " " });
      expect((await empty.done).errorCode).toBe("invalid_options");
      expect(sentOfType(capture, "speak")).toHaveLength(0);
    });

    it("setVoiceLanguage clientId goes on the wire and its ack records that client's language", async () => {
      await start(capture, { clientVoiceAvailable: true });
      const p = setVoiceLanguage(SESSION, { clientId: "c1", language: "de" });
      const msg = sentOfType(capture, "voice_language_control")[0]!;
      expect(msg).toMatchObject({ clientId: "c1", language: "de" });
      capture.emit({
        type: "voice_language_control_ack",
        requestId: msg.requestId,
        sessionId: SESSION,
        ok: true,
        language: "de",
        clientId: "c1",
      });
      expect((await p).ok).toBe(true);
      expect(getVoiceLanguage(SESSION, "c1")).toBe("de");
      expect(getVoiceLanguage(SESSION, "c2")).toBe("de");
    });

    it("tracks each client's voice from session_start, client_join and voice_language_changed", async () => {
      const changed: unknown[] = [];
      await start(capture, {
        clientVoiceAvailable: true,
        handlers: {
          onVoiceLanguageChanged: (ctx) => {
            changed.push(ctx);
          },
        },
      });
      expect(getClientVoice(SESSION, "c1")).toEqual(voice("en"));
      capture.emit({
        type: "client_join",
        sessionId: SESSION,
        client: { clientId: "c2", kind: "phone", voice: voice("fr") },
      });
      await vi.waitFor(() =>
        expect(getClientVoice(SESSION, "c2")).toBeTruthy(),
      );
      expect(getVoiceLanguage(SESSION, "c2")).toBe("fr");
      capture.emit({
        type: "speech_event",
        sessionId: SESSION,
        clientId: "c2",
        event: {
          type: "voice_language_changed",
          language: "es",
          stt: { provider: "deepgram", language: "es" },
          tts: { provider: "elevenlabs", voice: "v", language: "es" },
        },
      });
      await vi.waitFor(() => expect(changed).toHaveLength(1));
      expect(changed[0]).toMatchObject({
        clientId: "c2",
        language: "es",
        tts: { provider: "elevenlabs" },
      });
      expect(getClientVoice(SESSION, "c2")?.tts.provider).toBe("elevenlabs");
      expect(getClientVoice(SESSION, "c1")).toEqual(voice("en"));
      expect(getVoiceLanguage(SESSION, "c2")).toBe("es");
    });
  });

  describe("disconnectClient", () => {
    it("without a clientId works while the session has had one client", async () => {
      await start(capture);
      disconnectClient(SESSION, { reason: "bye" });
      expect(sentOfType(capture, "disconnect_client")).toHaveLength(1);
    });

    it("without a clientId throws while two clients are connected and works again after one leaves", async () => {
      await start(capture);
      capture.emit({
        type: "client_join",
        sessionId: SESSION,
        client: { clientId: "c2", kind: "phone" },
      });
      await vi.waitFor(() => {
        expect(() => disconnectClient(SESSION)).toThrow(/invalid_client/);
      });
      capture.emit({
        type: "client_leave",
        sessionId: SESSION,
        clientId: "c2",
      });
      await vi.waitFor(() => {
        capture.send.mockClear();
        disconnectClient(SESSION, { reason: "bye" });
        expect(sentOfType(capture, "disconnect_client")).toHaveLength(1);
      });
      const m = sentOfType(capture, "disconnect_client")[0]!;
      expect(m).not.toHaveProperty("clientId");
      expect(m).toMatchObject({ reason: "bye" });
      capture.send.mockClear();
      disconnectClient(SESSION, { clientId: "c1" });
      expect(sentOfType(capture, "disconnect_client")[0]).toMatchObject({
        clientId: "c1",
      });
    });
  });

  describe("endSession", () => {
    it("with two clients sends one session-scoped disconnect_client", async () => {
      await start(capture);
      capture.emit({
        type: "client_join",
        sessionId: SESSION,
        client: { clientId: "c2", kind: "phone" },
      });
      await new Promise((r) => setTimeout(r, 10));
      endSession(SESSION, { reason: "done" });
      const ds = sentOfType(capture, "disconnect_client");
      expect(ds).toHaveLength(1);
      expect(ds[0]).toMatchObject({ scope: "session", reason: "done" });
      expect(ds[0]).not.toHaveProperty("clientId");
    });

    it("with one client sends the plain disconnect_client", async () => {
      await start(capture);
      endSession(SESSION, { reason: "done" });
      const viaEnd = sentOfType(capture, "disconnect_client");
      expect(viaEnd[0]).not.toHaveProperty("scope");
      expect(viaEnd).toEqual([
        { type: "disconnect_client", sessionId: SESSION, reason: "done" },
      ]);
      capture.send.mockClear();
      disconnectClient(SESSION, { reason: "done" });
      expect(sentOfType(capture, "disconnect_client")).toEqual(viaEnd);
    });
  });

  describe("session language", () => {
    const changeTo = (clientId: string, language: string) =>
      capture.emit({
        type: "speech_event",
        sessionId: SESSION,
        clientId,
        event: { type: "voice_language_changed", language },
      });

    it("with two clients a per-client change leaves the session value alone", async () => {
      await start(capture, { clientVoiceAvailable: true });
      capture.emit({
        type: "client_join",
        sessionId: SESSION,
        client: { clientId: "c2", kind: "phone" },
      });
      await new Promise((r) => setTimeout(r, 10));
      capture.emit({
        type: "speech_event",
        sessionId: SESSION,
        event: { type: "voice_language_changed", language: "en" },
      });
      await vi.waitFor(() => expect(getVoiceLanguage(SESSION)).toBe("en"));
      changeTo("c2", "ru");
      await vi.waitFor(() =>
        expect(getVoiceLanguage(SESSION, "c2")).toBe("ru"),
      );
      expect(getVoiceLanguage(SESSION)).toBe("en");
    });

    it("with two clients a user_language from one leaves the session value alone", async () => {
      await start(capture, { clientVoiceAvailable: true });
      capture.emit({
        type: "client_join",
        sessionId: SESSION,
        client: { clientId: "c2", kind: "phone" },
      });
      await new Promise((r) => setTimeout(r, 10));
      capture.emit({
        type: "speech_event",
        sessionId: SESSION,
        event: { type: "user_language", language: "en" },
      });
      await vi.waitFor(() => expect(getVoiceLanguage(SESSION)).toBe("en"));
      capture.emit({
        type: "speech_event",
        sessionId: SESSION,
        clientId: "c2",
        event: { type: "user_language", language: "ru" },
      });
      await vi.waitFor(() =>
        expect(getVoiceLanguage(SESSION, "c2")).toBe("ru"),
      );
      expect(getVoiceLanguage(SESSION)).toBe("en");
    });

    it("with a single client the session value still updates", async () => {
      await start(capture, { clientVoiceAvailable: true });
      changeTo("c1", "ru");
      await vi.waitFor(() => expect(getVoiceLanguage(SESSION)).toBe("ru"));
      expect(getVoiceLanguage(SESSION, "c1")).toBe("ru");
    });
  });
});
