import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createNodeEffects } from "../../src/flow/effects-node.js";
import {
  SESSION_START_INIT_DELAY_ENABLED_ENV,
  defineAgent,
  resetAgentIpcStateForTests,
} from "../../src/runtime.js";
import { installProcessMessageCapture } from "../helpers/process-mock.js";

type Msg = Record<string, unknown>;
const SESSION = "peer-cv";

describe("createNodeEffects per-caller voice", () => {
  let capture: ReturnType<typeof installProcessMessageCapture>;

  beforeEach(() => {
    resetAgentIpcStateForTests();
    process.env[SESSION_START_INIT_DELAY_ENABLED_ENV] = "false";
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    capture = installProcessMessageCapture();
  });

  afterEach(async () => {
    capture.emit({ type: "session_end", sessionId: SESSION });
    await new Promise((r) => setTimeout(r, 20));
    capture.restore();
    resetAgentIpcStateForTests();
    delete process.env[SESSION_START_INIT_DELAY_ENABLED_ENV];
    delete process.env.__CHILD_BUNDLE_PATH__;
  });

  const all = (): Msg[] => capture.send.mock.calls.map((c) => c[0] as Msg);

  async function start() {
    defineAgent({});
    capture.emit({
      type: "session_start",
      sessionId: SESSION,
      env: { SESSION_ID: SESSION },
      speakControlAvailable: true,
      clientVoiceAvailable: true,
      client: {
        clientId: "c1",
        kind: "phone",
        voice: {
          stt: { provider: "voicethere", language: "en" },
          tts: { provider: "voicethere", language: "en" },
        },
      },
    });
    await vi.waitFor(() =>
      expect(all().filter((m) => m.type === "session_start_ack")).toHaveLength(
        1,
      ),
    );
    capture.send.mockClear();
    return createNodeEffects({
      sessionId: SESSION,
      env: {},
      voiceLanguageSwitchAvailable: true,
      providerFor: () => {
        throw new Error("unused");
      },
      log: () => {},
    });
  }

  it("passes clientId and audience to the runner and shows no caption for a targeted speak", async () => {
    const fx = await start();
    fx.speak("secret", {
      interruptible: true,
      turnId: "t1",
      clientId: "c1",
      audience: "target",
    });
    const speak = all().find((m) => m.type === "speak");
    expect(speak).toMatchObject({ clientId: "c1", audience: "target" });
    expect(all().filter((m) => m.type === "send_to_client")).toHaveLength(0);
  });

  it("a speak for everyone keeps its caption and carries the clientId", async () => {
    const fx = await start();
    fx.speak("hello", { interruptible: true, turnId: "t2", clientId: "c1" });
    expect(all().find((m) => m.type === "speak")).toMatchObject({
      clientId: "c1",
    });
    expect(all().filter((m) => m.type === "send_to_client")).toHaveLength(1);
  });

  it("clientLanguage reads the client's TTS language", async () => {
    const fx = await start();
    expect(fx.clientLanguage?.("c1")).toBe("en");
    expect(fx.clientLanguage?.("nobody")).toBeUndefined();
  });

  it("setLanguage forwards the client option", async () => {
    const fx = await start();
    void fx.setLanguage?.("de", new AbortController().signal, { client: "c1" });
    expect(
      all().find((m) => m.type === "voice_language_control"),
    ).toMatchObject({ clientId: "c1", language: "de" });
  });

  it("end with one client sends disconnect_client with the reason", async () => {
    const fx = await start();
    fx.end("done");
    const ds = all().filter((m) => m.type === "disconnect_client");
    expect(ds).toHaveLength(1);
    expect(ds[0]).toMatchObject({ reason: "done" });
    expect(ds[0]).not.toHaveProperty("clientId");
  });

  it("end with two connected clients sends one session-scoped disconnect", async () => {
    const fx = await start();
    capture.emit({
      type: "client_join",
      sessionId: SESSION,
      client: { clientId: "c2", kind: "phone" },
    });
    await new Promise((r) => setTimeout(r, 10));
    fx.end("done");
    const ds = all().filter((m) => m.type === "disconnect_client");
    expect(ds).toHaveLength(1);
    expect(ds[0]).toMatchObject({ scope: "session", reason: "done" });
    expect(ds[0]).not.toHaveProperty("clientId");
  });
});
