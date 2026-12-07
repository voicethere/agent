import { describe, expect, it } from "vitest";
import {
  compileFlow,
  FlowSession,
  validateFlow,
  type FlowChannel,
  type FlowSnapshotV1,
} from "../../src/flow/core/index.js";
import { flush, makeHarness } from "./harness.js";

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

const end = (id: string): any => ({ id, type: "end", reason: "done" });
/** In the main flow the error target is "bye"; sub-flow nodes pass `null` (no own target). */
const send = (
  id: string,
  text: string,
  next: string,
  onError: string | null = "bye",
): any => ({
  id,
  type: "msg_send_text",
  text,
  next,
  ...(onError !== null ? { onError } : {}),
});
const listen = (id: string, next: string, saveAs?: string): any => ({
  id,
  type: "msg_listen",
  next,
  ...(saveAs ? { saveAs } : {}),
});

/** Voice start plus a WhatsApp entry that greets, listens and echoes. */
function waFlow(): any {
  return doc({}, [
    { id: "hello", type: "speak", text: "Hi on the phone", next: "bye" },
    { id: "wa", type: "channel_entry", channel: "whatsapp", next: "waHi" },
    send("waHi", "Hi on WhatsApp", "waAsk"),
    listen("waAsk", "waEcho", "answer"),
    send("waEcho", "You said {{answer}}", "waAsk"),
    end("bye"),
  ]);
}

function session(d: any, channel: FlowChannel = "whatsapp") {
  const v = validateFlow(d);
  expect(v.errors).toEqual([]);
  const h = makeHarness();
  const sent: string[] = [];
  const effects = {
    ...h.effects,
    sendText: async (text: string) => {
      sent.push(text);
    },
  };
  const make = (flow: any = d) =>
    new FlowSession(compileFlow(validateFlow(flow).flow!), effects, {
      sessionId: "s1",
      channel,
    });
  return { h, sent, make, s: make() };
}

const codes = (r: { errors: { code: string }[] }) =>
  r.errors.map((e) => e.code);

describe("channel entries: validator", () => {
  it("an entry with both next and subflow is a schema error", () => {
    const d = waFlow();
    d.nodes[1].subflow = "x";
    expect(codes(validateFlow(d))).toContain("FLOW_SCHEMA");
  });

  it("start channels with whatsapp plus a whatsapp entry is FLOW_CHANNEL_DUPLICATE", () => {
    const d = waFlow();
    d.channels = ["voice", "chat", "whatsapp"];
    const r = validateFlow(d);
    expect(r.errors).toContainEqual(
      expect.objectContaining({
        code: "FLOW_CHANNEL_DUPLICATE",
        nodeId: "wa",
        path: "/nodes/1/channel",
      }),
    );
  });

  it("two entries for the same channel are FLOW_CHANNEL_DUPLICATE", () => {
    const d = waFlow();
    d.nodes.push({
      id: "wa2",
      type: "channel_entry",
      channel: "whatsapp",
      next: "waHi",
    });
    expect(codes(validateFlow(d))).toContain("FLOW_CHANNEL_DUPLICATE");
  });

  it("entry targets are reachable roots (no FLOW_UNREACHABLE)", () => {
    expect(validateFlow(waFlow()).errors).toEqual([]);
  });

  it("an entry naming an unknown sub-flow is FLOW_SUBFLOW_UNKNOWN", () => {
    const d = waFlow();
    d.nodes[1] = {
      id: "wa",
      type: "channel_entry",
      channel: "whatsapp",
      subflow: "nope",
    };
    expect(validateFlow(d).errors).toContainEqual(
      expect.objectContaining({ code: "FLOW_SUBFLOW_UNKNOWN", nodeId: "wa" }),
    );
  });

  it("a flow that serves no channel warns FLOW_CHANNEL_UNSERVED", () => {
    const d = doc({ channels: [] }, [end("bye")]);
    const r = validateFlow(d);
    expect(r.errors).toEqual([]);
    expect(r.warnings.map((w) => w.code)).toContain("FLOW_CHANNEL_UNSERVED");
  });

  it("a messaging node on the voice start path is FLOW_NODE_UNSUPPORTED_ON_CHANNEL on that node", () => {
    const d = doc({ channels: ["voice"] }, [
      send("hi", "x", "bye"),
      end("bye"),
    ]);
    expect(validateFlow(d).errors).toContainEqual(
      expect.objectContaining({
        code: "FLOW_NODE_UNSUPPORTED_ON_CHANNEL",
        nodeId: "hi",
      }),
    );
  });

  it("a voice path that calls a sub-flow with a messaging node reports it on the call node", () => {
    const d = doc(
      {
        channels: ["voice"],
        subflows: {
          notify: {
            start: "t",
            nodes: [send("t", "x", "out", null), { id: "out", type: "exit" }],
          },
        },
      },
      [
        {
          id: "call",
          type: "subflow",
          flow: "notify",
          next: "bye",
          onError: "bye",
        },
        end("bye"),
      ],
    );
    const r = validateFlow(d);
    const hits = r.errors.filter(
      (e) => e.code === "FLOW_NODE_UNSUPPORTED_ON_CHANNEL",
    );
    expect(hits).toEqual([
      expect.objectContaining({ nodeId: "call", path: "/nodes/0" }),
    ]);
  });

  it("the same sub-flow called only from a WhatsApp entry is fine", () => {
    const d = doc(
      {
        channels: ["voice"],
        subflows: {
          notify: {
            start: "t",
            nodes: [send("t", "x", "out", null), { id: "out", type: "exit" }],
          },
        },
      },
      [
        { id: "hello", type: "speak", text: "hi", next: "bye" },
        { id: "wa", type: "channel_entry", channel: "whatsapp", next: "call" },
        {
          id: "call",
          type: "subflow",
          flow: "notify",
          next: "bye",
          onError: "bye",
        },
        end("bye"),
      ],
    );
    expect(validateFlow(d).errors).toEqual([]);
  });

  it("a msg_listen timeout over 7 days is a schema error", () => {
    const d = waFlow();
    d.nodes[3].timeout = "P8D";
    expect(codes(validateFlow(d))).toContain("FLOW_SCHEMA");
    d.nodes[3].timeout = "P7D";
    expect(validateFlow(d).errors).toEqual([]);
  });
});

describe("channel entries: interpreter", () => {
  it("an entry routes a WhatsApp session to its own first node", async () => {
    const { s, sent, h } = session(waFlow());
    await s.start();
    expect(sent).toEqual(["Hi on WhatsApp"]);
    expect(h.speaks).toEqual([]);
    await s.onUserText("pizza", { source: "whatsapp" });
    expect(sent).toEqual(["Hi on WhatsApp", "You said pizza"]);
  });

  it("a voice session on the same flow starts at start", async () => {
    const { s, h, sent } = session(waFlow(), "voice");
    await s.start();
    await flush();
    expect(h.speaks.map((x) => x.text)).toEqual(["Hi on the phone"]);
    expect(sent).toEqual([]);
  });

  it("an entry with a sub-flow runs it first; its exit ends the conversation and the validator warns", async () => {
    const d = doc(
      {
        subflows: {
          wa: {
            start: "w1",
            nodes: [
              send("w1", "from sub-flow", "back", null),
              { id: "back", type: "exit" },
            ],
          },
        },
      },
      [
        { id: "hello", type: "speak", text: "hi", next: "bye" },
        {
          id: "entry",
          type: "channel_entry",
          channel: "whatsapp",
          subflow: "wa",
        },
        end("bye"),
      ],
    );
    expect(validateFlow(d).warnings).toContainEqual(
      expect.objectContaining({
        code: "FLOW_ENTRY_SUBFLOW_EXIT",
        nodeId: "entry",
      }),
    );
    const { s, sent, h } = session(d);
    await s.start();
    expect(sent).toEqual(["from sub-flow"]);
    expect(h.ends).toEqual(["completed"]);
    expect(s.ended).toBe(true);
  });
});

describe("snapshot and restore", () => {
  it("snapshot -> restore resumes at a msg_listen", async () => {
    const a = session(waFlow());
    await a.s.start();
    await a.s.onUserText("one", { source: "whatsapp" });
    const snap = a.s.snapshot();
    expect(snap).toMatchObject({ v: 1, nodeId: "waAsk" });
    expect(snap.vars.answer).toBe("one");
    expect(snap.history.at(-1)).toEqual({
      role: "assistant",
      text: "You said one",
    });
    const round = JSON.parse(JSON.stringify(snap)) as FlowSnapshotV1;

    const b = session(waFlow());
    await b.s.restore(round);
    expect(b.sent).toEqual([]);
    await b.s.onUserText("two", { source: "whatsapp" });
    expect(b.sent).toEqual(["You said two"]);
    expect(b.s.conversation.length).toBe(snap.history.length + 2);
  });

  it("keeps at most the last 50 history turns", async () => {
    const a = session(waFlow());
    await a.s.start();
    for (let i = 0; i < 40; i++)
      await a.s.onUserText(`m${i}`, { source: "whatsapp" });
    expect(a.s.snapshot().history).toHaveLength(50);
  });

  it("a deleted node id resets to the entry with last.resetReason flow_changed", async () => {
    const a = session(waFlow());
    await a.s.start();
    const snap = a.s.snapshot();
    const republished = waFlow();
    republished.nodes[3].id = "waAsk2";
    republished.nodes[2].next = "waAsk2";
    republished.nodes[4].next = "waAsk2";
    const b = session(republished);
    await b.s.restore({ ...snap, nodeId: "waAsk" });
    expect(b.sent).toEqual(["Hi on WhatsApp"]);
    expect(b.s.variables["last.resetReason"]).toBe("flow_changed");
    expect(b.s.snapshot().nodeId).toBe("waAsk2");
  });

  function subFlowDoc(): any {
    return doc(
      {
        subflows: {
          ask: {
            start: "q",
            shareVariables: true,
            nodes: [
              send("q", "Your name?", "l", null),
              listen("l", "out", "name"),
              { id: "out", type: "exit" },
            ],
          },
        },
      },
      [
        { id: "hello", type: "speak", text: "hi", next: "bye" },
        { id: "wa", type: "channel_entry", channel: "whatsapp", next: "call" },
        {
          id: "call",
          type: "subflow",
          flow: "ask",
          next: "thanks",
          onError: "bye",
        },
        send("thanks", "Thanks {{name}}", "wait"),
        listen("wait", "bye"),
        end("bye"),
      ],
    );
  }

  it("a msg_listen inside a sub-flow resumes inside it after restore; its exit returns to the caller", async () => {
    const a = session(subFlowDoc());
    await a.s.start();
    expect(a.sent).toEqual(["Your name?"]);
    const snap = JSON.parse(JSON.stringify(a.s.snapshot())) as FlowSnapshotV1;
    expect(snap.nodeId).toBe("ask/l");
    expect(snap.frames).toEqual([
      expect.objectContaining({ callNodeId: "call" }),
    ]);

    const b = session(subFlowDoc());
    await b.s.restore(snap);
    await b.s.onUserText("Ada", { source: "whatsapp" });
    expect(b.sent).toEqual(["Thanks Ada"]);
    expect(b.s.snapshot()).toMatchObject({ nodeId: "wait" });
    expect(b.s.snapshot().frames).toBeUndefined();
  });

  it("a republish that removed the call node resets to the entry", async () => {
    const a = session(subFlowDoc());
    await a.s.start();
    const snap = a.s.snapshot();
    const republished = subFlowDoc();
    republished.nodes[2].id = "call2";
    republished.nodes[1].next = "call2";
    const b = session(republished);
    await b.s.restore(snap);
    expect(b.s.variables["last.resetReason"]).toBe("flow_changed");
    expect(b.sent).toEqual(["Your name?"]);
    expect(b.s.snapshot().frames).toEqual([
      expect.objectContaining({ callNodeId: "call2" }),
    ]);
  });

  it("a timed msg_listen past its deadline takes onNoInput on restore", async () => {
    const d = waFlow();
    d.nodes[3].timeout = "PT1M";
    d.nodes[3].onNoInput = "bye";
    const a = session(d);
    await a.s.start();
    const snap = a.s.snapshot();
    expect(snap.pendingListen).toEqual({ nodeId: "waAsk", deadline: 60_000 });
    const b = session(d);
    b.h.advance(61_000);
    await b.s.restore(snap);
    expect(b.h.ends).toEqual(["done"]);
  });
});
