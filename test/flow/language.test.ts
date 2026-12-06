import { describe, expect, it } from "vitest";
import {
  compileFlow,
  FlowSession,
  validateFlow,
} from "../../src/flow/core/index.js";
import type { FlowLlmCall } from "../../src/flow/core/index.js";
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
  const s = new FlowSession(compileFlow(d), effects, {
    sessionId: "s1",
    channel: "voice",
    ...(o.language ? { language: o.language } : {}),
  });
  await s.start();
  await flush();
  return { h, s, switches, order, flowErrors, llmCalls };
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
    expect(r.h.traces.some((e) => e.language?.to === "es")).toBe(true);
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
              speak: false,
              tools: "none",
              next: "back",
            },
            { id: "back", type: "exit" },
          ],
        },
      },
    });
    const r = await run(d, { language: "en" });
    expect(r.llmCalls[0]!.language).toBe("es");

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
});
