import { describe, expect, it } from "vitest";
import {
  compileFlow,
  FLOW_NODE_CHANNEL_SUPPORT,
  FlowSession,
  nodeSupportsChannel,
  validateFlow,
  type FlowChannel,
  type FlowEffects,
  type FlowNodeType,
} from "../../src/flow/core/index.js";
import { makeHarness } from "./harness.js";

const model = { provider: "openrouter", model: "m", apiKeySecret: "AGENT_K" };

function doc(extra: Record<string, unknown>, nodes: any[]): any {
  return {
    version: 2,
    start: nodes[0].id,
    models: { default: model },
    nodes,
    ...extra,
  };
}

const end = (id: string, text?: string): any => ({
  id,
  type: "end",
  reason: "done",
  ...(text ? { text } : {}),
});
const codes = (r: { errors: { code: string }[] }) =>
  r.errors.map((e) => e.code);

describe("telegram: support matrix", () => {
  const supports = (t: FlowNodeType, c: FlowChannel) =>
    nodeSupportsChannel(t, c);

  it("every node type has a row", () => {
    expect(Object.keys(FLOW_NODE_CHANNEL_SUPPORT)).toContain("tg_call_button");
  });
  it("msg_send_text and msg_listen run on telegram", () => {
    expect(supports("msg_send_text", "telegram")).toBe(true);
    expect(supports("msg_listen", "telegram")).toBe(true);
  });
  it("tg_call_button runs only on telegram", () => {
    for (const c of ["voice", "chat", "whatsapp"] as const) {
      expect(supports("tg_call_button", c)).toBe(false);
    }
    expect(supports("tg_call_button", "telegram")).toBe(true);
  });
  it("speak does not run on telegram", () => {
    expect(supports("speak", "telegram")).toBe(false);
  });
});

describe("telegram: validator", () => {
  const tgFlow = (): any =>
    doc({ channels: ["voice"] }, [
      { id: "hello", type: "speak", text: "Hi", next: "bye" },
      { id: "tg", type: "channel_entry", channel: "telegram", next: "btn" },
      {
        id: "btn",
        type: "tg_call_button",
        text: "Call us",
        buttonLabel: "Call",
        next: "bye",
        onError: "bye",
      },
      end("bye"),
    ]);

  it("a telegram entry with a call button is valid", () => {
    expect(validateFlow(tgFlow()).errors).toEqual([]);
  });

  it("start channels with telegram plus a telegram entry is FLOW_CHANNEL_DUPLICATE", () => {
    const d = tgFlow();
    d.channels = ["voice", "chat", "telegram"];
    expect(codes(validateFlow(d))).toContain("FLOW_CHANNEL_DUPLICATE");
  });

  it("a tg_call_button reachable only from the voice start is FLOW_NODE_UNSUPPORTED_ON_CHANNEL", () => {
    const d = tgFlow();
    d.nodes[0].next = "btn";
    expect(validateFlow(d).errors).toContainEqual(
      expect.objectContaining({
        code: "FLOW_NODE_UNSUPPORTED_ON_CHANNEL",
        nodeId: "btn",
      }),
    );
  });

  it("llm speak on a telegram entry warns like WhatsApp", () => {
    const d = doc({ channels: ["voice"] }, [
      { id: "hello", type: "speak", text: "Hi", next: "bye" },
      { id: "tg", type: "channel_entry", channel: "telegram", next: "ask" },
      {
        id: "ask",
        type: "llm",
        instructions: "Answer",
        send: "conversation",
        speak: true,
        next: "bye",
        onError: "bye",
      },
      end("bye"),
    ]);
    expect(validateFlow(d).warnings.map((w) => w.code)).toContain(
      "FLOW_LLM_SPEAK_UNSERVED_ON_CHANNEL",
    );
  });

  it("buttonLabel and text limits", () => {
    const bad = (patch: Record<string, unknown>) => {
      const d = tgFlow();
      Object.assign(d.nodes[2], patch);
      return codes(validateFlow(d));
    };
    expect(bad({ buttonLabel: "" })).toContain("FLOW_SCHEMA");
    expect(bad({ buttonLabel: "x".repeat(65) })).toContain("FLOW_SCHEMA");
    expect(bad({ buttonLabel: "x".repeat(64) })).not.toContain("FLOW_SCHEMA");
    expect(bad({ text: "" })).toContain("FLOW_SCHEMA");
    expect(bad({ text: "x".repeat(4097) })).toContain("FLOW_SCHEMA");
    expect(bad({ text: "x".repeat(4096) })).not.toContain("FLOW_SCHEMA");
  });
});

describe("telegram: interpreter", () => {
  function make(
    channel: FlowChannel,
    d: any,
    over: Partial<FlowEffects> = {},
    via?: string,
  ) {
    const h = makeHarness();
    const sent: string[] = [];
    const buttons: { text: string; label: string; turnId: string }[] = [];
    const s = new FlowSession(
      compileFlow(d),
      {
        ...h.effects,
        sendText: async (t: string) => {
          sent.push(t);
        },
        sendCallButton: async (text, label, o) => {
          buttons.push({ text, label, turnId: o.turnId });
        },
        ...over,
      },
      { sessionId: "s1", channel, initialVars: { x: "you" }, via },
    );
    return { h, sent, buttons, s };
  }

  const flow = (): any =>
    doc({ channels: ["voice"] }, [
      { id: "hello", type: "speak", text: "Hi", next: "bye" },
      { id: "tg", type: "channel_entry", channel: "telegram", next: "btn" },
      {
        id: "btn",
        type: "tg_call_button",
        text: "Hi {{x}}",
        buttonLabel: "Call {{x}}",
        next: "bye",
        onError: "err",
      },
      end("bye", "Bye {{x}}"),
      { id: "err", type: "end", reason: "err" },
    ]);

  it("tg_call_button sends rendered text and label, then continues", async () => {
    const { h, sent, buttons, s } = make("telegram", flow());
    await s.start();
    expect(buttons).toEqual([
      { text: "Hi you", label: "Call you", turnId: expect.any(String) },
    ]);
    // continued to the end node, whose text goes through sendText
    expect(sent).toEqual(["Bye you"]);
    expect(h.ends).toEqual(["done"]);
  });

  it("a rejected call-button send takes onError with the error's code", async () => {
    const { h, s } = make("telegram", flow(), {
      sendCallButton: () =>
        Promise.reject(
          Object.assign(new Error("x"), { code: "MSG_INVALID_MESSAGE" }),
        ),
    });
    await s.start();
    expect(h.ends).toEqual(["err"]);
    expect(s.variables["lastError.code"]).toBe("MSG_INVALID_MESSAGE");
  });

  it("tg_call_button on a whatsapp session takes onError with FLOW_NODE_UNSUPPORTED_ON_CHANNEL", async () => {
    const d = flow();
    d.nodes.splice(2, 0, {
      id: "wa",
      type: "channel_entry",
      channel: "whatsapp",
      next: "btn",
    });
    const { h, buttons, s } = make("whatsapp", d);
    await s.start();
    expect(buttons).toEqual([]);
    expect(h.ends).toEqual(["err"]);
    expect(s.variables["lastError.code"]).toBe(
      "FLOW_NODE_UNSUPPORTED_ON_CHANNEL",
    );
  });

  it("tg_call_button on telegram without a sendCallButton effect fails the same way", async () => {
    const { h, buttons, s } = make("telegram", flow(), {
      sendCallButton: undefined,
    });
    await s.start();
    expect(buttons).toEqual([]);
    expect(h.ends).toEqual(["err"]);
    expect(s.variables["lastError.code"]).toBe(
      "FLOW_NODE_UNSUPPORTED_ON_CHANNEL",
    );
  });

  it("a telegram session at an end with text sends it through sendText", async () => {
    const d = doc({ channels: ["telegram"] }, [end("bye", "Bye {{x}}")]);
    const { h, sent, s } = make("telegram", d);
    await s.start();
    expect(sent).toEqual(["Bye you"]);
    expect(h.ends).toEqual(["done"]);
    expect(h.speaks).toEqual([]);
  });

  it("session.via renders telegram_miniapp when set and empty when not", async () => {
    const d = doc({ channels: ["voice"] }, [
      {
        id: "hello",
        type: "speak",
        text: "via=[{{session.via}}]",
        next: "bye",
      },
      end("bye"),
    ]);
    const a = make("voice", d, {}, "telegram_miniapp");
    await a.s.start();
    expect(a.h.speaks.map((x) => x.text)).toEqual(["via=[telegram_miniapp]"]);
    const b = make("voice", d);
    await b.s.start();
    expect(b.h.speaks.map((x) => x.text)).toEqual(["via=[]"]);
  });

  it("session.via survives snapshot and restore", async () => {
    const d = doc({ channels: ["voice"] }, [
      { id: "w", type: "listen", next: "hello", onNoInput: "bye" },
      {
        id: "hello",
        type: "speak",
        text: "via=[{{session.via}}]",
        next: "bye",
      },
      end("bye"),
    ]);
    const a = make("voice", d, {}, "telegram_miniapp");
    await a.s.start();
    const snap = a.s.snapshot();
    const b = make("voice", d, {}, "telegram_miniapp");
    await b.s.restore(snap);
    expect(b.s.variables["session.via"]).toBe("telegram_miniapp");
  });
});
