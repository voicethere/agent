import { describe, expect, it, vi } from "vitest";
import {
  compileFlow,
  FlowSession,
  validateFlow,
} from "../../src/flow/core/index.js";
import type { FlowLlmCall } from "../../src/flow/core/index.js";
import { createClassifier } from "../../src/flow/classify.js";
import { buildClassifyCall } from "../../src/flow/core/route.js";
import { createNodeEffects } from "../../src/flow/effects-node.js";
import { runLlmNode } from "../../src/flow/llm-node.js";
import { flush, makeHarness } from "./harness.js";

const model = { provider: "openrouter", model: "m", apiKeySecret: "AGENT_K" };

function doc(extra: Record<string, unknown>, nodes: any[]): any {
  return {
    version: 1,
    start: nodes[0].id,
    models: { default: model },
    nodes,
    ...extra,
  };
}

const greet = (next = "back"): any[] => [
  {
    id: "hi",
    type: "speak",
    text: "Hello",
    translations: { es: "Hola" },
    next,
  },
  { id: "back", type: "exit" },
];

interface RunOpts {
  setLanguage?: "ok" | "fail" | "none" | "skip";
  language?: string;
  /** Effect `getLanguage` answer (runtime language, may drift). */
  getLanguage?: () => string | undefined;
  voiceLanguageSwitchAvailable?: boolean;
  /**
   * Language the voice really runs in (`getAppliedLanguage`). A switch that
   * the fake `setLanguage` performs updates it.
   */
  applied?: { v: string | undefined };
  /** Effect `projectVoiceLanguage`: the voice language the project starts in. */
  projectVoice?: string;
  /** Test hook: capture the signal and never resolve the switch. */
  hang?: { signal?: AbortSignal };
}

async function run(d: any, o: RunOpts = {}) {
  const v = validateFlow(d, {} as any);
  expect(v.errors ?? []).toEqual([]);
  const h = makeHarness();
  const switches: string[] = [];
  const order: string[] = [];
  const base = h.effects;
  const effects = {
    ...base,
    speak: (t: string, so: any) => {
      order.push(`speak:${t}`);
      return base.speak(t, so);
    },
    flowError: (e: any) => {
      flowErrors.push(e);
    },
  } as any;
  const flowErrors: any[] = [];
  const llmCalls: FlowLlmCall[] = [];
  const classifyCalls: any[] = [];
  effects.classify = async (req: any) => {
    classifyCalls.push(req);
    return { path: "a" };
  };
  if (o.getLanguage) effects.getLanguage = o.getLanguage;
  if (o.voiceLanguageSwitchAvailable !== undefined)
    effects.voiceLanguageSwitchAvailable = o.voiceLanguageSwitchAvailable;
  effects.llm = (req: FlowLlmCall) => {
    llmCalls.push(req);
    return (async function* () {
      yield { type: "done", text: "ok" };
    })();
  };
  if (o.setLanguage !== "none") {
    effects.setLanguage = async (lang: string) => {
      order.push(`lang:${lang}`);
      switches.push(lang);
      if (o.setLanguage === "fail") return { ok: false, message: "no" };
      if (o.setLanguage === "skip") {
        h.logs.push({
          level: "info",
          message: "language_switch_skipped",
          fields: { language: lang },
        });
        return { ok: true, switched: false };
      }
      return { ok: true, switched: true };
    };
  }
  if (o.projectVoice !== undefined) {
    const pv = o.projectVoice;
    effects.projectVoiceLanguage = () => pv;
  }
  if (o.applied) {
    const ap = o.applied;
    effects.getAppliedLanguage = () => ap.v;
    const inner = effects.setLanguage;
    if (inner)
      effects.setLanguage = async (lang: string, ...rest: any[]) => {
        const r = await inner(lang, ...rest);
        if (r.ok && r.switched !== false) ap.v = lang;
        return r;
      };
  }
  if (o.hang)
    effects.setLanguage = (_l: string, signal: AbortSignal) => {
      o.hang!.signal = signal;
      return new Promise(() => {});
    };
  const s = new FlowSession(compileFlow(d), effects, {
    sessionId: "s1",
    channel: "voice",
    ...(o.language ? { language: o.language } : {}),
  });
  const started = s.start();
  if (!o.hang) await started;
  await flush();
  return { h, s, switches, order, flowErrors, llmCalls, classifyCalls };
}

const withCall = (call: any, extra: Record<string, unknown> = {}): any =>
  doc(
    {
      variables: { lang: { type: "string", default: "es" } },
      subflows: { say: { start: "hi", nodes: greet() } },
      ...extra,
    },
    [
      call,
      { id: "after", type: "speak", text: "Back", next: "fin" },
      { id: "fin", type: "end", reason: "done" },
    ],
  );

const call = (language: string | undefined, over: any = {}): any => ({
  id: "c",
  type: "subflow",
  flow: "say",
  ...(language ? { language } : {}),
  next: "after",
  ...over,
});

describe("sub-flow language", () => {
  it("(a) switches before the first node, speaks the translation, restores on exit", async () => {
    const r = await run(withCall(call("es")), { language: "en" });
    expect(r.order).toEqual(["lang:es", "speak:Hola", "lang:en", "speak:Back"]);
    expect(r.h.ends).toEqual(["done"]);
    expect(
      r.h.traces
        .filter((e) => e.language)
        .map((e) => ({ id: e.nodeId, ...e.language })),
    ).toEqual([
      { id: "c", from: "en", to: "es" },
      { id: "c", from: "es", to: "en", restore: true },
    ]);
  });

  it("(b) a {{lang}} template resolves from a variable", async () => {
    const r = await run(withCall(call("{{lang}}")), { language: "en" });
    expect(r.switches).toEqual(["es", "en"]);
    expect(r.h.speaks[0]!.text).toBe("Hola");
  });

  it("(c) a nested call without language inherits, with no extra switch", async () => {
    const d = withCall(call("es"), {
      subflows: {
        say: {
          start: "in",
          nodes: [
            { id: "in", type: "subflow", flow: "deep", next: "back" },
            { id: "back", type: "exit" },
          ],
        },
        deep: { start: "hi", nodes: greet() },
      },
    });
    const r = await run(d, { language: "en" });
    expect(r.switches).toEqual(["es", "en"]);
    expect(r.h.speaks[0]!.text).toBe("Hola");
  });

  it("(d) a loop switches once for 3 passes and restores once", async () => {
    const d = doc({ subflows: { say: { start: "hi", nodes: greet() } } }, [
      {
        id: "l",
        type: "loop",
        flow: "say",
        times: 3,
        language: "es",
        next: "fin",
      },
      { id: "fin", type: "end", reason: "done" },
    ]);
    const r = await run(d, { language: "en" });
    expect(r.switches).toEqual(["es", "en"]);
    expect(r.h.speaks.map((s) => s.text)).toEqual(["Hola", "Hola", "Hola"]);
  });

  it("(e) a failed switch raises LANGUAGE_SWITCH_FAILED routed to onError", async () => {
    const d = withCall(call("es", { onError: "oops" }));
    d.nodes.splice(1, 0, {
      id: "oops",
      type: "end",
      reason: "handled",
      text: "Sorry",
    });
    const r = await run(d, { language: "en", setLanguage: "fail" });
    expect(r.h.ends).toEqual(["handled"]);
    expect(r.h.speaks.map((s) => s.text)).toEqual(["Sorry"]);
    expect(r.flowErrors).toEqual([
      expect.objectContaining({
        code: "LANGUAGE_SWITCH_FAILED",
        handled: true,
      }),
    ]);
  });

  it("(f) an error unwind from inside restores the language", async () => {
    const d = withCall(call("es", { onError: "oops" }), {
      subflows: {
        say: {
          start: "bad",
          nodes: [
            {
              id: "bad",
              type: "http",
              method: "GET",
              url: "https://api.example.com/x",
              next: "back",
            },
            { id: "back", type: "exit" },
          ],
        },
      },
    });
    d.nodes.splice(1, 0, {
      id: "oops",
      type: "end",
      reason: "handled",
      text: "Sorry",
    });
    const r = await run(d, { language: "en" });
    expect(r.switches).toEqual(["es", "en"]);
    expect(r.order.at(-2)).toBe("lang:en");
    expect(r.h.speaks.map((s) => s.text)).toEqual(["Sorry"]);
  });

  it("(g) end inside a sub-flow does not restore", async () => {
    const d = withCall(call("es"), {
      subflows: {
        say: {
          start: "bye",
          nodes: [
            {
              id: "bye",
              type: "end",
              reason: "done",
              text: "Adios",
              translations: { es: "Adiós" },
            },
          ],
        },
      },
    });
    const r = await run(d, { language: "en" });
    expect(r.switches).toEqual(["es"]);
    expect(r.h.speaks.map((s) => s.text)).toEqual(["Adiós"]);
  });

  it("(h) llm and route calls carry the language; the llm system line names it", async () => {
    const d = withCall(call("es"), {
      subflows: {
        say: {
          start: "ask",
          nodes: [
            {
              id: "ask",
              type: "llm",
              instructions: "Help.",
              send: "conversation",
              speak: true,
              tools: "none",
              next: "pick",
            },
            {
              id: "pick",
              type: "route",
              paths: [{ id: "a", examples: ["alpha"], next: "back" }],
              onNone: "back",
              onError: "back",
            },
            { id: "back", type: "exit" },
          ],
        },
      },
    });
    const r = await run(d, { language: "en" });
    expect(r.llmCalls[0]!.language).toBe("es");
    expect(r.classifyCalls[0]!.language).toBe("es");

    // The runtime effect appends the instruction to the system prompt.
    const seen: string[] = [];
    const provider: any = {
      stream: async function* (req: any) {
        seen.push(req.system);
        yield { type: "done", text: "ok", toolCalls: [] };
      },
    };
    for await (const _ of runLlmNode(
      provider,
      undefined,
      { ...r.llmCalls[0]!, tools: "none" },
      new AbortController().signal,
      { sessionId: "s1", log: () => {} },
    ))
      void _;
    expect(seen[0]).toBe("Help.\n\nReply in Spanish.");
  });

  it("speak:false llm gets no language line", async () => {
    const d = withCall(call("es"), {
      subflows: {
        say: {
          start: "ask",
          nodes: [
            {
              id: "ask",
              type: "llm",
              instructions: "Help.",
              send: "conversation",
              speak: false,
              tools: "none",
              next: "pick",
            },
            {
              id: "pick",
              type: "route",
              paths: [{ id: "a", examples: ["alpha"], next: "back" }],
              onNone: "back",
              onError: "back",
            },
            { id: "back", type: "exit" },
          ],
        },
      },
    });
    const r = await run(d, { language: "en" });
    expect(r.llmCalls[0]!.language).toBe("es");
    expect(r.llmCalls[0]!.speak).toBe(false);
    expect(r.classifyCalls[0]!.language).toBe("es");

    // The runtime effect appends the instruction to the system prompt.
    const seen: string[] = [];
    const provider: any = {
      stream: async function* (req: any) {
        seen.push(req.system);
        yield { type: "done", text: "ok", toolCalls: [] };
      },
    };
    for await (const _ of runLlmNode(
      provider,
      undefined,
      { ...r.llmCalls[0]!, tools: "none" },
      new AbortController().signal,
      { sessionId: "s1", log: () => {} },
    ))
      void _;
    expect(seen[0]).toBe("Help.");
    expect(seen[0]).not.toContain("Reply in");
  });

  it("(i) without a setLanguage effect session.language still updates", async () => {
    const d = withCall(call("es"));
    d.subflows.say.nodes[0] = {
      id: "hi",
      type: "speak",
      text: "Lang {{session.language}}",
      next: "back",
    };
    const r = await run(d, { language: "en", setLanguage: "none" });
    expect(r.h.speaks.map((s) => s.text)).toEqual(["Lang es", "Back"]);
    expect(r.s.variables["session.language"]).toBe("en");
  });

  it("(j) a skipped switch continues and logs language_switch_skipped", async () => {
    const r = await run(withCall(call("es")), {
      language: "en",
      setLanguage: "skip",
    });
    expect(r.h.speaks[0]!.text).toBe("Hola");
    expect(r.h.logs.map((l) => l.message)).toContain("language_switch_skipped");
    expect(r.h.ends).toEqual(["done"]);
  });

  it("same language is a no-op", async () => {
    const r = await run(withCall(call("es")), { language: "es" });
    expect(r.switches).toEqual([]);
  });

  it("an invalid runtime language raises FLOW_LANGUAGE_INVALID", async () => {
    const d = withCall(call("{{lang}}"));
    d.variables.lang.default = "Spanish";
    const r = await run(d, { language: "en" });
    expect(r.h.ends).toEqual(["flow_error"]);
    expect(r.flowErrors[0]!.code).toBe("FLOW_LANGUAGE_INVALID");
  });
  it("base language: flow language en restores en without opts.language", async () => {
    const d = withCall(call("es"));
    d.language = "en";
    const r = await run(d);
    expect(r.switches).toEqual(["es", "en"]);
  });

  it("no base language: restore is skipped, warned once; the validator warns", async () => {
    const d = withCall(call("es"));
    const v = validateFlow(d, {} as any);
    expect(v.warnings.map((w) => w.code)).toContain(
      "FLOW_BASE_LANGUAGE_MISSING",
    );
    const r = await run(d);
    expect(r.switches).toEqual(["es"]);
    const warned = r.h.logs.filter(
      (l) => l.message === "language_restore_unknown",
    );
    expect(warned).toHaveLength(1);
    expect(warned[0]!.level).toBe("warn");
  });

  it("FLOW_LANGUAGE_INVALID: a non-ISO flow language", () => {
    const d = withCall(call("es"));
    d.language = "english";
    const v = validateFlow(d, {} as any);
    expect(v.errors.find((e) => e.code === "FLOW_LANGUAGE_INVALID")?.path).toBe(
      "/language",
    );
  });

  it("session.language follows the runtime language after an input", async () => {
    let runtime: string | undefined = "en";
    const d = doc({}, [
      { id: "l", type: "listen", next: "say", onNoInput: "l" },
      {
        id: "say",
        type: "speak",
        text: "Lang {{session.language}}",
        next: "fin",
      },
      { id: "fin", type: "end", reason: "done" },
    ]);
    const r = await run(d, {
      getLanguage: () => runtime,
      voiceLanguageSwitchAvailable: true,
    });
    runtime = "es";
    await r.s.onUserText("hola");
    await flush();
    expect(r.h.speaks.map((x) => x.text)).toEqual(["Lang es"]);
  });
  it("A: drift inside a call is ignored", async () => {
    let runtime = "en";
    const d = withCall(call("es"), {
      language: "en",
      subflows: {
        say: {
          start: "wait",
          nodes: [
            { id: "wait", type: "listen", next: "hi", onNoInput: "wait" },
            {
              id: "hi",
              type: "speak",
              text: "{{session.language}}",
              next: "back",
            },
            { id: "back", type: "exit" },
          ],
        },
      },
    });
    const r = await run(d, {
      getLanguage: () => runtime,
      voiceLanguageSwitchAvailable: true,
    });
    runtime = "fr";
    await r.s.onUserText("hola");
    await flush();
    expect(r.h.speaks.map((x) => x.text)).toEqual(["es", "Back"]);
    expect(r.switches).toEqual(["es", "en"]);
    const last = r.h.traces.filter((e) => e.language).at(-1)!;
    expect(last.language).toEqual({ from: "es", to: "en", restore: true });
  });

  it("B: opts.language wins over getLanguage at start", async () => {
    const d = doc({ language: "en" }, [
      { id: "s", type: "speak", text: "{{session.language}}", next: "fin" },
      { id: "fin", type: "end", reason: "done" },
    ]);
    const r = await run(d, { language: "de", getLanguage: () => "fr" });
    expect(r.h.speaks.map((x) => x.text)).toEqual(["de"]);
  });

  it("C: no refresh without the voice switch", async () => {
    let runtime = "en";
    const d = doc({ language: "en" }, [
      { id: "l", type: "listen", next: "say", onNoInput: "l" },
      { id: "say", type: "speak", text: "{{session.language}}", next: "fin" },
      { id: "fin", type: "end", reason: "done" },
    ]);
    const r = await run(d, { getLanguage: () => runtime });
    runtime = "fr";
    await r.s.onUserText("hola");
    await flush();
    expect(r.h.speaks.map((x) => x.text)).toEqual(["en"]);
  });

  it("stop() during a pending switch aborts the signal and runs nothing more", async () => {
    const hang: { signal?: AbortSignal } = {};
    const r = await run(withCall(call("es")), { language: "en", hang });
    expect(hang.signal?.aborted).toBe(false);
    r.s.stop();
    await flush();
    expect(hang.signal?.aborted).toBe(true);
    expect(r.h.speaks).toEqual([]);
    expect(r.h.ends).toEqual([]);
    expect(r.s.ended).toBe(true);
  });
});

describe("flow switch compares with the running voice", () => {
  const afterListen = (language: string, extra: Record<string, unknown> = {}) =>
    doc(
      {
        language: "en",
        subflows: { say: { start: "hi", nodes: greet() } },
        ...extra,
      },
      [
        { id: "l", type: "listen", next: "c", onNoInput: "l" },
        call(language),
        { id: "after", type: "speak", text: "Back", next: "fin" },
        { id: "fin", type: "end", reason: "done" },
      ],
    );

  it("detection does not count as a switch", async () => {
    let detected = "en";
    const applied = { v: "en" as string | undefined };
    const r = await run(afterListen("es"), {
      getLanguage: () => detected,
      voiceLanguageSwitchAvailable: true,
      applied,
    });
    detected = "es";
    await r.s.onUserText("hola");
    await flush();
    expect(r.switches).toEqual(["es", "en"]);
    expect(r.h.speaks.map((x) => x.text)).toEqual(["Hola", "Back"]);
  });

  it("a finished auto-switch needs no second switch", async () => {
    const applied = { v: "es" as string | undefined };
    const r = await run(afterListen("es"), {
      getLanguage: () => "es",
      voiceLanguageSwitchAvailable: true,
      applied,
    });
    await r.s.onUserText("hola");
    await flush();
    expect(r.switches).toEqual([]);
    expect(r.h.speaks.map((x) => x.text)).toEqual(["Hola", "Back"]);
  });

  it("voice already there, detection says otherwise", async () => {
    const applied = { v: "es" as string | undefined };
    const d = afterListen("es", {
      subflows: {
        say: {
          start: "hi",
          nodes: [
            {
              id: "hi",
              type: "speak",
              text: "{{session.language}}",
              next: "back",
            },
            { id: "back", type: "exit" },
          ],
        },
      },
    });
    const r = await run(d, {
      getLanguage: () => "en",
      voiceLanguageSwitchAvailable: true,
      applied,
    });
    await r.s.onUserText("hola");
    await flush();
    expect(r.switches).toEqual([]);
    expect(r.h.speaks.map((x) => x.text)).toEqual(["es", "Back"]);
  });

  it("applied unknown falls back to the flow language", async () => {
    let detected = "en";
    const applied = { v: undefined as string | undefined };
    const r = await run(afterListen("es"), {
      getLanguage: () => detected,
      voiceLanguageSwitchAvailable: true,
      applied,
    });
    detected = "es";
    await r.s.onUserText("hola");
    await flush();
    expect(r.switches).toEqual(["es", "en"]);
  });
  it("a one-sided switch never counts as already switched", async () => {
    const applied = { v: "" as string | undefined };
    const r = await run(afterListen("es"), {
      getLanguage: () => "es",
      voiceLanguageSwitchAvailable: true,
      applied,
    });
    await r.s.onUserText("hola");
    await flush();
    expect(r.switches).toEqual(["es"]);
    expect(r.h.speaks.map((x) => x.text)).toEqual(["Hola", "Back"]);
  });

  it("flow language differs from the project voice: the flow language is the start voice", async () => {
    const applied = { v: undefined as string | undefined };
    const d = afterListen("en", {
      subflows: {
        say: {
          start: "hi",
          nodes: [
            {
              id: "hi",
              type: "speak",
              text: "{{session.language}}",
              next: "back",
            },
            { id: "back", type: "exit" },
          ],
        },
      },
    });
    const r = await run(d, {
      voiceLanguageSwitchAvailable: true,
      applied,
      projectVoice: "de",
    });
    await r.s.onUserText("hallo");
    await flush();
    expect(r.switches).toEqual([]);
    expect(r.h.speaks.map((x) => x.text)).toEqual(["en", "Back"]);
  });

  it("flow language equals the project voice, nothing applied: no switch", async () => {
    const applied = { v: undefined as string | undefined };
    const r = await run(afterListen("en"), {
      voiceLanguageSwitchAvailable: true,
      applied,
      projectVoice: "en",
    });
    await r.s.onUserText("hello");
    await flush();
    expect(r.switches).toEqual([]);
  });

  it("flow without a language uses the project voice as the start voice", async () => {
    let detected: string | undefined;
    const applied = { v: undefined as string | undefined };
    const d = afterListen("es", { language: undefined });
    delete d.language;
    const r = await run(d, {
      getLanguage: () => detected,
      voiceLanguageSwitchAvailable: true,
      applied,
      projectVoice: "en",
    });
    detected = "es";
    await r.s.onUserText("hola");
    await flush();
    expect(r.switches).toEqual(["es", "en"]);
  });
});

describe("effects-node setLanguage", () => {
  const make = (over: Record<string, unknown>) => {
    const log = vi.fn();
    const impl = vi.fn();
    const fx = createNodeEffects({
      sessionId: "s1",
      env: {},
      providerFor: () => ({}) as never,
      log,
      setVoiceLanguageImpl: impl as never,
      ...over,
    });
    return { fx, log, impl };
  };
  const sig = new AbortController().signal;

  it("effects-node setLanguage: no voice switch skips", async () => {
    const { fx, log, impl } = make({ voiceLanguageSwitchAvailable: false });
    await expect(fx.setLanguage!("es", sig)).resolves.toEqual({
      ok: true,
      switched: false,
    });
    expect(log).toHaveBeenCalledWith(
      "info",
      "language_switch_skipped",
      { language: "es" },
      "s1",
    );
    expect(impl).not.toHaveBeenCalled();
  });

  it("effects-node setLanguage: calls setVoiceLanguage with scope both", async () => {
    const { fx, impl } = make({ voiceLanguageSwitchAvailable: true });
    impl.mockResolvedValue({ ok: true, requestId: "r" });
    await expect(fx.setLanguage!("es", sig)).resolves.toEqual({
      ok: true,
      switched: true,
    });
    expect(impl).toHaveBeenCalledWith("s1", { language: "es", scope: "both" });
  });

  it("effects-node setLanguage: maps failure", async () => {
    const { fx, impl } = make({ voiceLanguageSwitchAvailable: true });
    impl.mockResolvedValueOnce({
      ok: false,
      reason: "invalid_request",
      requestId: "r",
    });
    await expect(fx.setLanguage!("es", sig)).resolves.toEqual({
      ok: false,
      message: "invalid_request",
    });
    impl.mockResolvedValueOnce({
      ok: false,
      reason: "invalid_request",
      message: "m",
      requestId: "r",
    });
    await expect(fx.setLanguage!("es", sig)).resolves.toEqual({
      ok: false,
      message: "m",
    });
  });
});

describe("classify language", () => {
  const paths = [{ id: "a", examples: ["alpha"] }];
  async function systemFor(language?: string): Promise<string> {
    let system = "";
    const provider: any = {
      stream: async function* (req: any) {
        system = req.system;
        yield {
          type: "done",
          text: "",
          toolCalls: [{ name: "choose_path", input: { path: "a" } }],
        };
      },
    };
    await createClassifier(provider)(
      {
        model: model as any,
        input: "x",
        paths,
        timeoutMs: 1000,
        ...(language ? { language } : {}),
      },
      new AbortController().signal,
    );
    return system;
  }

  it("classify prefixes the caller language", async () => {
    const plain = buildClassifyCall(paths, "x", undefined).system;
    expect(await systemFor()).toBe(plain);
    expect(await systemFor("es")).toBe(
      `The caller speaks Spanish; the examples may be in another language.\n\n${plain}`,
    );
  });
});
