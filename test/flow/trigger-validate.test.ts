import { describe, expect, it } from "vitest";
import { validateFlow } from "../../src/flow/core/index.js";

const model = { provider: "openrouter", model: "m", apiKeySecret: "AGENT_K" };

const send = (id: string, next: string, text = "hi"): any => ({
  id,
  type: "msg_send_text",
  text,
  next,
  onError: "bye",
});
const tpl = (id: string, next: string): any => ({
  id,
  type: "wa_template",
  name: "welcome",
  language: "en",
  next,
  onError: "bye",
});
const buttons = (id: string, count: number, next: string): any => ({
  id,
  type: "msg_buttons",
  body: "Pick one",
  buttons: Array.from({ length: count }, (_, i) => ({
    id: `b${i}`,
    title: `B${i}`,
    next,
  })),
  onOther: next,
  onError: "bye",
});
const priv = (id: string, text: string, next: string): any => ({
  id,
  type: "msg_private_reply",
  text,
  next,
  onError: "bye",
});
const trigger = (
  id: string,
  name: string,
  next?: string,
  subflow?: string,
) => ({
  id,
  type: "trigger_entry",
  name,
  ...(subflow !== undefined ? { subflow } : { next }),
});
const bye = { id: "bye", type: "end", reason: "done" };

/** A flow that serves `channels`; the start node is a plain end, so only the trigger path is under test. */
function flow(
  channels: string[],
  nodes: any[],
  extra: Record<string, unknown> = {},
): any {
  return {
    version: 2,
    start: "bye",
    channels,
    models: { default: model },
    nodes: [bye, ...nodes],
    ...extra,
  };
}

const codes = (l: { code: string }[]) => l.map((i) => i.code);

describe("trigger_entry: channel rules behind the entry", () => {
  it("wa_template behind a trigger in a Telegram-only flow is an error", () => {
    const r = validateFlow(
      flow(["telegram"], [trigger("t", "go", "tpl"), tpl("tpl", "bye")]),
    );
    expect(r.errors).toEqual([
      expect.objectContaining({
        code: "FLOW_NODE_UNSUPPORTED_ON_CHANNEL",
        nodeId: "tpl",
      }),
    ]);
    expect(r.errors[0]!.message).toContain("go");
    expect(r.errors[0]!.message).toContain("telegram");
  });

  it("the same node in a WhatsApp + Telegram flow is a warning that names telegram", () => {
    const r = validateFlow(
      flow(
        ["whatsapp", "telegram"],
        [trigger("t", "go", "tpl"), tpl("tpl", "bye")],
      ),
    );
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([
      expect.objectContaining({
        code: "FLOW_TRIGGER_NODE_CHANNEL",
        nodeId: "tpl",
      }),
    ]);
    expect(r.warnings[0]!.message).toContain("telegram");
    expect(r.warnings[0]!.message).not.toContain("whatsapp");
  });

  it("msg_private_reply in a Telegram + Instagram flow is a warning naming telegram", () => {
    const r = validateFlow(
      flow(
        ["telegram", "instagram"],
        [trigger("t", "go", "pr"), priv("pr", "hello", "bye")],
      ),
    );
    expect(r.errors).toEqual([]);
    expect(codes(r.warnings)).toEqual(["FLOW_TRIGGER_NODE_CHANNEL"]);
    expect(r.warnings[0]!.message).toContain("telegram");
  });

  it("msg_private_reply in an Instagram-only flow reports nothing", () => {
    const r = validateFlow(
      flow(
        ["instagram"],
        [trigger("t", "go", "pr"), priv("pr", "hello", "bye")],
      ),
    );
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
  });

  it("a private reply over 1000 bytes is an error when Instagram is the only channel that sends it", () => {
    const r = validateFlow(
      flow(
        ["telegram", "instagram"],
        [trigger("t", "go", "pr"), priv("pr", "x".repeat(1001), "bye")],
      ),
    );
    expect(r.errors).toEqual([
      expect.objectContaining({
        code: "FLOW_SCHEMA",
        nodeId: "pr",
        path: expect.stringContaining("/text"),
      }),
    ]);
    expect(r.errors[0]!.message).toContain("instagram");
  });

  it("buttons with 5 options in a WhatsApp + Telegram flow are a warning", () => {
    const r = validateFlow(
      flow(
        ["whatsapp", "telegram"],
        [trigger("t", "go", "bt"), buttons("bt", 5, "bye")],
      ),
    );
    expect(r.errors).toEqual([]);
    expect(codes(r.warnings)).toEqual(["FLOW_TRIGGER_NODE_CHANNEL"]);
    expect(r.warnings[0]!.message).toContain("whatsapp");
  });

  it("buttons with 9 options in a WhatsApp + Telegram flow are an error (over the limit on every channel)", () => {
    const r = validateFlow(
      flow(
        ["whatsapp", "telegram"],
        [trigger("t", "go", "bt"), buttons("bt", 9, "bye")],
      ),
    );
    expect(codes(r.errors)).toEqual(["FLOW_SCHEMA"]);
    expect(r.errors[0]!.nodeId).toBe("bt");
  });

  it("reaches a node through a sub-flow entry", () => {
    const doc = flow(["telegram"], [trigger("t", "deep", undefined, "sub")], {
      subflows: {
        sub: {
          start: "s1",
          nodes: [tpl("s1", "s2"), { id: "s2", type: "exit" }],
        },
      },
    });
    // the sub-flow's template node has no onError target inside the sub-flow
    doc.subflows.sub.nodes[0].onError = "s2";
    const r = validateFlow(doc);
    expect(codes(r.errors)).toEqual(["FLOW_NODE_UNSUPPORTED_ON_CHANNEL"]);
    expect(r.errors[0]!.nodeId).toBe("t");
  });

  it("reaches a node through a call and a loop", () => {
    const doc = flow(
      ["telegram"],
      [
        trigger("t", "go", "lp"),
        { id: "lp", type: "loop", flow: "sub", times: 2, next: "bye" },
      ],
      {
        subflows: {
          sub: {
            start: "s1",
            nodes: [tpl("s1", "s2"), { id: "s2", type: "exit" }],
          },
        },
      },
    );
    doc.subflows.sub.nodes[0].onError = "s2";
    const r = validateFlow(doc);
    expect(codes(r.errors)).toEqual(["FLOW_NODE_UNSUPPORTED_ON_CHANNEL"]);
    expect(r.errors[0]!.nodeId).toBe("lp");
  });

  it("an entry that shares nodes with the start path reports one issue", () => {
    const doc = flow(
      ["telegram"],
      [trigger("t", "go", "tpl"), tpl("tpl", "bye")],
    );
    doc.start = "tpl";
    const r = validateFlow(doc);
    const hits = [...r.errors, ...r.warnings].filter((i) => i.nodeId === "tpl");
    expect(hits).toHaveLength(1);
    expect(hits[0]!.code).toBe("FLOW_NODE_UNSUPPORTED_ON_CHANNEL");
  });

  it("a voice-only flow reports only FLOW_TRIGGER_ENTRY_UNREACHABLE", () => {
    const r = validateFlow(
      flow(["voice"], [trigger("t", "go", "tpl"), tpl("tpl", "bye")]),
    );
    expect(r.errors).toEqual([]);
    expect(codes(r.warnings)).toEqual(["FLOW_TRIGGER_ENTRY_UNREACHABLE"]);
  });

  it("an llm node with speak behind a trigger warns FLOW_LLM_SPEAK_UNSERVED_ON_CHANNEL", () => {
    const r = validateFlow(
      flow(
        ["telegram"],
        [
          trigger("t", "go", "ask"),
          {
            id: "ask",
            type: "llm",
            instructions: "Answer",
            send: "conversation",
            speak: true,
            next: "bye",
            onError: "bye",
          },
        ],
      ),
    );
    expect(r.errors).toEqual([]);
    expect(codes(r.warnings)).toContain("FLOW_LLM_SPEAK_UNSERVED_ON_CHANNEL");
  });

  it("the telegram-echo fixture flow stays valid", () => {
    const echo: any = {
      version: 2,
      start: "done",
      channels: ["telegram", "instagram"],
      models: {},
      nodes: [
        {
          id: "pricing",
          type: "trigger_entry",
          name: "pricing",
          next: "first",
        },
        {
          id: "first",
          type: "msg_send_text",
          text: "flow: {{trigger.text}}",
          next: "wait",
          onError: "done",
        },
        {
          id: "hooked",
          type: "trigger_entry",
          name: "hooked",
          next: "hook_first",
        },
        {
          id: "hook_first",
          type: "msg_send_text",
          text: "flow-hook: {{trigger.payload.order}}",
          next: "wait",
          onError: "done",
        },
        {
          id: "commented",
          type: "trigger_entry",
          name: "commented",
          next: "private_first",
        },
        {
          id: "private_first",
          type: "msg_private_reply",
          text: "flow-private: {{trigger.activityId}}",
          next: "private_again",
          onError: "done",
        },
        {
          id: "private_again",
          type: "msg_private_reply",
          text: "flow-private-again: {{trigger.activityId}}",
          next: "wait",
          onError: "wait",
        },
        { id: "wait", type: "msg_listen", next: "second" },
        {
          id: "second",
          type: "msg_send_text",
          text: "after: {{last.transcript}}",
          next: "done",
          onError: "done",
        },
        { id: "done", type: "end", reason: "flow_done" },
      ],
    };
    const r = validateFlow(echo);
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
  });
});
