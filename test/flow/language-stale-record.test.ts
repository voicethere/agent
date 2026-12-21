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
 * Follow-up 2026-12-20-applied-voice-language-stale-record, cases 1-7. Shapes
 * are what runner development (5309ec3) sends:
 * - auto-switch commit (`logSwitchCommitted`): `language, from, to, clientId?,
 *   stt, tts`, with the speech_event's top-level `clientId` = the unit's peer;
 * - apply announce (`announceVoice`): `language, stt, tts`, no `from`;
 * - both sides carry the unit's language; an in-house side is
 *   `{ provider, model, language }`, a cloud TTS side has `voice`;
 * - a session-wide control on a one-client session is applied without an
 *   announce, and its ack has no `clientId`.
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
/** `RUNNER_MULTI_CLIENT` on: the client carries its voice. */
const start = async (model = "v-en") => {
  capture.emit({
    type: "session_start",
    sessionId: SID,
    env: { SESSION_ID: SID },
    client: { clientId: "c1", kind: "browser", voice: sides(model, "en") },
    clientVoiceAvailable: true,
  } as never);
  await vi.waitFor(() => expect(getClientVoice(SID, "c1")).toBeDefined());
};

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
      ...(from ? { from, to: language, clientId } : {}),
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
    result: p,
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

/** Holds the queued handlers until the returned function is called. */
function busy(): () => void {
  let open = () => {};
  gate = new Promise<void>((res) => (open = res));
  capture.emit({
    type: "data_channel_message",
    sessionId: SID,
    payload: "busy",
  } as never);
  return open;
}

/** Languages a flow node with `language: to` asks the runner for on entry. */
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
          { id: "hi", type: "speak", text: "Hello", next: "done" },
          // Ends inside the subflow: no restore switch, only the entry one.
          { id: "done", type: "end", reason: "done" },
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

describe("stale client record: the switch to the language the voice does not run is sent", () => {
  it("case 1: session-wide switch (no event), then a recognition-only auto-switch", async () => {
    await start();
    const r = await request({ language: "de" });
    await r.ack({ scope: "both", language: "de" });
    changed("c1", "v-de", "es", "de");
    await handledCount(1);
    expect(await flowSwitches("es")).toEqual(["es"]);
  });

  it("case 2: an older client switch's event is handled after a newer session-wide ack", async () => {
    await start();
    const open = busy();
    const r1 = await request({ language: "es", clientId: "c1" });
    changed("c1", "v-es", "es");
    await r1.ack({ scope: "both", language: "es" });
    const r2 = await request({ language: "de" });
    await r2.ack({ scope: "both", language: "de" });
    open();
    await handledCount(1);
    expect(await flowSwitches("es")).toEqual(["es"]);
  });

  it("case 3: voice-only request times out in the agent, then its event arrives", async () => {
    await start();
    const r = await request({
      language: "es",
      scope: "tts",
      clientId: "c1",
      timeoutMs: 20,
    });
    expect((await r.result).reason).toBe("timeout");
    changed("c1", "v-es", "es");
    await r.ack({ scope: "tts", language: "es" });
    await handledCount(1);
    expect(await flowSwitches("es")).toEqual(["es"]);
  });

  it("case 4: voice-only request refused with no_session, replayed and announced at connect", async () => {
    await start();
    const r = await request({ language: "es", scope: "tts" });
    await r.ack({ ok: false, reason: "no_session" });
    changed("c1", "v-es", "es");
    await handledCount(1);
    expect(await flowSwitches("es")).toEqual(["es"]);
  });

  it("case 5: no voice in the client record (RUNNER_MULTI_CLIENT off), recognition-only auto-switch", async () => {
    capture.emit({
      type: "session_start",
      sessionId: SID,
      env: { SESSION_ID: SID },
      client: { clientId: "c1", kind: "browser" },
    } as never);
    changed("c1", "v-en", "es", "en");
    await handledCount(1);
    expect(await flowSwitches("es")).toEqual(["es"]);
  });
});

describe("both sides already run the language: no switch is sent", () => {
  it("case 6: recognition-only en to es, then recognition-only back to en", async () => {
    await start();
    changed("c1", "v-en", "es", "en");
    changed("c1", "v-en", "en", "es");
    await handledCount(2);
    expect(await flowSwitches("en")).toEqual([]);
  });

  it("case 7: client stt to es, then tts to es, both events handled after the acks", async () => {
    await start();
    const open = busy();
    const r1 = await request({ language: "es", scope: "stt", clientId: "c1" });
    changed("c1", "v-en", "es");
    await r1.ack({ scope: "stt", language: "es" });
    const r2 = await request({ language: "es", scope: "tts", clientId: "c1" });
    changed("c1", "v-es", "es");
    await r2.ack({ scope: "tts", language: "es" });
    open();
    await handledCount(2);
    expect(await flowSwitches("es")).toEqual([]);
  });
});
