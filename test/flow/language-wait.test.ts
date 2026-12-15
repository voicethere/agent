import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { compileFlow, FlowSession } from "../../src/flow/core/index.js";
import { createNodeEffects } from "../../src/flow/effects-node.js";
import {
  FLOW_LANGUAGE_PREPARE_MIN_GAP_MS,
  FLOW_LANGUAGE_WAIT_MESSAGE_AFTER_MS,
  FLOW_LANGUAGE_WAIT_MESSAGE_DONE_MS,
  resolveWaitMessageText,
  switchWithWaitMessage,
  type LanguageWaitDeps,
} from "../../src/flow/language-wait.js";
import type { VoiceLanguagePrepareResult } from "../../src/protocol.js";
import { makeHarness } from "./harness.js";

const READY: VoiceLanguagePrepareResult = {
  ok: true,
  ready: true,
  reason: "ready",
};
const TIMEOUT: VoiceLanguagePrepareResult = {
  ok: true,
  ready: false,
  reason: "timeout",
};
const SETTINGS = {
  waitMessageMode: "end_of_utterance",
  waitMessageSkipWhenReady: true,
  waitMessages: {},
  readyMessageMinMs: 0,
  readyMessages: {},
};

interface Rig {
  events: string[];
  prepares: number;
  speaks: { text: string; o: any }[];
  sets: any[];
  logs: { message: string; fields: Record<string, unknown> }[];
  /** Resolve the pending speaks. */
  endSpeech: () => void;
  deps: LanguageWaitDeps;
}

function rig(
  prepare: (n: number) => Promise<VoiceLanguagePrepareResult>,
  over: Partial<LanguageWaitDeps> = {},
  o: { speakDone?: "manual" | "never" | "reject" | "throw" } = {},
): Rig {
  const r: Rig = {
    events: [],
    prepares: 0,
    speaks: [],
    sets: [],
    logs: [],
    endSpeech: () => {},
    deps: undefined as never,
  };
  const ends: (() => void)[] = [];
  r.endSpeech = () => ends.forEach((f) => f());
  r.deps = {
    sessionId: "s1",
    settings: SETTINGS,
    fromLanguage: "en",
    prepare: async (_sid, opts) => {
      r.events.push("prepare");
      r.prepares++;
      r.sets.length; // keep the options visible to tests through deps
      (r as any).lastPrepare = opts;
      return prepare(r.prepares);
    },
    setVoiceLanguage: async (_sid, opts) => {
      r.events.push("set");
      r.sets.push(opts);
      return { ok: true, requestId: "r" };
    },
    speak: (_sid, text, so) => {
      r.events.push("speak");
      if (o.speakDone === "throw") throw new Error("boom");
      r.speaks.push({ text, o: so });
      const done = new Promise<any>((res, rej) => {
        if (o.speakDone === "reject") rej(new Error("lost"));
        else if (o.speakDone !== "never")
          ends.push(() => res({ status: "played" }));
      });
      return {
        requestId: "q",
        done,
        cancel: () => {
          r.events.push("cancel");
        },
      } as any;
    },
    log: (message, fields) => r.logs.push({ message, fields }),
    ...over,
  };
  return r;
}

const later = <T>(ms: number, v: T): Promise<T> =>
  new Promise((res) => setTimeout(() => res(v), ms));

describe("flow language switch wait message", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("warm pools: no message, prepare then one setVoiceLanguage", async () => {
    const r = rig(async () => READY);
    const res = await switchWithWaitMessage(
      r.deps,
      "es",
      new AbortController().signal,
    );
    await vi.advanceTimersByTimeAsync(5_000);
    expect(res).toEqual({ ok: true, switched: true });
    expect(r.events).toEqual(["prepare", "set"]);
    expect(r.logs[0]).toEqual({
      message: "language_switch_wait",
      fields: expect.objectContaining({
        language: "es",
        messagePlayed: false,
        ready: true,
      }),
    });
  });

  it("a prepare that is ready just before the delay stays silent", async () => {
    const r = rig(() => later(FLOW_LANGUAGE_WAIT_MESSAGE_AFTER_MS - 1, READY));
    const p = switchWithWaitMessage(r.deps, "es", new AbortController().signal);
    await vi.advanceTimersByTimeAsync(FLOW_LANGUAGE_WAIT_MESSAGE_AFTER_MS);
    await p;
    expect(r.speaks).toHaveLength(0);
    expect(r.events).toEqual(["prepare", "set"]);
  });

  it("cold pools: the message is spoken once in the old language, before setVoiceLanguage; the switch waits for its end", async () => {
    const r = rig(() => later(4_000, READY));
    const p = switchWithWaitMessage(r.deps, "es", new AbortController().signal);
    await vi.advanceTimersByTimeAsync(FLOW_LANGUAGE_WAIT_MESSAGE_AFTER_MS - 1);
    expect(r.speaks).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(r.speaks).toHaveLength(1);
    expect(r.speaks[0]!.text).toBe("One moment, switching to Spanish.");
    expect(r.speaks[0]!.o).toMatchObject({
      kind: "filler",
      interruptible: false,
    });
    expect(r.sets).toHaveLength(0);
    // Pools ready while the message plays: the message is not cut.
    await vi.advanceTimersByTimeAsync(4_000);
    expect(r.sets).toHaveLength(0);
    expect(r.events).toEqual(["prepare", "speak"]);
    r.endSpeech();
    const res = await p;
    expect(res).toEqual({ ok: true, switched: true });
    expect(r.events).toEqual(["prepare", "speak", "set"]);
    expect(r.speaks).toHaveLength(1);
    expect(r.logs[0]!.fields).toMatchObject({
      messagePlayed: true,
      ready: true,
    });
    expect(JSON.stringify(r.logs)).not.toContain("moment");
  });

  it("speaks in the language being left, named in that language", async () => {
    const r = rig(() => later(2_000, READY), { fromLanguage: "es" });
    const p = switchWithWaitMessage(r.deps, "en", new AbortController().signal);
    await vi.advanceTimersByTimeAsync(2_000);
    r.endSpeech();
    await p;
    expect(r.speaks[0]!.text).toBe("Un momento, por favor, cambio al inglés.");
  });

  it("an unknown from-language uses the English text", async () => {
    const r = rig(() => later(2_000, READY), { fromLanguage: undefined });
    const p = switchWithWaitMessage(r.deps, "de", new AbortController().signal);
    await vi.advanceTimersByTimeAsync(2_000);
    r.endSpeech();
    await p;
    expect(r.speaks[0]!.text).toBe("One moment, switching to German.");
  });

  it("the project's own text wins and {language} is filled", async () => {
    const r = rig(() => later(2_000, READY), {
      settings: {
        ...SETTINGS,
        waitMessages: { en: "Hold on, {language} next." },
      },
    });
    const p = switchWithWaitMessage(r.deps, "es", new AbortController().signal);
    await vi.advanceTimersByTimeAsync(2_000);
    r.endSpeech();
    await p;
    expect(r.speaks[0]!.text).toBe("Hold on, Spanish next.");
  });

  it("waitMessageMode off: no message even when cold", async () => {
    const r = rig(() => later(3_000, READY), {
      settings: { ...SETTINGS, waitMessageMode: "off" },
    });
    const p = switchWithWaitMessage(r.deps, "es", new AbortController().signal);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await p).toEqual({ ok: true, switched: true });
    expect(r.speaks).toHaveLength(0);
  });

  it("passes the clientId to prepare, speak and setVoiceLanguage", async () => {
    const r = rig(() => later(2_000, READY));
    const p = switchWithWaitMessage(
      r.deps,
      "es",
      new AbortController().signal,
      "c1",
    );
    await vi.advanceTimersByTimeAsync(2_000);
    r.endSpeech();
    await p;
    expect((r as any).lastPrepare).toMatchObject({
      language: "es",
      scope: "both",
      clientId: "c1",
    });
    expect(r.speaks[0]!.o.clientId).toBe("c1");
    expect(r.sets[0]).toMatchObject({ clientId: "c1", scope: "both" });
  });

  it("one prepare timeout (20 s attempt) then ready: prepares again, one message", async () => {
    const r = rig((n) =>
      n === 1 ? later(20_000, TIMEOUT) : later(3_000, READY),
    );
    const p = switchWithWaitMessage(r.deps, "es", new AbortController().signal);
    await vi.advanceTimersByTimeAsync(23_000);
    r.endSpeech();
    expect(await p).toEqual({ ok: true, switched: true });
    expect(r.prepares).toBe(2);
    expect(r.speaks).toHaveLength(1);
    expect(r.sets).toHaveLength(1);
  });

  it("a prepare that answers not-ready at once is not a tight loop", async () => {
    const r = rig((n) => Promise.resolve(n < 3 ? TIMEOUT : READY));
    const p = switchWithWaitMessage(r.deps, "es", new AbortController().signal);
    await vi.advanceTimersByTimeAsync(FLOW_LANGUAGE_PREPARE_MIN_GAP_MS - 1);
    expect(r.prepares).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(r.prepares).toBe(2);
    await vi.advanceTimersByTimeAsync(FLOW_LANGUAGE_PREPARE_MIN_GAP_MS);
    expect(r.prepares).toBe(3);
    r.endSpeech();
    await vi.advanceTimersByTimeAsync(0);
    expect(await p).toEqual({ ok: true, switched: true });
  });

  it("any ok:false prepare fails at once with its message and sends no switch", async () => {
    const r = rig(async () => ({
      ok: false,
      ready: false,
      reason: "unsupported_language",
      message: "no es pool",
    }));
    const res = await switchWithWaitMessage(
      r.deps,
      "es",
      new AbortController().signal,
    );
    expect(res).toEqual({ ok: false, message: "no es pool" });
    expect(r.prepares).toBe(1);
    expect(r.sets).toHaveLength(0);
  });

  it("total exceeded across attempts: fails, setVoiceLanguage never sent", async () => {
    const r = rig(() => later(20_000, TIMEOUT), { totalMs: 45_000 });
    const p = switchWithWaitMessage(r.deps, "es", new AbortController().signal);
    await vi.advanceTimersByTimeAsync(44_999);
    r.endSpeech();
    let settled = false;
    void p.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const res = await p;
    expect(res.ok).toBe(false);
    expect(r.sets).toHaveLength(0);
    expect(r.prepares).toBe(3);
    expect(r.logs[0]!.fields).toMatchObject({ ready: false });
  });

  it("a prepare that never answers is cut by the total", async () => {
    const r = rig(() => new Promise(() => {}), { totalMs: 10_000 });
    const p = switchWithWaitMessage(r.deps, "es", new AbortController().signal);
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await p).ok).toBe(false);
    expect(r.sets).toHaveLength(0);
  });

  it("abort during the wait cancels the message and sends nothing more", async () => {
    const r = rig(() => later(30_000, READY));
    const ctl = new AbortController();
    const p = switchWithWaitMessage(r.deps, "es", ctl.signal);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(r.speaks).toHaveLength(1);
    ctl.abort();
    expect((await p).ok).toBe(false);
    expect(r.events).toContain("cancel");
    await vi.advanceTimersByTimeAsync(40_000);
    expect(r.sets).toHaveLength(0);
  });

  it("abort while waiting for the end of the message sends no switch", async () => {
    const r = rig(() => later(1_500, READY));
    const ctl = new AbortController();
    const p = switchWithWaitMessage(r.deps, "es", ctl.signal);
    await vi.advanceTimersByTimeAsync(2_000);
    ctl.abort();
    expect((await p).ok).toBe(false);
    expect(r.sets).toHaveLength(0);
  });

  it("a lost message ack cannot hang the switch", async () => {
    const r = rig(() => later(2_000, READY), {}, { speakDone: "never" });
    const p = switchWithWaitMessage(r.deps, "es", new AbortController().signal);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(r.sets).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(FLOW_LANGUAGE_WAIT_MESSAGE_DONE_MS);
    expect(await p).toEqual({ ok: true, switched: true });
    expect(r.sets).toHaveLength(1);
  });

  it("a rejected or throwing message never fails the switch", async () => {
    for (const mode of ["reject", "throw"] as const) {
      const r = rig(() => later(2_000, READY), {}, { speakDone: mode });
      const p = switchWithWaitMessage(
        r.deps,
        "es",
        new AbortController().signal,
      );
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await p).toEqual({ ok: true, switched: true });
    }
  });

  it("restoring to a warm language is silent", async () => {
    const r = rig((n) =>
      n === 1 ? later(3_000, READY) : Promise.resolve(READY),
    );
    const p = switchWithWaitMessage(r.deps, "es", new AbortController().signal);
    await vi.advanceTimersByTimeAsync(3_000);
    r.endSpeech();
    await p;
    r.speaks.length = 0;
    await switchWithWaitMessage(
      { ...r.deps, fromLanguage: "es" },
      "en",
      new AbortController().signal,
    );
    expect(r.speaks).toHaveLength(0);
    expect(r.sets).toHaveLength(2);
  });

  it("a failed setVoiceLanguage is reported as a failed switch", async () => {
    const r = rig(async () => READY, {
      setVoiceLanguage: async () => ({
        ok: false,
        reason: "unsupported",
        message: "nope",
        requestId: "r",
      }),
    });
    expect(
      await switchWithWaitMessage(r.deps, "es", new AbortController().signal),
    ).toEqual({ ok: false, message: "nope" });
  });

  it("resolveWaitMessageText falls back to the English text for an unknown language", () => {
    expect(resolveWaitMessageText("xx", {}, "es")).toBe(
      "One moment, switching to Spanish.",
    );
  });
});

describe("flow language switch through createNodeEffects", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function effects(over: Record<string, unknown>) {
    return createNodeEffects({
      sessionId: "s1",
      env: {},
      providerFor: () => {
        throw new Error("unused");
      },
      log: () => {},
      voiceLanguageSwitchAvailable: true,
      ...over,
    } as any);
  }

  it("an older runner (no switch settings): setVoiceLanguage directly, no prepare", async () => {
    const prepare = vi.fn();
    const set = vi.fn(async () => ({ ok: true, requestId: "r" }));
    const fx = effects({
      languageSwitchSettingsImpl: () => undefined,
      prepareVoiceLanguageImpl: prepare,
      setVoiceLanguageImpl: set,
    });
    const res = await fx.setLanguage!("es", new AbortController().signal);
    expect(res).toEqual({ ok: true, switched: true });
    expect(prepare).not.toHaveBeenCalled();
    expect(set).toHaveBeenCalledOnce();
  });

  it("passes the participant's clientId through", async () => {
    const prepare = vi.fn(async () => READY);
    const set = vi.fn(async () => ({ ok: true, requestId: "r" }));
    const fx = effects({
      languageSwitchSettingsImpl: () => SETTINGS,
      prepareVoiceLanguageImpl: prepare,
      setVoiceLanguageImpl: set,
    });
    await fx.setLanguage!("es", new AbortController().signal, { client: "c9" });
    expect(prepare).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({ language: "es", clientId: "c9" }),
    );
    expect(set).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({ language: "es", clientId: "c9" }),
    );
  });

  it("a switch that exceeds the total raises LANGUAGE_SWITCH_FAILED and takes onError; setVoiceLanguage is never sent", async () => {
    const set = vi.fn(async () => ({ ok: true, requestId: "r" }));
    const fx = effects({
      languageSwitchSettingsImpl: () => ({
        ...SETTINGS,
        waitMessageMode: "off",
      }),
      prepareVoiceLanguageImpl: () => new Promise(() => {}),
      setVoiceLanguageImpl: set,
      languageSwitchTotalMs: 5_000,
    });
    const h = makeHarness();
    const flowErrors: any[] = [];
    const d: any = {
      version: 1,
      start: "c",
      models: {},
      subflows: {
        say: {
          start: "hi",
          nodes: [
            { id: "hi", type: "speak", text: "Hola", next: "x" },
            { id: "x", type: "exit" },
          ],
        },
      },
      nodes: [
        {
          id: "c",
          type: "subflow",
          flow: "say",
          language: "es",
          next: "after",
          onError: "oops",
        },
        { id: "after", type: "end", reason: "fine" },
        { id: "oops", type: "end", reason: "handled", text: "Sorry" },
      ],
    };
    const s = new FlowSession(
      compileFlow(d),
      {
        ...h.effects,
        setLanguage: fx.setLanguage!,
        flowError: (e: any) => flowErrors.push(e),
      } as any,
      { sessionId: "s1", channel: "voice", language: "en" },
    );
    const started = s.start();
    await vi.advanceTimersByTimeAsync(5_000);
    await started;
    expect(h.ends).toEqual(["handled"]);
    expect(h.speaks.map((x) => x.text)).toEqual(["Sorry"]);
    expect(flowErrors).toEqual([
      expect.objectContaining({
        code: "LANGUAGE_SWITCH_FAILED",
        handled: true,
      }),
    ]);
    expect(set).not.toHaveBeenCalled();
  });
  it("a flow with base language de speaks the German text", async () => {
    const speaks: string[] = [];
    const fx = effects({
      languageSwitchSettingsImpl: () => SETTINGS,
      prepareVoiceLanguageImpl: () => later(3_000, READY),
      setVoiceLanguageImpl: async () => ({ ok: true, requestId: "r" }),
      waitMessageSpeakImpl: (_sid: string, text: string) => {
        speaks.push(text);
        return {
          requestId: "q",
          done: Promise.resolve({ status: "played" }),
          cancel() {},
        };
      },
    });
    const h = makeHarness();
    const d: any = {
      version: 1,
      start: "c",
      language: "de",
      models: {},
      subflows: {
        es: {
          start: "x",
          nodes: [{ id: "x", type: "exit" }],
        },
      },
      nodes: [
        { id: "c", type: "subflow", flow: "es", language: "es", next: "end" },
        { id: "end", type: "end", reason: "fine" },
      ],
    };
    const s = new FlowSession(
      compileFlow(d),
      { ...h.effects, setLanguage: fx.setLanguage! } as any,
      { sessionId: "s1", channel: "voice", language: "de" },
    );
    const started = s.start();
    await vi.advanceTimersByTimeAsync(10_000);
    await started;
    expect(speaks).toEqual([
      "Einen Moment bitte, ich wechsle auf Spanisch.",
      "Un momento, por favor, cambio al alemán.",
    ]);
  });

  it("from wins over the runtime language", async () => {
    const speaks: string[] = [];
    const fx = effects({
      languageSwitchSettingsImpl: () => SETTINGS,
      prepareVoiceLanguageImpl: () => later(3_000, READY),
      setVoiceLanguageImpl: async () => ({ ok: true, requestId: "r" }),
      waitMessageSpeakImpl: (_sid: string, text: string) => {
        speaks.push(text);
        return {
          requestId: "q",
          done: Promise.resolve({ status: "played" }),
          cancel() {},
        };
      },
    });
    const p = fx.setLanguage!("fr", new AbortController().signal, {
      from: "en",
    });
    await vi.advanceTimersByTimeAsync(3_000);
    await p;
    expect(speaks).toEqual(["One moment, switching to French."]);
  });
});
