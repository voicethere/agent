import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { recordReply } from "../../src/index.js";
import { createNodeEffects } from "../../src/flow/effects-node.js";
import { createFlowAgent } from "../../src/flow/create-flow-agent.js";
import { openai } from "../../src/llm/openai.js";
import {
  SESSION_START_INIT_DELAY_ENABLED_ENV,
  defineAgent,
  resetAgentIpcStateForTests,
} from "../../src/runtime.js";
import { installProcessMessageCapture } from "../helpers/process-mock.js";
import { baseFlow } from "./fixtures.js";

type Msg = Record<string, unknown>;
type Capture = ReturnType<typeof installProcessMessageCapture>;

const SESSION = "peer-1";

function flowDoc(): any {
  return {
    version: 1,
    start: "greet",
    models: {
      default: {
        provider: "openrouter",
        model: "amazon/nova-micro-v1",
        apiKeySecret: "AGENT_K",
      },
    },
    nodes: [
      {
        id: "greet",
        type: "speak",
        text: "Hello, billing or support?",
        next: "ask",
      },
      { id: "ask", type: "listen", next: "topic", onNoInput: "ask" },
      {
        id: "topic",
        type: "route",
        paths: [
          {
            id: "billing",
            examples: ["why was I charged twice"],
            keywords: ["refund"],
            next: "bill",
          },
          {
            id: "support",
            examples: ["my app is broken"],
            keywords: ["broken"],
            next: "supp",
          },
        ],
        onNone: "again",
        onError: "again",
      },
      { id: "again", type: "speak", text: "Sorry?", next: "ask" },
      { id: "bill", type: "speak", text: "Billing it is.", next: "bye" },
      { id: "supp", type: "speak", text: "Support it is.", next: "bye" },
      { id: "bye", type: "end", reason: "done" },
    ],
  };
}

const fakeProvider = {
  id: "openai" as const,
  stream() {
    throw new Error("the classifier must not run for a rule hit");
  },
};

describe("createFlowAgent", () => {
  let capture: Capture;

  beforeEach(() => {
    resetAgentIpcStateForTests();
    process.env[SESSION_START_INIT_DELAY_ENABLED_ENV] = "false";
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    capture = installProcessMessageCapture();
  });

  afterEach(async () => {
    capture.emit({ type: "session_end", sessionId: SESSION });
    // let cancelled speaks settle and log before process.send is restored
    await new Promise((r) => setTimeout(r, 50));
    capture.restore();
    resetAgentIpcStateForTests();
    delete process.env[SESSION_START_INIT_DELAY_ENABLED_ENV];
    delete process.env.__CHILD_BUNDLE_PATH__;
  });

  const sent = (type?: string): Msg[] => {
    const all = capture.send.mock.calls.map((c) => c[0] as Msg);
    return type ? all.filter((m) => m.type === type) : all;
  };

  function boot(doc: unknown = flowDoc(), record = false) {
    const handlers = createFlowAgent({
      flow: doc,
      provider: fakeProvider,
      env: () => ({}),
    });
    defineAgent(handlers);
    capture.emit({
      type: "session_start",
      sessionId: SESSION,
      env: { SESSION_ID: SESSION },
      speakControlAvailable: true,
      ...(record ? { chatReplyRecordAvailable: true } : {}),
    });
    return handlers;
  }
  const say = (text: string) =>
    capture.emit({
      type: "speech_event",
      sessionId: SESSION,
      event: { type: "user_speech_final", text, utteranceId: "u1" },
    });
  const played = (requestId: unknown) =>
    capture.emit({
      type: "speak_result",
      sessionId: SESSION,
      requestId,
      status: "played",
      playedMs: 100,
    });

  function langDoc(): any {
    const d = flowDoc();
    return {
      ...d,
      language: "en",
      variables: { lang: { type: "string", default: "fr" } },
      start: "c1",
      nodes: [
        { id: "c1", type: "subflow", flow: "say", language: "es", next: "c2" },
        {
          id: "c2",
          type: "loop",
          flow: "say",
          times: 2,
          language: "es",
          next: "c3",
        },
        {
          id: "c3",
          type: "subflow",
          flow: "say",
          language: "{{lang}}",
          next: "fin",
        },
        { id: "fin", type: "end", reason: "done" },
      ],
      subflows: { say: { start: "x", nodes: [{ id: "x", type: "exit" }] } },
    };
  }

  function bootLang(available: boolean, mocks?: unknown) {
    defineAgent(
      createFlowAgent({
        flow: langDoc(),
        ...(mocks ? { mocks } : { provider: fakeProvider }),
        env: () => ({}),
      }),
    );
    capture.emit({
      type: "session_start",
      sessionId: SESSION,
      env: { SESSION_ID: SESSION },
      speakControlAvailable: true,
      voiceLanguageSwitchAvailable: available,
    });
  }

  it("warms literal call languages at session start", async () => {
    bootLang(true);
    await vi.waitFor(() =>
      expect(sent("voice_language_prepare")).toHaveLength(1),
    );
    expect(sent("voice_language_prepare")[0]).toMatchObject({
      sessionId: SESSION,
      options: { language: "es" },
    });
    capture.emit({
      type: "voice_language_prepare_result",
      sessionId: SESSION,
      requestId: sent("voice_language_prepare")[0]!.requestId,
      ok: true,
      ready: true,
      reason: "ready",
      language: "es",
    });
    await vi.waitFor(() => expect(sent("session_start_ack")).toHaveLength(1));
    expect(sent("voice_language_prepare")).toHaveLength(1);
  });

  it("does not warm languages without the voice switch", async () => {
    bootLang(false);
    await vi.waitFor(() => expect(sent("session_start_ack")).toHaveLength(1));
    expect(sent("voice_language_prepare")).toHaveLength(0);
  });

  it("does not warm languages with mocks", async () => {
    bootLang(true, { version: 1, nodes: {} });
    await vi.waitFor(() => expect(sent("session_start_ack")).toHaveLength(1));
    expect(sent("voice_language_prepare")).toHaveLength(0);
  });

  it("the session_start_ack of a flow agent carries flow: true", async () => {
    boot();
    await vi.waitFor(() => expect(sent("session_start_ack")).toHaveLength(1));
    expect(sent("session_start_ack")[0]).toMatchObject({
      sessionId: SESSION,
      flow: true,
    });
  });

  it("the session_start_ack of a non-flow agent has no flow field", async () => {
    defineAgent({});
    capture.emit({
      type: "session_start",
      sessionId: SESSION,
      env: { SESSION_ID: SESSION },
    });
    await vi.waitFor(() => expect(sent("session_start_ack")).toHaveLength(1));
    expect(sent("session_start_ack")[0]).not.toHaveProperty("flow");
  });

  it("flow effects send a typed flow_error IPC message with codes only", () => {
    const fx = createNodeEffects({
      sessionId: SESSION,
      env: {},
      providerFor: () => fakeProvider as never,
    });
    fx.flowError?.({
      nodeId: "sub/call",
      flow: "sub",
      code: "HTTP_TIMEOUT",
      handled: false,
    });
    expect(sent("flow_error")).toEqual([
      {
        type: "flow_error",
        sessionId: SESSION,
        nodeId: "sub/call",
        flow: "sub",
        code: "HTTP_TIMEOUT",
        handled: false,
      },
    ]);
  });

  it("flow_error IPC sends only engine codes", () => {
    const fx = createNodeEffects({
      sessionId: SESSION,
      env: {},
      providerFor: () => fakeProvider as never,
    });
    const cases: [string, string][] = [
      ["john@x.com", "EXTERNAL"],
      ["rate_limit_exceeded", "EXTERNAL"],
      ["SECRET_VALUE", "EXTERNAL"],
      ["a".repeat(65), "EXTERNAL"],
      ["TOOL_CUSTOMER_X", "EXTERNAL"],
      ["LLM_JOHN_SMITH", "EXTERNAL"],
      ["HTTP_099", "EXTERNAL"],
      ["LLM_TIMEOUT", "LLM_TIMEOUT"],
      ["HTTP_503", "HTTP_503"],
      ["FLOW_LOOP_CAPPED", "EXTERNAL"],
    ];
    for (const [code] of cases)
      fx.flowError?.({ nodeId: "n", code, handled: true });
    expect(sent("flow_error").map((m) => m.code)).toEqual(
      cases.map(([, out]) => out),
    );
  });

  it("package entry exports recordReply", () => {
    expect(recordReply("unknown-session", "hi")).toBe(false);
    expect(sent("record_reply")).toHaveLength(0);
  });

  it("an invalid flow throws FLOW_INVALID with the first issues", () => {
    const bad = baseFlow();
    bad.nodes[0].next = "ghost";
    let caught: any;
    try {
      createFlowAgent({ flow: bad, provider: fakeProvider });
    } catch (e) {
      caught = e;
    }
    expect(caught.code).toBe("FLOW_INVALID");
    expect(caught.message).toContain("ghost");
  });

  it("an unregistered provider names the import to add", () => {
    let caught: any;
    try {
      createFlowAgent({ flow: flowDoc(), providers: [] });
    } catch (e) {
      caught = e;
    }
    expect(caught.code).toBe("FLOW_INVALID");
    expect(caught.message).toContain("@voicethere/agent/llm/openai");
    expect(() =>
      createFlowAgent({ flow: flowDoc(), providers: [openai] }),
    ).not.toThrow();
  });

  it("onAgentStart throws LLM_API_KEY_MISSING naming the variable when the key is unset", () => {
    const handlers = createFlowAgent({
      flow: flowDoc(),
      providers: [openai],
      env: () => ({}),
    });
    let caught: any;
    try {
      handlers.onAgentStart!({} as any);
    } catch (e) {
      caught = e;
    }
    expect(caught.code).toBe("LLM_API_KEY_MISSING");
    expect(caught.message).toContain("AGENT_K");
  });

  it("with an injected provider and no key onAgentStart starts fine", () => {
    const handlers = createFlowAgent({
      flow: flowDoc(),
      provider: fakeProvider,
      env: () => ({}),
    });
    expect(() => handlers.onAgentStart!({} as any)).not.toThrow();
  });

  it("with the key set onAgentStart starts fine", () => {
    const handlers = createFlowAgent({
      flow: flowDoc(),
      providers: [openai],
      env: () => ({ AGENT_K: "k" }),
    });
    expect(() => handlers.onAgentStart!({} as any)).not.toThrow();
  });

  it("a sip session_start through defineAgent starts the voice flow", async () => {
    defineAgent(
      createFlowAgent({
        flow: flowDoc(),
        provider: fakeProvider,
        env: () => ({}),
      }),
    );
    capture.emit({
      type: "session_start",
      sessionId: SESSION,
      env: { SESSION_ID: SESSION },
      transport: "sip",
      speakControlAvailable: true,
    });
    await vi.waitFor(() => expect(sent("speak")).toHaveLength(1));
    expect(sent("speak")[0]!.text).toBe("Hello, billing or support?");
  });

  it("session start returns before the greeting finishes playing", async () => {
    boot();
    await vi.waitFor(() => expect(sent("session_start_ack")).toHaveLength(1));
    expect(sent("speak").map((m) => m.text)).toEqual([
      "Hello, billing or support?",
    ]);
    // no speak_result was sent: the greeting is still pending
    expect(sent("speak")).toHaveLength(1);
  });

  it("handlers return without a promise even when speech never completes", () => {
    const handlers = createFlowAgent({
      flow: flowDoc(),
      provider: fakeProvider,
      env: () => ({}),
      effectsFactory: () => ({
        speak: () => ({ done: new Promise(() => {}), cancel() {} }),
        http: () => new Promise(() => {}),
        tool: () => new Promise(() => {}),
        llm: () => (async function* () {})(),
        classify: () => new Promise(() => {}),
        end() {},
        trace() {},
        clock: {
          now: () => Date.now(),
          setTimeout: (fn, ms) => {
            const t = setTimeout(fn, ms);
            return () => clearTimeout(t);
          },
        },
      }),
    });
    const ctx = { sessionId: "direct-1" } as any;
    expect(handlers.onSessionStart!(ctx)).toBeUndefined();
    expect(
      handlers.onUserSpeechFinal!({ sessionId: "direct-1", text: "refund" }),
    ).toBeUndefined();
    expect(
      handlers.onDataChannelMessage!({
        sessionId: "direct-1",
        message: { type: "chat", text: "refund" },
      } as any),
    ).toBeUndefined();
    handlers.onSessionEnd!({ sessionId: "direct-1" });
  });

  it("a voice call: greeting, keyword route, reply; flow logs carry no transcript", async () => {
    boot();
    await vi.waitFor(() => expect(sent("speak")).toHaveLength(1));
    played(sent("speak")[0]!.requestId);
    await vi.waitFor(() =>
      expect(
        sent("log").some(
          (m) =>
            m.message === "flow_step" &&
            (m.fields as Msg).nodeId === "ask" &&
            (m.fields as Msg).phase === "enter",
        ),
      ).toBe(true),
    );
    say("I would like a refund please");
    await vi.waitFor(() => expect(sent("speak")).toHaveLength(2));
    expect(sent("speak")[1]!.text).toBe("Billing it is.");

    const lines = sent("log").filter(
      (m) => m.message === "flow_step" || m.message === "flow_route",
    );
    expect(lines.length).toBeGreaterThan(4);
    const text = JSON.stringify(lines);
    expect(text).not.toContain("refund please");
    expect(text).not.toContain("I would like");
    const route = lines.find((m) => m.message === "flow_route")!;
    expect(route.fields).toMatchObject({
      nodeId: "topic",
      path: "billing",
      via: "rule",
    });
    const names = lines
      .filter(
        (m) =>
          (m.fields as Msg).nodeId === "ask" && (m.fields as Msg).varsChanged,
      )
      .flatMap((m) => (m.fields as Msg).varsChanged as string[]);
    expect(names).toContain("last.transcript");
  });

  it("a chat message is answered over the data channel", async () => {
    boot();
    await vi.waitFor(() => expect(sent("speak")).toHaveLength(1));
    played(sent("speak")[0]!.requestId);
    await vi.waitFor(() =>
      expect(
        sent("log").some(
          (m) =>
            m.message === "flow_step" &&
            (m.fields as Msg).nodeId === "ask" &&
            (m.fields as Msg).phase === "enter",
        ),
      ).toBe(true),
    );
    capture.emit({
      type: "data_channel_message",
      sessionId: SESSION,
      payload: JSON.stringify({ type: "chat", text: "my app is broken" }),
    });
    await vi.waitFor(() =>
      expect(
        sent("send_to_client").map((m) => (m.payload as Msg).type),
      ).toContain("chat_reply"),
    );
    const reply = sent("send_to_client")
      .map((m) => m.payload as Msg)
      .find((p) => p.type === "chat_reply")!;
    expect(reply.text).toBe("Support it is.");
  });

  it("chat reply with chatReplyRecordAvailable sends chat_reply + record_reply (turnId) and no speak", async () => {
    boot(flowDoc(), true);
    await vi.waitFor(() => expect(sent("speak")).toHaveLength(1));
    played(sent("speak")[0]!.requestId);
    await vi.waitFor(() =>
      expect(
        sent("log").some(
          (m) =>
            m.message === "flow_step" &&
            (m.fields as Msg).nodeId === "ask" &&
            (m.fields as Msg).phase === "enter",
        ),
      ).toBe(true),
    );
    capture.emit({
      type: "data_channel_message",
      sessionId: SESSION,
      payload: JSON.stringify({ type: "chat", text: "my app is broken" }),
    });
    await vi.waitFor(() => expect(sent("record_reply")).toHaveLength(1));
    const rec = sent("record_reply")[0]!;
    expect(rec.text).toBe("Support it is.");
    expect(rec.sessionId).toBe(SESSION);
    expect(String(rec.turnId).startsWith(`${SESSION}:`)).toBe(true);
    expect(
      sent("send_to_client").some(
        (m) => (m.payload as Msg).type === "chat_reply",
      ),
    ).toBe(true);
    // only the greeting was spoken
    expect(sent("speak")).toHaveLength(1);
  });

  it("chat reply without the capability falls back to speak with turnId and no record_reply", async () => {
    boot();
    await vi.waitFor(() => expect(sent("speak")).toHaveLength(1));
    played(sent("speak")[0]!.requestId);
    await vi.waitFor(() =>
      expect(
        sent("log").some(
          (m) =>
            m.message === "flow_step" &&
            (m.fields as Msg).nodeId === "ask" &&
            (m.fields as Msg).phase === "enter",
        ),
      ).toBe(true),
    );
    capture.emit({
      type: "data_channel_message",
      sessionId: SESSION,
      payload: JSON.stringify({ type: "chat", text: "my app is broken" }),
    });
    await vi.waitFor(() => expect(sent("speak")).toHaveLength(2));
    expect(String(sent("speak")[1]!.turnId).startsWith(`${SESSION}:`)).toBe(
      true,
    );
    expect(sent("record_reply")).toHaveLength(0);
  });

  it("a chat reply is also sent as a speak request, so the runner records the agent row", async () => {
    boot();
    await vi.waitFor(() => expect(sent("speak")).toHaveLength(1));
    played(sent("speak")[0]!.requestId);
    await vi.waitFor(() =>
      expect(
        sent("log").some(
          (m) =>
            m.message === "flow_step" &&
            (m.fields as Msg).nodeId === "ask" &&
            (m.fields as Msg).phase === "enter",
        ),
      ).toBe(true),
    );
    capture.emit({
      type: "data_channel_message",
      sessionId: SESSION,
      payload: JSON.stringify({ type: "chat", text: "my app is broken" }),
    });
    await vi.waitFor(() => expect(sent("speak")).toHaveLength(2));
    const replySpeak = sent("speak")[1]!;
    expect(replySpeak.text).toBe("Support it is.");
    expect(String(replySpeak.turnId).startsWith(`${SESSION}:`)).toBe(true);
    const order = sent()
      .filter(
        (m) =>
          m.type === "speak" ||
          (m.type === "send_to_client" &&
            (m.payload as Msg).type === "chat_reply"),
      )
      .map((m) => m.type);
    expect(order).toEqual(["speak", "send_to_client", "speak"]);
  });

  describe("via", () => {
    const viaDoc = () => ({
      version: 1,
      start: "hi",
      models: flowDoc().models,
      nodes: [
        { id: "hi", type: "speak", text: "via=[{{session.via}}]", next: "bye" },
        { id: "bye", type: "end", reason: "done" },
      ],
    });
    function bootVia(extra: Msg) {
      defineAgent(
        createFlowAgent({
          flow: viaDoc(),
          provider: fakeProvider,
          env: () => ({}),
        }),
      );
      capture.emit({
        type: "session_start",
        sessionId: SESSION,
        env: { SESSION_ID: SESSION },
        speakControlAvailable: true,
        ...extra,
      });
    }

    it("a voice start with via fills session.via", async () => {
      bootVia({ via: "telegram_miniapp" });
      await vi.waitFor(() => expect(sent("speak")).toHaveLength(1));
      expect(sent("speak")[0]!.text).toBe("via=[telegram_miniapp]");
    });

    it("a voice start without via leaves session.via empty", async () => {
      bootVia({});
      await vi.waitFor(() => expect(sent("speak")).toHaveLength(1));
      expect(sent("speak")[0]!.text).toBe("via=[]");
    });

    it("a whatsapp messaging start ignores via", async () => {
      bootVia({ channel: "whatsapp", via: "telegram_miniapp" });
      await vi.waitFor(() => expect(sent("session_start_ack")).toHaveLength(1));
      expect(sent("speak")).toHaveLength(0);
    });
  });
});
