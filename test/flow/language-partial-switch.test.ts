import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { compileFlow, FlowSession } from "../../src/flow/core/index.js";
import { createNodeEffects } from "../../src/flow/effects-node.js";
import {
  SESSION_START_INIT_DELAY_ENABLED_ENV,
  defineAgent,
  getClientVoice,
  resetAgentIpcStateForTests,
  setVoiceLanguage,
} from "../../src/runtime.js";
import { installProcessMessageCapture } from "../helpers/process-mock.js";
import { flush, makeHarness } from "./harness.js";

/**
 * Messages have the shape the runner sends. An auto-switch commit carries
 * `from` and `to`. An announcement (client control, deferred replay, speaker
 * handover) carries only the current state, with one language on both sides.
 */
const SID = "s1";
let capture: ReturnType<typeof installProcessMessageCapture>;
let handled: string[];
/** Blocks the queued handlers, so an event is handled after a later ack. */
let gate: Promise<void> | undefined;

beforeEach(() => {
  resetAgentIpcStateForTests();
  process.env[SESSION_START_INIT_DELAY_ENABLED_ENV] = "false";
  process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
  capture = installProcessMessageCapture();
  handled = [];
  gate = undefined;
  defineAgent({
    onDataChannelMessage: async () => {
      await gate;
    },
    onVoiceLanguageChanged: (ctx) => {
      handled.push(ctx.language);
    },
  });
});
afterEach(() => {
  capture.restore();
  resetAgentIpcStateForTests();
  delete process.env[SESSION_START_INIT_DELAY_ENABLED_ENV];
  delete process.env.__CHILD_BUNDLE_PATH__;
});

/** An in-house side has a `model` and no `voice`; a cloud voice has `voice`. */
const sides = (model: string, language: string) => ({
  stt: { provider: "voicethere", language },
  tts: model.startsWith("cloud-")
    ? { provider: "elevenlabs", voice: model, language }
    : { provider: "voicethere", model, language },
});
const client = (id: string, model = "v-en") => ({
  clientId: id,
  kind: "browser",
  voice: sides(model, "en"),
});
const start = async (model?: string) => {
  capture.emit({
    type: "session_start",
    sessionId: SID,
    env: { SESSION_ID: SID },
    client: client("c1", model),
    clientVoiceAvailable: true,
  } as never);
  await vi.waitFor(() => expect(getClientVoice(SID, "c1")).toBeDefined());
};
const join = (id: string) =>
  capture.emit({
    type: "client_join",
    sessionId: SID,
    client: client(id),
  } as never);
const leave = (id: string) =>
  capture.emit({ type: "client_leave", sessionId: SID, clientId: id } as never);

const changed = (
  clientId: string,
  voice: string,
  language: string,
  from?: string,
) =>
  capture.emit({
    type: "speech_event",
    sessionId: SID,
    clientId,
    event: {
      type: "voice_language_changed",
      language,
      ...(from ? { from, to: language } : {}),
      ...sides(voice, language),
    },
  } as never);
const handledCount = (n: number) =>
  vi.waitFor(() => expect(handled).toHaveLength(n));

const controls = () =>
  capture.send.mock.calls
    .map((c) => c[0] as Record<string, unknown>)
    .filter((m) => m.type === "voice_language_control");

/** Sends a switch; the returned function delivers its ack. */
async function request(opts: Parameters<typeof setVoiceLanguage>[1]) {
  const before = controls().length;
  const p = setVoiceLanguage(SID, opts);
  if (controls().length !== before + 1) throw new Error((await p).message);
  const sent = controls().at(-1)!;
  return {
    sent,
    ack: async (over: Record<string, unknown>) => {
      capture.emit({
        type: "voice_language_control_ack",
        requestId: sent.requestId,
        sessionId: SID,
        ok: true,
        reason: "applied",
        ...(opts.clientId ? { clientId: opts.clientId } : {}),
        ...over,
      } as never);
      await p;
    },
  };
}

/** Languages a flow node with `language: to` asks the runner for. */
async function flowSwitches(to: string): Promise<string[]> {
  const h = makeHarness();
  const real = createNodeEffects({
    sessionId: SID,
    env: {},
    providerFor: () => {
      throw new Error("unused");
    },
    log: () => {},
    voiceLanguageSwitchAvailable: true,
  });
  const switches: string[] = [];
  const flow = {
    version: 1,
    language: "en",
    start: "c",
    models: {
      default: { provider: "openrouter", model: "m", apiKeySecret: "AGENT_K" },
    },
    subflows: {
      say: {
        start: "hi",
        nodes: [
          { id: "hi", type: "speak", text: "Hello", next: "back" },
          { id: "back", type: "exit" },
        ],
      },
    },
    nodes: [
      { id: "c", type: "subflow", flow: "say", language: to, next: "fin" },
      { id: "fin", type: "end", reason: "done" },
    ],
  };
  const s = new FlowSession(
    compileFlow(flow as never),
    {
      ...h.effects,
      voiceLanguageSwitchAvailable: true,
      getLanguage: real.getLanguage,
      getAppliedLanguage: real.getAppliedLanguage,
      projectVoiceLanguage: real.projectVoiceLanguage,
      setLanguage: async (language: string) => {
        switches.push(language);
        return { ok: true, switched: true };
      },
    } as never,
    { sessionId: SID, channel: "voice" },
  );
  await s.start();
  await flush();
  return switches;
}

describe("a partial switch never counts as already switched", () => {
  const sttVendor = { provider: "deepgram", model: "nova-3", language: "es" };
  const ttsVendor = { provider: "elevenlabs", voice: "v1" };

  it.each([
    ["sttVendor", { sttVendor }],
    ["stt", { stt: "es" }],
    ["ttsVendor", { ttsVendor }],
    ["voice", { voice: "es" }],
  ])(
    "case 1: language plus %s without scope, deferred ack without scope",
    async (_name, side) => {
      await start();
      const r = await request({ language: "es", ...side });
      await r.ack({ reason: "deferred", language: "es" });
      expect(await flowSwitches("es")).toContain("es");
      expect(r.sent).not.toHaveProperty("scope");
    },
  );

  it("case 2: voice-only switch, its change event is handled after the ack", async () => {
    await start();
    let open = () => {};
    gate = new Promise<void>((res) => (open = res));
    capture.emit({
      type: "data_channel_message",
      sessionId: SID,
      payload: "busy",
    } as never);
    const r = await request({ language: "es", scope: "tts", clientId: "c1" });
    changed("c1", "v-es", "es");
    await r.ack({ scope: "tts", language: "es" });
    expect(handled).toEqual([]);
    open();
    await handledCount(1);
    expect(await flowSwitches("es")).toContain("es");
  });

  it.each(["v-en", "cloud-en"])(
    "case 3: recognition-only auto-switch with voice %s, alone and then repeated",
    async (voice) => {
      await start(voice);
      changed("c1", voice, "es", "en");
      await handledCount(1);
      expect(await flowSwitches("es")).toContain("es");
      changed("c1", voice, "es");
      await handledCount(2);
      expect(await flowSwitches("es")).toContain("es");
    },
  );

  it("case 3: recognition-only auto-switch of a client that becomes the speaker", async () => {
    await start();
    join("c2");
    changed("c2", "v-en", "es", "en");
    leave("c1");
    changed("c2", "v-en", "es");
    await handledCount(2);
    expect(await flowSwitches("es")).toContain("es");
  });
});

describe("a full switch to the language in use is still skipped", () => {
  it("auto-switch of both sides, then a repeated event", async () => {
    await start();
    changed("c1", "v-es", "es", "en");
    changed("c1", "v-es", "es");
    await handledCount(2);
    expect(await flowSwitches("es")).not.toContain("es");
  });

  it("full switch of one client, announced before the ack", async () => {
    await start();
    const r = await request({ language: "es", clientId: "c1" });
    changed("c1", "v-es", "es");
    await r.ack({ scope: "both", language: "es" });
    await handledCount(1);
    expect(await flowSwitches("es")).not.toContain("es");
  });

  it("deferred ack without scope for a language-only request", async () => {
    await start();
    const r = await request({ language: "es" });
    await r.ack({ reason: "deferred", language: "es" });
    expect(await flowSwitches("es")).not.toContain("es");
  });

  it("fully switched client that becomes the speaker", async () => {
    await start();
    join("c2");
    changed("c2", "v-es", "es", "en");
    leave("c1");
    changed("c2", "v-es", "es");
    await handledCount(2);
    expect(await flowSwitches("es")).not.toContain("es");
  });

  it("partial switch, then a full one and a repeated event", async () => {
    await start();
    changed("c1", "v-en", "es", "en");
    await handledCount(1);
    const r = await request({ language: "es", clientId: "c1" });
    changed("c1", "v-es", "es");
    await r.ack({ scope: "both", language: "es" });
    changed("c1", "v-es", "es");
    await handledCount(3);
    expect(await flowSwitches("es")).not.toContain("es");
  });

  it("partial switch, then an auto-switch of both sides", async () => {
    await start();
    const r = await request({ language: "es", scope: "stt" });
    await r.ack({ scope: "stt", language: "es" });
    changed("c1", "v-de", "de", "es");
    changed("c1", "v-de", "de");
    await handledCount(2);
    expect(await flowSwitches("de")).not.toContain("de");
  });
});
