import { describe, expect, it } from "vitest";
import {
  compileFlow,
  FlowSession,
  validateFlow,
  type FlowEffects,
} from "../../src/flow/core/index.js";
import { flush, makeHarness } from "./harness.js";

const model = { provider: "openrouter", model: "m", apiKeySecret: "AGENT_K" };

function doc(nodes: any[]): any {
  return {
    version: 1,
    start: nodes[0].id,
    models: { default: model },
    nodes,
  };
}

type Speak = Parameters<FlowEffects["speak"]>[1] & { text: string };

async function run(
  nodes: any[],
  opts: {
    clientLanguage?: (c: string) => string | undefined;
    input?: { text: string; clientId?: string };
  } = {},
) {
  const h = makeHarness();
  const speaks: Speak[] = [];
  const fx: FlowEffects = {
    ...h.effects,
    speak(text, o) {
      speaks.push({ text, ...o });
      return h.effects.speak(text, o);
    },
    ...(opts.clientLanguage ? { clientLanguage: opts.clientLanguage } : {}),
  };
  const s = new FlowSession(compileFlow(doc(nodes)), fx, {
    sessionId: "s1",
    channel: "voice",
    language: "en",
  });
  await s.start();
  await flush();
  if (opts.input) {
    await s.onUserText(opts.input.text, {
      source: "voice",
      ...(opts.input.clientId ? { clientId: opts.input.clientId } : {}),
    });
    await flush();
  }
  return speaks;
}

const listenThenSpeak = (speak: Record<string, unknown>) => [
  { id: "ask", type: "listen", next: "say", onNoInput: "fin" },
  {
    id: "say",
    type: "speak",
    text: "Hello",
    translations: { de: "Hallo", fr: "Bonjour" },
    next: "fin",
    ...speak,
  },
  { id: "fin", type: "end", reason: "ok" },
];

const langs = (c: string) =>
  c === "c2" ? "de" : c === "c3" ? "fr" : undefined;

describe("flow speak per caller", () => {
  it("defaults to the participant whose input the flow handles", async () => {
    const speaks = await run(listenThenSpeak({}), {
      input: { text: "hi", clientId: "c2" },
    });
    expect(speaks[0]).toMatchObject({ text: "Hello", clientId: "c2" });
    expect(speaks[0]).not.toHaveProperty("audience");
  });

  it("sends no clientId when no input named one", async () => {
    const speaks = await run(listenThenSpeak({}), { input: { text: "hi" } });
    expect(speaks[0]).not.toHaveProperty("clientId");
  });

  it("a literal client wins over the input's participant and the audience goes through", async () => {
    const speaks = await run(
      listenThenSpeak({ client: "c9", audience: "target" }),
      { input: { text: "hi", clientId: "c2" } },
    );
    expect(speaks[0]).toMatchObject({ clientId: "c9", audience: "target" });
  });

  it("translations follow the input participant's language", async () => {
    const speaks = await run(listenThenSpeak({}), {
      clientLanguage: langs,
      input: { text: "hi", clientId: "c2" },
    });
    expect(speaks[0]!.text).toBe("Hallo");
  });

  it("translations follow the target client's language, not the speaker's", async () => {
    const speaks = await run(listenThenSpeak({ client: "c3" }), {
      clientLanguage: langs,
      input: { text: "hi", clientId: "c2" },
    });
    expect(speaks[0]!.text).toBe("Bonjour");
  });

  it("falls back to the flow language when the client has none", async () => {
    const speaks = await run(listenThenSpeak({}), {
      clientLanguage: () => undefined,
      input: { text: "hi", clientId: "c2" },
    });
    expect(speaks[0]!.text).toBe("Hello");
  });
});

describe("flow speak validation", () => {
  const speakDoc = (extra: Record<string, unknown>) =>
    doc([
      { id: "say", type: "speak", text: "x", next: "fin", ...extra },
      { id: "fin", type: "end", reason: "ok" },
    ]);

  it("accepts client (literal and template) and audience", () => {
    expect(
      validateFlow(speakDoc({ client: "c1", audience: "target" })).ok,
    ).toBe(true);
    expect(validateFlow(speakDoc({ client: "{{last.transcript}}" })).ok).toBe(
      true,
    );
  });

  it("rejects an audience outside all/target", () => {
    expect(validateFlow(speakDoc({ audience: "some" })).ok).toBe(false);
  });

  it("checks the client template's variables", () => {
    const r = validateFlow(speakDoc({ client: "{{last.nope}}" }));
    expect(r.errors.map((e) => e.code)).toContain("FLOW_UNKNOWN_VARIABLE");
    expect(r.errors.find((e) => e.path.endsWith("/client"))).toBeTruthy();
  });
});
