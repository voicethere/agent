import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { compileFlow, FlowSession } from "../../src/flow/core/index.js";
import { createNodeEffects } from "../../src/flow/effects-node.js";
import {
  SESSION_START_INIT_DELAY_ENABLED_ENV,
  defineAgent,
  getAppliedVoiceLanguage,
  getClientVoice,
  getVoiceLanguage,
  resetAgentIpcStateForTests,
  setVoiceLanguage,
} from "../../src/runtime.js";
import { installProcessMessageCapture } from "../helpers/process-mock.js";
import { flush, makeHarness } from "./harness.js";

/**
 * Follow-up 2026-12-20-applied-voice-language-stale-record, cases 1-7, each run
 * with both runner shapes. The old runner (development 5309ec3) sends:
 * - auto-switch commit (`logSwitchCommitted`): `language, from, to, clientId?,
 *   stt, tts`, with the speech_event's top-level `clientId` = the unit's peer;
 * - apply announce (`announceVoice`): `language, stt, tts`, no `from`;
 * - both sides carry the unit's language; an in-house side is
 *   `{ provider, model, language }`, a cloud TTS side has `voice`;
 * - a session-wide control on a one-client session is applied without an
 *   announce, and its ack has no `clientId`.
 * The new runner (29d0882) adds `scope` to the commit (`switchVoice ? "both" :
 * "stt"`) and to the apply and attach-replay announces (the sides applied); a
 * speaker handover report still has none.
 */
const SID = "s1";
type Shape = "new" | "old";
const SHAPES: Shape[] = ["new", "old"];
let shape: Shape;
let capture: ReturnType<typeof installProcessMessageCapture>;
let handled: string[];
/** Data messages handled: `join` sends one behind each `client_join`. */
let joinsHandled: number;
/** Blocks the queued handlers, so an event is handled after a later ack. */
let gate: Promise<void> | undefined;

beforeEach(() => {
  resetAgentIpcStateForTests();
  process.env[SESSION_START_INIT_DELAY_ENABLED_ENV] = "false";
  process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
  capture = installProcessMessageCapture();
  handled = [];
  joinsHandled = 0;
  gate = undefined;
  defineAgent({
    onDataChannelMessage: async ({ raw }) => {
      await gate;
      if (raw === "after join") joinsHandled += 1;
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

/** `scope` is sent only by the new runner. */
const changed = (
  clientId: string,
  voice: string,
  language: string,
  { from, scope }: { from?: string; scope: "stt" | "tts" | "both" },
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
      ...(shape === "new" ? { scope } : {}),
    },
  } as never);
/** The runner sends the client's voice with the language its unit had at the join. */
const join = async (clientId: string, language?: string) => {
  capture.emit({
    type: "client_join",
    sessionId: SID,
    client: {
      clientId,
      kind: "browser",
      ...(language ? { voice: sides(`v-${language}`, language) } : {}),
    },
  } as never);
  // The next queued message is handled only after the join.
  const n = joinsHandled;
  capture.emit({
    type: "data_channel_message",
    sessionId: SID,
    payload: "after join",
  } as never);
  if (!gate) await vi.waitFor(() => expect(joinsHandled).toBe(n + 1));
};
const detected = (language: string) =>
  capture.emit({
    type: "speech_event",
    sessionId: SID,
    clientId: "c1",
    event: { type: "user_language", language },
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

/**
 * Languages the flow sends per shape. The old runner keeps today's comparison
 * with the client record, so cases 1, 3, 4 and 5 still skip there (`[]`).
 * Case 2 is fixed for both: it does not depend on `scope`.
 */
const SWITCHES: Record<number, Record<Shape, string[]>> = {
  1: { new: ["es"], old: [] },
  2: { new: ["es"], old: ["es"] },
  3: { new: ["es"], old: [] },
  4: { new: ["es"], old: [] },
  5: { new: ["es"], old: [] },
};

describe.each(SHAPES)("%s runner", (s) => {
  beforeEach(() => {
    shape = s;
  });

  describe("stale client record: the switch to the language the voice does not run is sent", () => {
    it("case 1: session-wide switch (no event), then a recognition-only auto-switch", async () => {
      await start();
      const r = await request({ language: "de" });
      await r.ack({ scope: "both", language: "de" });
      changed("c1", "v-de", "es", { from: "de", scope: "stt" });
      await handledCount(1);
      expect(await flowSwitches("es")).toEqual(SWITCHES[1]![s]);
    });

    it("case 2: an older client switch's event is handled after a newer session-wide ack", async () => {
      await start();
      const open = busy();
      const r1 = await request({ language: "es", clientId: "c1" });
      changed("c1", "v-es", "es", { scope: "both" });
      await r1.ack({ scope: "both", language: "es" });
      const r2 = await request({ language: "de" });
      await r2.ack({ scope: "both", language: "de" });
      open();
      await handledCount(1);
      expect(await flowSwitches("es")).toEqual(SWITCHES[2]![s]);
    });

    it("case 2b: session-wide switch on two clients, one client auto-switches before the ack", async () => {
      await start();
      capture.emit({
        type: "client_join",
        sessionId: SID,
        client: { clientId: "c2", kind: "browser", voice: sides("v-en", "en") },
      } as never);
      await vi.waitFor(() => expect(getClientVoice(SID, "c2")).toBeDefined());
      const r = await request({ language: "es" });
      changed("c1", "v-es", "es", { scope: "both" });
      changed("c1", "v-fr", "fr", { from: "es", scope: "both" });
      changed("c2", "v-es", "es", { scope: "both" });
      await r.ack({ scope: "both", language: "es" });
      await handledCount(3);
      expect(getAppliedVoiceLanguage(SID)).toBe("");
      expect(await flowSwitches("es")).toEqual(["es"]);
    });

    // As case 2b, but every event is handled before the ack arrives.
    it("case 2c: one client auto-switches away while a session-wide switch waits for the other client", async () => {
      await start();
      await join("c2", "en");
      const r = await request({ language: "es" });
      changed("c1", "v-es", "es", { scope: "both" });
      changed("c1", "v-fr", "fr", { from: "es", scope: "both" });
      changed("c2", "v-es", "es", { scope: "both" });
      await handledCount(3);
      await r.ack({ scope: "both", language: "es" });
      expect(getAppliedVoiceLanguage(SID)).toBe("");
      expect(await flowSwitches("es")).toEqual(["es"]);
    });

    it("case 2d: as 2c, the client auto-switches recognition only", async () => {
      await start();
      await join("c2", "en");
      const r = await request({ language: "es" });
      changed("c1", "v-es", "es", { scope: "both" });
      changed("c1", "v-es", "fr", { from: "es", scope: "stt" });
      changed("c2", "v-es", "es", { scope: "both" });
      await handledCount(3);
      await r.ack({ scope: "both", language: "es" });
      expect(getAppliedVoiceLanguage(SID)).toBe("");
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
      changed("c1", "v-es", "es", { scope: "tts" });
      await r.ack({ scope: "tts", language: "es" });
      await handledCount(1);
      expect(await flowSwitches("es")).toEqual(SWITCHES[3]![s]);
    });

    it("case 4: voice-only request refused with no_session, replayed and announced at connect", async () => {
      await start();
      const r = await request({ language: "es", scope: "tts" });
      await r.ack({ ok: false, reason: "no_session" });
      changed("c1", "v-es", "es", { scope: "tts" });
      await handledCount(1);
      expect(await flowSwitches("es")).toEqual(SWITCHES[4]![s]);
    });

    it("case 5: no voice in the client record (RUNNER_MULTI_CLIENT off), recognition-only auto-switch", async () => {
      capture.emit({
        type: "session_start",
        sessionId: SID,
        env: { SESSION_ID: SID },
        client: { clientId: "c1", kind: "browser" },
      } as never);
      changed("c1", "v-en", "es", { from: "en", scope: "stt" });
      await handledCount(1);
      expect(await flowSwitches("es")).toEqual(SWITCHES[5]![s]);
    });
  });

  describe("a full switch to the language in use is skipped", () => {
    it("auto-switch of both sides", async () => {
      await start();
      changed("c1", "v-es", "es", { from: "en", scope: "both" });
      await handledCount(1);
      expect(await flowSwitches("es")).toEqual([]);
    });

    it("client switch of both sides, event handled after its ack", async () => {
      await start();
      const open = busy();
      const r = await request({ language: "es", clientId: "c1" });
      changed("c1", "v-es", "es", { scope: "both" });
      await r.ack({ scope: "both", language: "es" });
      open();
      await handledCount(1);
      expect(await flowSwitches("es")).toEqual([]);
    });
  });

  /** Follow-up 2026-12-25-applied-voice-language-second-client. */
  describe("a second client joins", () => {
    const wide = async (language: string) => {
      const r = await request({ language });
      await r.ack({ scope: "both", language });
    };

    it("in another language after an auto-switch of the only client: the switch is sent", async () => {
      await start();
      changed("c1", "v-es", "es", { from: "en", scope: "both" });
      await handledCount(1);
      await join("c2", "en");
      expect(getAppliedVoiceLanguage(SID)).toBe("");
      expect(await flowSwitches("es")).toEqual(["es"]);
    });

    it("in another language after a session-wide switch, its replay fails (no announce): the switch is sent", async () => {
      await start();
      await wide("es");
      await join("c2", "en");
      expect(await flowSwitches("es")).toEqual(["es"]);
    });

    it("without a voice: the switch is sent", async () => {
      await start();
      await wide("es");
      await join("c2");
      expect(await flowSwitches("es")).toEqual(["es"]);
    });

    it("while a session-wide switch is in flight: its ack does not count for the new client", async () => {
      await start();
      const r = await request({ language: "es" });
      await join("c2", "en");
      await r.ack({ scope: "both", language: "es" });
      expect(getAppliedVoiceLanguage(SID)).toBe("");
      expect(await flowSwitches("es")).toEqual(["es"]);
    });

    // A new unit reports the project language, also when it booted with another.
    it("while a switch to the language its join names is in flight, and is announced in another: the switch is sent", async () => {
      await start();
      const r = await request({ language: "es" });
      await join("c2", "es");
      changed("c2", "v-de", "de", { scope: "both" });
      await handledCount(1);
      await r.ack({ scope: "both", language: "es" });
      expect(await flowSwitches("es")).toEqual(["es"]);
    });

    it("before a session-wide ack, handled after it: the switch is sent", async () => {
      await start();
      const open = busy();
      const r = await request({ language: "es" });
      await join("c2", "en");
      await r.ack({ scope: "both", language: "es" });
      open();
      await vi.waitFor(() => expect(joinsHandled).toBe(1));
      expect(await flowSwitches("es")).toEqual(["es"]);
    });

    it("in the applied language: the switch is skipped", async () => {
      await start();
      await wide("es");
      await join("c2", "es");
      expect(await flowSwitches("es")).toEqual([]);
    });

    it("in another language, then a session-wide switch: the switch is skipped", async () => {
      await start();
      await join("c2", "en");
      await wide("es");
      expect(await flowSwitches("es")).toEqual([]);
    });

    it("no switch yet: the project language is still skipped", async () => {
      await start();
      await join("c2", "en");
      expect(getAppliedVoiceLanguage(SID)).toBeUndefined();
      expect(await flowSwitches("en")).toEqual([]);
    });
  });

  describe("a session-wide switch on two clients without an auto-switch in between", () => {
    it("its announces are handled before the ack: the switch is skipped", async () => {
      await start();
      await join("c2", "en");
      const r = await request({ language: "es" });
      changed("c1", "v-es", "es", { scope: "both" });
      changed("c2", "v-es", "es", { scope: "both" });
      await handledCount(2);
      await r.ack({ scope: "both", language: "es" });
      expect(getAppliedVoiceLanguage(SID)).toBe("es");
      expect(await flowSwitches("es")).toEqual([]);
    });

    it("the auto-switch came before the request: the switch is skipped", async () => {
      await start();
      await join("c2", "en");
      changed("c1", "v-fr", "fr", { from: "en", scope: "both" });
      await handledCount(1);
      const r = await request({ language: "es" });
      await r.ack({ scope: "both", language: "es" });
      expect(await flowSwitches("es")).toEqual([]);
    });

    it("one client auto-switches to the requested language first: the switch is skipped", async () => {
      await start();
      await join("c2", "en");
      const r = await request({ language: "es" });
      changed("c1", "v-es", "es", { from: "en", scope: "both" });
      changed("c2", "v-es", "es", { scope: "both" });
      await handledCount(2);
      await r.ack({ scope: "both", language: "es" });
      expect(getAppliedVoiceLanguage(SID)).toBe("es");
      expect(await flowSwitches("es")).toEqual([]);
    });

    it("the next session-wide switch makes the language known again", async () => {
      await start();
      await join("c2", "en");
      const r1 = await request({ language: "es" });
      changed("c1", "v-fr", "fr", { from: "es", scope: "both" });
      await handledCount(1);
      await r1.ack({ scope: "both", language: "es" });
      const r2 = await request({ language: "es" });
      await r2.ack({ scope: "both", language: "es" });
      expect(getAppliedVoiceLanguage(SID)).toBe("es");
      expect(await flowSwitches("es")).toEqual([]);
    });
  });

  describe("a known client joins again (reconnect)", () => {
    const switched = async () => {
      const r = await request({ language: "es" });
      await r.ack({ scope: "both", language: "es" });
    };

    it("in the applied language: the switch is skipped", async () => {
      await start();
      await switched();
      await join("c1", "es");
      expect(await flowSwitches("es")).toEqual([]);
    });

    it("in another language: the switch is sent", async () => {
      await start();
      await switched();
      await join("c1", "en");
      expect(await flowSwitches("es")).toEqual(["es"]);
    });

    // RUNNER_MULTI_CLIENT off: the new unit starts in the project language.
    it("without a voice: the switch is sent", async () => {
      await start();
      await switched();
      await join("c1");
      expect(await flowSwitches("es")).toEqual(["es"]);
    });

    it("in another language while a session-wide switch is in flight: the switch is sent", async () => {
      await start();
      await join("c2", "en");
      const r = await request({ language: "es" });
      await join("c2", "en");
      await r.ack({ scope: "both", language: "es" });
      expect(await flowSwitches("es")).toEqual(["es"]);
    });

    // The runner repeats session_start when it has new start values to send.
    it.each(["c1", "c3"])(
      "%s announced by a repeated session_start in another language: the switch is sent",
      async (clientId) => {
        await start();
        await switched();
        capture.emit({
          type: "session_start",
          sessionId: SID,
          env: { SESSION_ID: SID },
          client: { clientId, kind: "browser", voice: sides("v-en", "en") },
          clientVoiceAvailable: true,
        } as never);
        await vi.waitFor(() =>
          expect(getClientVoice(SID, clientId)?.tts?.language).toBe("en"),
        );
        await vi.waitFor(() => expect(getAppliedVoiceLanguage(SID)).toBe(""));
        expect(await flowSwitches("es")).toEqual(["es"]);
      },
    );
  });

  describe("a caller who speaks Spanish first gets the Spanish voice", () => {
    it("detected only", async () => {
      await start();
      detected("es");
      await vi.waitFor(() => expect(getVoiceLanguage(SID)).toBe("es"));
      expect(await flowSwitches("es")).toEqual(["es"]);
    });

    it("detected, then a recognition-only auto-switch", async () => {
      await start();
      detected("es");
      changed("c1", "v-en", "es", { from: "en", scope: "stt" });
      await handledCount(1);
      expect(await flowSwitches("es")).toEqual(["es"]);
    });
  });
});

/**
 * Cases 6-7 are redundant switches. Telling them apart needs the language of
 * each side, which `scope` alone does not give. Old runner: today's result.
 */
describe("both sides already run the language", () => {
  const case6 = async () => {
    await start();
    changed("c1", "v-en", "es", { from: "en", scope: "stt" });
    changed("c1", "v-en", "en", { from: "es", scope: "stt" });
    await handledCount(2);
    return flowSwitches("en");
  };
  const case7 = async () => {
    await start();
    const open = busy();
    const r1 = await request({ language: "es", scope: "stt", clientId: "c1" });
    changed("c1", "v-en", "es", { scope: "stt" });
    await r1.ack({ scope: "stt", language: "es" });
    const r2 = await request({ language: "es", scope: "tts", clientId: "c1" });
    changed("c1", "v-es", "es", { scope: "tts" });
    await r2.ack({ scope: "tts", language: "es" });
    open();
    await handledCount(2);
    return flowSwitches("es");
  };

  it.todo(
    "new runner, case 6: recognition-only en to es, then back to en sends no switch (follow-up 2026-12-21-applied-voice-language-per-side)",
  );
  it.todo(
    "new runner, case 7: client stt to es, then tts to es sends no switch (follow-up 2026-12-21-applied-voice-language-per-side)",
  );

  it("old runner, case 6: today a redundant switch is sent", async () => {
    shape = "old";
    expect(await case6()).toEqual(["en"]);
  });

  it("old runner, case 7: today a redundant switch is sent", async () => {
    shape = "old";
    expect(await case7()).toEqual(["es"]);
  });
});
