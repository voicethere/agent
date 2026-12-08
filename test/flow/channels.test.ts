import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  compileFlow,
  FLOW_NODE_CHANNEL_SUPPORT,
  FLOW_NODE_SCHEMAS,
  FlowSession,
  validateFlow,
  type FlowChannel,
  type FlowSnapshotV1,
} from "../../src/flow/core/index.js";
import { flush, makeHarness } from "./harness.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../..");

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

  it("a whatsapp entry reaching send_dtmf is FLOW_NODE_UNSUPPORTED_ON_CHANNEL on that node", () => {
    const d = doc({}, [
      { id: "hello", type: "speak", text: "Hi", next: "bye" },
      { id: "wa", type: "channel_entry", channel: "whatsapp", next: "dt" },
      {
        id: "dt",
        type: "send_dtmf",
        digits: "1",
        next: "bye",
        onFailed: "bye",
      },
      end("bye"),
    ]);
    expect(validateFlow(d).errors).toContainEqual(
      expect.objectContaining({
        code: "FLOW_NODE_UNSUPPORTED_ON_CHANNEL",
        nodeId: "dt",
      }),
    );
  });

  it("a telegram entry reaching recording is FLOW_NODE_UNSUPPORTED_ON_CHANNEL on that node", () => {
    const d = doc({}, [
      { id: "hello", type: "speak", text: "Hi", next: "bye" },
      { id: "tg", type: "channel_entry", channel: "telegram", next: "rec" },
      {
        id: "rec",
        type: "recording",
        action: "start",
        next: "bye",
        onFailed: "bye",
      },
      end("bye"),
    ]);
    expect(validateFlow(d).errors).toContainEqual(
      expect.objectContaining({
        code: "FLOW_NODE_UNSUPPORTED_ON_CHANNEL",
        nodeId: "rec",
      }),
    );
  });

  it("send_dtmf and recording on the voice start path validate", () => {
    const d = doc({}, [
      {
        id: "dt",
        type: "send_dtmf",
        digits: "1",
        next: "rec",
        onFailed: "bye",
      },
      {
        id: "rec",
        type: "recording",
        action: "start",
        next: "bye",
        onFailed: "bye",
      },
      end("bye"),
    ]);
    expect(validateFlow(d).errors).toEqual([]);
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

describe("channel support matrix and validator parity", () => {
  it("every node type in the schema has a support-matrix row", () => {
    expect(Object.keys(FLOW_NODE_CHANNEL_SUPPORT).sort()).toEqual(
      Object.keys(FLOW_NODE_SCHEMAS).sort(),
    );
  });

  it("a WhatsApp entry path through speak is FLOW_NODE_UNSUPPORTED_ON_CHANNEL on the speak node", () => {
    const d = waFlow();
    d.nodes[1].next = "hello";
    expect(validateFlow(d).errors).toContainEqual(
      expect.objectContaining({
        code: "FLOW_NODE_UNSUPPORTED_ON_CHANNEL",
        nodeId: "hello",
      }),
    );
  });

  it("two voice call nodes into the same messaging sub-flow are both reported", () => {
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
        { id: "A", type: "subflow", flow: "notify", next: "B", onError: "bye" },
        {
          id: "B",
          type: "subflow",
          flow: "notify",
          next: "bye",
          onError: "bye",
        },
        end("bye"),
      ],
    );
    const ids = validateFlow(d)
      .errors.filter((e) => e.code === "FLOW_NODE_UNSUPPORTED_ON_CHANNEL")
      .map((e) => e.nodeId);
    expect(ids).toEqual(["A", "B"]);
  });

  it("an llm node with speak false or unset on a WhatsApp path has no warning", () => {
    for (const speakField of [{ speak: false }, {}]) {
      const d = doc({}, [
        { id: "hello", type: "speak", text: "Hi", next: "bye" },
        { id: "wa", type: "channel_entry", channel: "whatsapp", next: "ask" },
        {
          id: "ask",
          type: "llm",
          instructions: "Answer",
          send: "conversation",
          next: "bye",
          onError: "bye",
          ...speakField,
        },
        end("bye"),
      ]);
      const r = validateFlow(d);
      expect(r.errors).toEqual([]);
      expect(r.warnings.map((w) => w.code)).not.toContain(
        "FLOW_LLM_SPEAK_UNSERVED_ON_CHANNEL",
      );
    }
  });

  it("an llm node with speak on, reachable only from voice, has no warning", () => {
    const d = doc({ channels: ["voice"] }, [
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
    expect(validateFlow(d).warnings.map((w) => w.code)).not.toContain(
      "FLOW_LLM_SPEAK_UNSERVED_ON_CHANNEL",
    );
  });

  it("the shipped templates still validate", () => {
    for (const t of ["flow-agent", "airline-support"]) {
      const raw = JSON.parse(
        readFileSync(
          join(root, "templates", t, "voicethere.flow.json"),
          "utf8",
        ),
      );
      expect(validateFlow(raw).errors).toEqual([]);
    }
  });

  const parity = JSON.parse(
    readFileSync(join(here, "fixtures/channel-validation.json"), "utf8"),
  ) as {
    cases: {
      name: string;
      flow: unknown;
      severity: "error" | "warning";
      expected: { code: string; nodeId?: string; path: string }[];
      absent?: string[];
    }[];
  };
  it.each(parity.cases.map((c) => [c.name, c] as const))(
    "parity fixture: %s",
    (_name, c) => {
      const r = validateFlow(c.flow);
      const list = c.severity === "error" ? r.errors : r.warnings;
      for (const e of c.expected) {
        const hit = list.find(
          (x) =>
            x.code === e.code && x.path === e.path && x.nodeId === e.nodeId,
        );
        expect(hit, JSON.stringify(e)).toBeDefined();
      }
      for (const code of c.absent ?? []) {
        expect(
          list.filter((x) => x.code === code),
          code,
        ).toEqual([]);
      }
    },
  );
});

describe("ended and error-handler snapshots", () => {
  function entrySubDoc(): any {
    return doc(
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
  }

  it("after a sub-flow entry exit the next message starts over at the entry", async () => {
    const a = session(entrySubDoc());
    await a.s.start();
    const snap = JSON.parse(JSON.stringify(a.s.snapshot())) as FlowSnapshotV1;
    expect(snap.ended).toBe(true);
    const b = session(entrySubDoc());
    await b.s.restore(snap);
    expect(b.sent).toEqual(["from sub-flow"]);
    expect(b.h.ends).toEqual(["completed"]);
    expect(b.h.ends).not.toContain("flow_error");
  });

  it("restore of an ended (end node) snapshot starts fresh", async () => {
    const b = session(waFlow());
    await b.s.restore({
      v: 1,
      nodeId: "bye",
      vars: { answer: "old" },
      history: [],
    });
    expect(b.sent).toEqual(["Hi on WhatsApp"]);
    expect(b.s.variables.answer).toBeUndefined();
  });

  function errorHandlerDoc(): any {
    return doc(
      {
        errorSubflow: "eh",
        subflows: {
          eh: {
            start: "l",
            nodes: [
              listen("l", "done"),
              { id: "done", type: "end", reason: "handled" },
            ],
          },
        },
      },
      [
        { id: "hello", type: "speak", text: "hi", next: "bye" },
        { id: "wa", type: "channel_entry", channel: "whatsapp", next: "boom" },
        { id: "boom", type: "msg_send_text", text: "x", next: "bye" },
        end("bye"),
      ],
    );
  }

  it("a msg_listen inside the error sub-flow resumes there after restore", async () => {
    const d = errorHandlerDoc();
    expect(validateFlow(d).errors).toEqual([]);
    const h = makeHarness();
    const a = new FlowSession(
      compileFlow(validateFlow(d).flow!),
      {
        ...h.effects,
        sendText: () => Promise.reject(new Error("down")),
      },
      { sessionId: "s1", channel: "whatsapp" },
    );
    await a.start();
    const snap = JSON.parse(JSON.stringify(a.snapshot())) as FlowSnapshotV1;
    expect(snap.nodeId).toBe("eh/l");
    expect(snap.frames).toEqual([
      expect.objectContaining({ callNodeId: "", errorHandler: true }),
    ]);
    const b = session(d);
    await b.s.restore(snap);
    expect(b.s.variables["last.resetReason"]).toBeUndefined();
    await b.s.onUserText("ok", { source: "whatsapp" });
    expect(b.h.ends).toEqual(["handled"]);
  });
});

describe("end node text on WhatsApp", () => {
  function byeDoc(): any {
    return doc({ channels: ["voice", "chat", "whatsapp"] }, [
      { id: "bye", type: "end", reason: "done", text: "Bye {{x}}" },
    ]);
  }
  function raw(sendText: (t: string) => Promise<void>) {
    const h = makeHarness();
    const s = new FlowSession(
      compileFlow(byeDoc()),
      { ...h.effects, sendText },
      { sessionId: "s1", channel: "whatsapp", initialVars: { x: "you" } },
    );
    return { h, s };
  }

  it("an end node's text is sent as a WhatsApp message", async () => {
    const sent: string[] = [];
    const { h, s } = raw(async (t) => {
      sent.push(t);
    });
    await s.start();
    expect(sent.at(-1)).toBe("Bye you");
    expect(h.ends).toEqual(["done"]);
    expect(h.speaks).toEqual([]);
  });

  it("a failed end-text send still ends the session", async () => {
    const { h, s } = raw(() => Promise.reject(new Error("down")));
    await s.start();
    expect(h.ends).toEqual(["done"]);
    expect(
      h.logs.filter((l) => l.message === "flow_end_text_not_sent"),
    ).toEqual([
      {
        level: "warn",
        message: "flow_end_text_not_sent",
        fields: { nodeId: "bye" },
      },
    ]);
    expect(s.snapshot().ended).toBe(true);
  });
});

describe("msg_send_text and restore edge cases", () => {
  function sendDoc(): any {
    return doc({ channels: ["voice", "chat", "whatsapp"] }, [
      {
        id: "s",
        type: "msg_send_text",
        text: "hello {{x}}",
        next: "bye",
        onError: "err",
      },
      end("bye"),
      { id: "err", type: "end", reason: "err" },
    ]);
  }
  function raw(channel: FlowChannel, sendText?: (t: string) => Promise<void>) {
    const h = makeHarness();
    const s = new FlowSession(
      compileFlow(sendDoc()),
      { ...h.effects, ...(sendText ? { sendText } : {}) },
      { sessionId: "s1", channel, initialVars: { x: "you" } },
    );
    return { h, s };
  }

  it("(a) msg_send_text on voice takes onError with FLOW_NODE_UNSUPPORTED_ON_CHANNEL", async () => {
    const { h, s } = raw("voice", async () => {});
    await s.start();
    expect(h.ends).toEqual(["err"]);
    expect(s.variables["lastError.code"]).toBe(
      "FLOW_NODE_UNSUPPORTED_ON_CHANNEL",
    );
  });

  it("(b) a rejected WhatsApp send takes onError with MSG_SEND_FAILED or the error's own code", async () => {
    const a = raw("whatsapp", () => Promise.reject(new Error("x")));
    await a.s.start();
    expect(a.h.ends).toEqual(["err"]);
    expect(a.s.variables["lastError.code"]).toBe("MSG_SEND_FAILED");
    const b = raw("whatsapp", () =>
      Promise.reject(
        Object.assign(new Error("closed"), { code: "MSG_WINDOW_CLOSED" }),
      ),
    );
    await b.s.start();
    expect(b.s.variables["lastError.code"]).toBe("MSG_WINDOW_CLOSED");
  });

  it("(c) on chat msg_send_text replies through fx.chat", async () => {
    const { h, s } = raw("chat");
    await s.start();
    expect(h.chats).toEqual(["hello you"]);
    expect(h.ends).toEqual(["done"]);
  });

  function loopDoc(): any {
    return doc(
      {
        subflows: {
          pass: {
            start: "l",
            shareVariables: true,
            nodes: [
              listen("l", "s"),
              send("s", "got {{loop.index}}", "out", null),
              { id: "out", type: "exit" },
            ],
          },
        },
      },
      [
        { id: "hello", type: "speak", text: "hi", next: "bye" },
        { id: "wa", type: "channel_entry", channel: "whatsapp", next: "lp" },
        {
          id: "lp",
          type: "loop",
          flow: "pass",
          times: 3,
          next: "after",
          onError: "bye",
        },
        send("after", "done", "bye"),
        end("bye"),
      ],
    );
  }

  it("(d) restore inside a loop frame at index 1 of 3 runs exactly one more pass", async () => {
    const b = session(loopDoc());
    await b.s.restore({
      v: 1,
      nodeId: "pass/l",
      vars: {},
      history: [],
      frames: [{ callNodeId: "lp", vars: {}, loop: { index: 1, count: 3 } }],
    });
    await b.s.onUserText("a", { source: "whatsapp" });
    expect(b.sent).toEqual(["got 1"]);
    expect(b.s.snapshot().frames).toEqual([
      expect.objectContaining({ loop: { index: 2, count: 3 } }),
    ]);
    await b.s.onUserText("b", { source: "whatsapp" });
    expect(b.sent).toEqual(["got 1", "got 2", "done"]);
    expect(b.h.ends).toEqual(["done"]);
  });

  it("(e) a restored frame with langSwitched restores prevLanguage on Return", async () => {
    const d = doc(
      {
        language: "en",
        subflows: {
          ask: {
            start: "l",
            shareVariables: true,
            nodes: [listen("l", "out"), { id: "out", type: "exit" }],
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
          language: "es",
          next: "wait",
          onError: "bye",
        },
        listen("wait", "bye"),
        end("bye"),
      ],
    );
    const b = session(d);
    await b.s.restore({
      v: 1,
      nodeId: "ask/l",
      vars: { "session.language": "es" },
      history: [],
      frames: [
        {
          callNodeId: "call",
          vars: {},
          langSwitched: true,
          prevLanguage: "en",
        },
      ],
    });
    expect(b.s.variables["session.language"]).toBe("es");
    await b.s.onUserText("hola", { source: "whatsapp" });
    expect(b.s.snapshot().nodeId).toBe("wait");
    expect(b.s.variables["session.language"]).toBe("en");
  });
});
