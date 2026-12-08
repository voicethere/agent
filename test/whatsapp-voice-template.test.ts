import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  compileFlow,
  FlowSession,
  validateFlow,
  type FlowEffects,
  type FlowLlmEvent,
} from "../src/flow/core/index.js";
import { AGENT_TEMPLATES } from "../src/templates/registry.js";
import { makeHarness } from "./flow/harness.js";

const dir = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "templates",
  "whatsapp-voice-or-text",
);
const raw = JSON.parse(readFileSync(join(dir, "voicethere.flow.json"), "utf8"));

interface Sent {
  kind: string;
  args: unknown[];
}

function make(over: Partial<FlowEffects> = {}) {
  const h = makeHarness();
  const sent: Sent[] = [];
  const rec =
    (kind: string) =>
    async (...args: unknown[]) => {
      sent.push({ kind, args });
    };
  const llmCalls: unknown[] = [];
  const effects: FlowEffects = {
    ...h.effects,
    sendText: rec("text"),
    sendVoice: rec("voice"),
    reply: rec("reply"),
    sendButtons: rec("buttons"),
    llm: (req) => {
      llmCalls.push(req);
      return (async function* (): AsyncIterable<FlowLlmEvent> {
        yield { type: "done", text: "Paris is the capital." } as FlowLlmEvent;
      })();
    },
    ...over,
  };
  const s = new FlowSession(compileFlow(raw), effects, {
    sessionId: "s1",
    channel: "whatsapp",
  });
  return { h, sent, llmCalls, s };
}

const tap = (id: string) => ({
  source: "whatsapp" as const,
  messageType: "interactive" as const,
  buttonId: id,
});
const text = { source: "whatsapp" as const, messageType: "text" as const };

describe("whatsapp-voice-or-text template", () => {
  it("validates with no errors and no warnings", () => {
    const v = validateFlow(raw);
    expect(v.errors).toEqual([]);
    expect(v.warnings).toEqual([]);
  });

  it("is registered with a flow and an entry", () => {
    const t = AGENT_TEMPLATES.find((x) => x.id === "whatsapp-voice-or-text");
    expect(t?.sourceFiles).toContain(
      "whatsapp-voice-or-text/voicethere.flow.json",
    );
  });

  it("greets, then asks voice or text with two buttons", async () => {
    const { sent, s } = make();
    await s.start();
    expect(sent.map((x) => x.kind)).toEqual(["text", "buttons"]);
    expect(sent[0]!.args[0]).toBe("Hi! I can answer your questions here.");
    expect(sent[1]!.args[0]).toBe(
      "Would you like replies as voice messages or text?",
    );
    expect(sent[1]!.args[1]).toEqual([
      { id: "voice", title: "Voice" },
      { id: "text", title: "Text" },
    ]);
  });

  it("voice tap stores voice, then an answer is sent with mode voice", async () => {
    const { sent, llmCalls, s } = make();
    await s.start();
    await s.onUserText("", tap("voice"));
    expect(s.variables["preferred_reply"]).toBe("voice");
    await s.onUserText("capital of France?", text);
    expect(llmCalls).toHaveLength(1);
    const reply = sent.filter((x) => x.kind === "reply");
    expect(reply).toHaveLength(1);
    expect(reply[0]!.args.slice(0, 2)).toEqual([
      "Paris is the capital.",
      "voice",
    ]);
  });

  it("text tap stores text, then an answer is sent with mode text", async () => {
    const { sent, s } = make();
    await s.start();
    await s.onUserText("", tap("text"));
    expect(s.variables["preferred_reply"]).toBe("text");
    await s.onUserText("capital of France?", text);
    const reply = sent.filter((x) => x.kind === "reply");
    expect(reply[0]!.args.slice(0, 2)).toEqual([
      "Paris is the capital.",
      "text",
    ]);
  });

  it("the loop answers a second question too", async () => {
    const { sent, llmCalls, s } = make();
    await s.start();
    await s.onUserText("", tap("voice"));
    await s.onUserText("one", text);
    await s.onUserText("two", text);
    expect(llmCalls).toHaveLength(2);
    expect(sent.filter((x) => x.kind === "reply")).toHaveLength(2);
  });

  it("free text at the buttons defaults to text and is answered", async () => {
    const { sent, llmCalls, s } = make();
    await s.start();
    await s.onUserText("what is the capital of France?", text);
    expect(s.variables["preferred_reply"]).toBe("text");
    expect(llmCalls).toHaveLength(1);
    const reply = sent.filter((x) => x.kind === "reply");
    expect(reply[0]!.args.slice(0, 2)).toEqual([
      "Paris is the capital.",
      "text",
    ]);
  });

  it("no answer at the buttons defaults to text and keeps listening", async () => {
    const { h, sent, llmCalls, s } = make();
    await s.start();
    h.advance(30 * 60_000 + 1000);
    await new Promise((r) => setImmediate(r));
    expect(s.variables["preferred_reply"]).toBe("text");
    expect(s.snapshot().nodeId).toBe("listen");
    expect(llmCalls).toHaveLength(0);
    await s.onUserText("hello", text);
    expect(sent.filter((x) => x.kind === "reply")).toHaveLength(1);
  });

  it.each([
    "MSG_VOICE_NOT_AVAILABLE",
    "MSG_VOICE_RATE_LIMITED",
    "MSG_MEDIA_UPLOAD_FAILED",
    "MSG_INVALID_MESSAGE",
  ])(
    "a voice reply that failed with %s is sent as text and keeps the raw code",
    async (code) => {
      const err = Object.assign(new Error("x"), { code });
      const { sent, s } = make({
        reply: async () => {
          throw err;
        },
      });
      await s.start();
      await s.onUserText("", tap("voice"));
      await s.onUserText("hi", text);
      expect(s.variables["lastError.code"]).toBe(code);
      expect(s.variables["lastError.node"]).toBe("reply");
      expect(sent.at(-1)).toMatchObject({ kind: "text" });
      expect(sent.at(-1)!.args[0]).toBe("Paris is the capital.");
      expect(s.snapshot().nodeId).toBe("listen");
    },
  );

  it("a timed-out voice reply is not resent as text", async () => {
    let fail = true;
    let replyCalls = 0;
    const { sent, s } = make({
      reply: async () => {
        replyCalls++;
        if (fail)
          throw Object.assign(new Error("x"), { code: "MSG_SEND_TIMEOUT" });
      },
    });
    await s.start();
    await s.onUserText("", tap("voice"));
    const before = sent.length;
    await s.onUserText("hi", text);
    expect(replyCalls).toBe(1);
    expect(sent.slice(before).filter((x) => x.kind === "text")).toEqual([]);
    expect(s.snapshot().nodeId).toBe("listen");
    fail = false;
    await s.onUserText("hi", text);
    expect(replyCalls).toBe(2);
    expect(sent.slice(before).filter((x) => x.kind === "text")).toEqual([]);
  });

  it("a failed text-mode reply is not resent", async () => {
    const { sent, s } = make({
      reply: async () => {
        throw Object.assign(new Error("x"), { code: "MSG_WINDOW_CLOSED" });
      },
    });
    await s.start();
    await s.onUserText("", tap("text"));
    const before = sent.length;
    await s.onUserText("hi", text);
    expect(sent.slice(before).filter((x) => x.kind === "text")).toEqual([]);
    expect(s.snapshot().nodeId).toBe("listen");
  });
});
