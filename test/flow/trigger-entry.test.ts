import { describe, expect, it } from "vitest";
import {
  compileFlow,
  FlowSession,
  validateFlow,
  type FlowSnapshotV1,
  type FlowTriggerInput,
} from "../../src/flow/core/index.js";
import { flush, makeHarness } from "./harness.js";

const model = { provider: "openrouter", model: "m", apiKeySecret: "AGENT_K" };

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

/** WhatsApp entry that greets and parks at a listen, plus a trigger entry and one via a sub-flow. */
function flow(extra: Record<string, unknown> = {}): any {
  return {
    version: 2,
    start: "hello",
    models: { default: model },
    variables: { seen: { type: "string", default: "" } },
    subflows: {
      deep: {
        start: "d1",
        nodes: [
          send("d1", "deep says {{trigger.text}}", "dAsk", null),
          {
            id: "dAsk",
            type: "msg_listen",
            saveAs: "deepAnswer",
            next: "dBack",
          },
          { id: "dBack", type: "exit" },
        ],
      },
    },
    nodes: [
      { id: "hello", type: "speak", text: "Hi on the phone", next: "bye" },
      { id: "wa", type: "channel_entry", channel: "whatsapp", next: "waHi" },
      send("waHi", "Hi", "waAsk"),
      {
        id: "waAsk",
        type: "msg_listen",
        saveAs: "seen",
        next: "waEcho",
      },
      send("waEcho", "You said {{seen}}", "waAsk"),
      { id: "t", type: "trigger_entry", name: "welcome", next: "tSend" },
      send(
        "tSend",
        "[{{trigger.entry}}|{{trigger.type}}|{{trigger.provider}}|{{trigger.automationId}}|{{trigger.text}}] seen={{seen}}",
        "waAsk",
      ),
      { id: "t2", type: "trigger_entry", name: "deep-dive", subflow: "deep" },
      { id: "bye", type: "end", reason: "done" },
    ],
    ...extra,
  };
}

const trig = (over: Partial<FlowTriggerInput> = {}): FlowTriggerInput => ({
  entry: "welcome",
  type: "message.received",
  provider: "whatsapp",
  automationId: "auto-1",
  text: "hello",
  ...over,
});

const codes = (r: { errors: { code: string }[] }) =>
  r.errors.map((e) => e.code);

function run(d: any = flow()) {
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
  const compiled = compileFlow(v.flow!);
  const make = () =>
    new FlowSession(compiled, effects, {
      sessionId: "s1",
      channel: "whatsapp",
    });
  return { sent, make, compiled, h };
}

describe("trigger_entry: validator", () => {
  it("a valid document has no errors", () => {
    expect(validateFlow(flow()).errors).toEqual([]);
  });

  it("a duplicate name is FLOW_TRIGGER_ENTRY_DUPLICATE", () => {
    const d = flow();
    d.nodes.push({
      id: "t3",
      type: "trigger_entry",
      name: "welcome",
      next: "bye",
    });
    const r = validateFlow(d);
    expect(r.errors).toContainEqual(
      expect.objectContaining({
        code: "FLOW_TRIGGER_ENTRY_DUPLICATE",
        nodeId: "t3",
      }),
    );
  });

  it.each(["Welcome", "has space", "-lead", "", "x".repeat(65), "a.b"])(
    "the bad name %j is a schema error",
    (name) => {
      const d = flow();
      d.nodes[5].name = name;
      expect(codes(validateFlow(d))).toContain("FLOW_SCHEMA");
    },
  );

  it("a 64 character name is allowed", () => {
    const d = flow();
    d.nodes[5].name = "a".repeat(64);
    expect(validateFlow(d).errors).toEqual([]);
  });

  it("both next and subflow is a schema error", () => {
    const d = flow();
    d.nodes[5].subflow = "deep";
    expect(codes(validateFlow(d))).toContain("FLOW_SCHEMA");
  });

  it("neither next nor subflow is a schema error", () => {
    const d = flow();
    delete d.nodes[5].next;
    expect(codes(validateFlow(d))).toContain("FLOW_SCHEMA");
  });

  it("an unknown sub-flow is FLOW_SUBFLOW_UNKNOWN", () => {
    const d = flow();
    d.nodes[7].subflow = "nope";
    expect(codes(validateFlow(d))).toContain("FLOW_SUBFLOW_UNKNOWN");
  });

  it("a trigger entry is a root: its nodes are not FLOW_UNREACHABLE", () => {
    expect(codes(validateFlow(flow()))).not.toContain("FLOW_UNREACHABLE");
  });

  it("a voice-only document warns FLOW_TRIGGER_ENTRY_UNREACHABLE", () => {
    const d = flow({ channels: ["voice"] });
    d.nodes.splice(1, 1); // drop the whatsapp entry; the doc then serves voice only
    const r = validateFlow(d);
    expect(r.warnings).toContainEqual(
      expect.objectContaining({ code: "FLOW_TRIGGER_ENTRY_UNREACHABLE" }),
    );
  });

  it("trigger.* is a known variable", () => {
    const r = validateFlow(flow());
    expect(codes(r)).not.toContain("FLOW_VARIABLE_UNKNOWN");
  });
});

describe("trigger_entry: compile", () => {
  it("the entry table maps names to node indexes", () => {
    const { compiled } = run();
    expect([...compiled.triggerEntries.keys()].sort()).toEqual([
      "deep-dive",
      "welcome",
    ]);
    expect(compiled.nodes[compiled.triggerEntries.get("welcome")!]!.id).toBe(
      "t",
    );
    expect(
      compiled.nodes[compiled.triggerEntries.get("deep-dive")!],
    ).toMatchObject({
      type: "trigger_entry",
      flow: "deep",
    });
  });

  it("a document without trigger entries has an empty table", () => {
    const d = flow();
    d.nodes = d.nodes.filter(
      (n: any) => n.type !== "trigger_entry" && n.id !== "tSend",
    );
    delete d.subflows;
    const v = validateFlow(d);
    expect(v.errors).toEqual([]);
    expect(compileFlow(v.flow!).triggerEntries.size).toBe(0);
  });
});

describe("trigger_entry: interpreter", () => {
  const turn = (t: FlowTriggerInput, text = t.text) => ({
    trigger: t,
    input: { text, source: "whatsapp" as const },
  });

  it("a trigger on a fresh session starts at the entry, not at the channel entry", async () => {
    const { sent, make } = run();
    const s = make();
    await s.start(turn(trig()));
    expect(sent).toEqual([
      "[welcome|message.received|whatsapp|auto-1|hello] seen=",
    ]);
    expect(s.variables["trigger.automationId"]).toBe("auto-1");
  });

  it("a trigger while parked at msg_listen jumps to the entry and keeps variables", async () => {
    const { sent, make } = run();
    const s = make();
    await s.start();
    await s.onUserText("one", { source: "whatsapp" });
    sent.length = 0;
    await s.onTrigger(turn(trig({ text: "two" })));
    expect(sent).toEqual([
      "[welcome|message.received|whatsapp|auto-1|two] seen=one",
    ]);
    // Parked again at the listen: the next plain message continues the flow.
    await s.onUserText("three", { source: "whatsapp" });
    expect(sent.at(-1)).toBe("You said three");
  });

  it("a trigger inside a sub-flow clears the stack", async () => {
    const { sent, make } = run();
    const s = make();
    await s.start(turn(trig({ entry: "deep-dive", text: "x" })));
    expect(sent).toEqual(["deep says x"]);
    expect(s.snapshot().frames?.length).toBe(1);
    sent.length = 0;
    await s.onTrigger(turn(trig({ text: "y" })));
    expect(sent).toEqual([
      "[welcome|message.received|whatsapp|auto-1|y] seen=",
    ]);
    const snap = s.snapshot();
    expect(snap.frames ?? []).toEqual([]);
    expect(snap.nodeId).toBe("waAsk");
  });

  it("trigger.payload reads in templates, is replaced per turn and cannot be changed", async () => {
    const d = flow();
    d.nodes.find((n: any) => n.id === "tSend").text =
      "[{{trigger.payload.order.id}}|{{trigger.payload.who}}]";
    const { sent, make } = run(d);
    const s = make();
    await s.start(
      turn(trig({ payload: { order: { id: "o-7" }, who: "Ann" } })),
    );
    expect(sent).toEqual(["[o-7|Ann]"]);
    const payload = s.variables["trigger.payload"] as any;
    expect(Object.isFrozen(payload)).toBe(true);
    expect(Object.isFrozen(payload.order)).toBe(true);
    expect(() => {
      "use strict";
      payload.who = "Bob";
    }).toThrow();
    sent.length = 0;
    // A trigger turn without payload does not keep the earlier payload.
    await s.onTrigger(turn(trig()));
    expect(sent).toEqual(["[|]"]);
    expect(s.variables["trigger.payload"]).toEqual({});
  });

  it("trigger.activityId and trigger.objectId are set per trigger turn and empty when absent", async () => {
    const d = flow();
    d.nodes.find((n: any) => n.id === "tSend").text =
      "[{{trigger.activityId}}|{{trigger.objectId}}]";
    const { sent, make } = run(d);
    const s = make();
    await s.start(turn(trig({ activityId: "c-1", objectId: "post-1" })));
    await s.onTrigger(turn(trig({ activityId: "c-2" })));
    await s.onTrigger(turn(trig()));
    expect(sent).toEqual(["[c-1|post-1]", "[c-2|]", "[|]"]);
    expect(s.variables["trigger.activityId"]).toBe("");
    expect(s.variables["trigger.objectId"]).toBe("");
  });

  it("a restored session does not keep the ids of the trigger before it", async () => {
    const d = flow();
    d.nodes.find((n: any) => n.id === "tSend").text =
      "[{{trigger.activityId}}|{{trigger.objectId}}]";
    const { sent, make } = run(d);
    const first = make();
    await first.start(turn(trig({ activityId: "c-1", objectId: "post-1" })));
    const snap = JSON.parse(JSON.stringify(first.snapshot()));
    await make().restore(snap, turn(trig()));
    expect(sent).toEqual(["[c-1|post-1]", "[|]"]);
  });

  it.each(["trigger.activityId", "trigger.objectId"])(
    "a flow cannot write %s",
    (name) => {
      const d = flow();
      d.nodes.push({
        id: "bad",
        type: "set",
        assign: { [name]: "x" },
        next: "bye",
      });
      expect(codes(validateFlow(d))).toContain("FLOW_VARIABLE_RESERVED");
    },
  );

  it("a flow cannot write trigger.payload", () => {
    const d = flow();
    d.nodes.push({
      id: "bad",
      type: "set",
      assign: { "trigger.payload": "x" },
      next: "bye",
    });
    const v = validateFlow(d);
    expect(codes(v)).toContain("FLOW_VARIABLE_RESERVED");
  });

  it("no trigger continues the parked flow", async () => {
    const { sent, make } = run();
    const s = make();
    await s.start();
    sent.length = 0;
    await s.onUserText("one", { source: "whatsapp" });
    expect(sent).toEqual(["You said one"]);
    expect(sent.join()).not.toContain("welcome");
  });

  it("an unknown entry rejects with FLOW_TRIGGER_ENTRY_MISSING on start, onTrigger and restore", async () => {
    const { sent, make } = run();
    const bad = turn(trig({ entry: "nope" }));
    await expect(make().start(bad)).rejects.toMatchObject({
      code: "FLOW_TRIGGER_ENTRY_MISSING",
    });
    const s = make();
    await s.start();
    sent.length = 0;
    await expect(s.onTrigger(bad)).rejects.toMatchObject({
      code: "FLOW_TRIGGER_ENTRY_MISSING",
    });
    expect(sent).toEqual([]);
    const snap = s.snapshot();
    await expect(make().restore(snap, bad)).rejects.toMatchObject({
      code: "FLOW_TRIGGER_ENTRY_MISSING",
    });
  });

  it("a restored session with a trigger jumps to the entry and keeps the snapshot variables", async () => {
    const a = run();
    const first = a.make();
    await first.start();
    await first.onUserText("one", { source: "whatsapp" });
    const snap: FlowSnapshotV1 = first.snapshot();
    const b = run();
    const second = b.make();
    await second.restore(snap, turn(trig()));
    expect(b.sent).toEqual([
      "[welcome|message.received|whatsapp|auto-1|hello] seen=one",
    ]);
  });

  it("trigger.* is readable from a sub-flow scope", async () => {
    const { sent, make } = run();
    const s = make();
    await s.start(turn(trig({ entry: "deep-dive", text: "from outside" })));
    expect(sent).toEqual(["deep says from outside"]);
  });
});

describe("trigger.* is read-only", () => {
  const httpNode = (over: Record<string, unknown>): any => ({
    id: "h",
    type: "http",
    method: "GET",
    url: "https://example.com/x",
    next: "bye",
    onError: "bye",
    ...over,
  });
  const cases: [string, (d: any) => void][] = [
    [
      "set assign",
      (d) =>
        wire(d, {
          id: "w",
          type: "set",
          assign: { "trigger.text": "x" },
        }),
    ],
    [
      "msg_listen saveAs",
      (d) => {
        d.nodes[3].saveAs = "trigger.text";
      },
    ],
    ["http map", (d) => wire(d, httpNode({ map: { "trigger.x": "/a" } }))],
    ["node id trigger", (d) => wire(d, httpNode({ id: "trigger" }))],
    [
      "flow.variables",
      (d) => {
        d.variables["trigger.x"] = { type: "string", default: "" };
      },
    ],
    [
      "sub-flow variables",
      (d) => {
        d.subflows.deep.variables = { "trigger.y": { type: "string" } };
      },
    ],
    [
      "sub-flow inputs",
      (d) => {
        d.subflows.deep.inputs = { "trigger.y": { type: "string" } };
      },
    ],
    [
      "sub-flow outputs",
      (d) => {
        // Declared as a variable too, so the output is known; both writes are reserved.
        d.subflows.deep.variables = { "trigger.y": { type: "string" } };
        d.subflows.deep.outputs = ["trigger.y"];
      },
    ],
    [
      "subflow node outputs",
      (d) =>
        callNode(d, {
          type: "subflow",
          outputs: { "trigger.z": "deepAnswer" },
        }),
    ],
    [
      "loop node outputs",
      (d) =>
        callNode(d, {
          type: "loop",
          times: 1,
          outputs: { "trigger.z": "deepAnswer" },
        }),
    ],
    [
      "llm saveAs",
      (d) =>
        wire(d, {
          id: "l",
          type: "llm",
          instructions: "say hi",
          send: "conversation",
          saveAs: "trigger.r",
          onError: "bye",
        }),
    ],
    [
      "tool saveAs",
      (d) =>
        wire(d, {
          id: "tl",
          type: "tool",
          tool: "lookup",
          saveAs: "trigger.r",
          onError: "bye",
        }),
    ],
    [
      "mcp map",
      (d) =>
        wire(d, {
          id: "m",
          type: "mcp",
          source: "service",
          tool: "lookup",
          map: { "trigger.x": "/a" },
          onError: "bye",
        }),
    ],
    [
      "tool map",
      (d) =>
        wire(d, {
          id: "tl",
          type: "tool",
          tool: "lookup",
          map: { "trigger.x": "/a" },
          onError: "bye",
        }),
    ],
  ];
  /** Puts `node` on the main path (waEcho -> node -> waAsk) so nothing else is reported. */
  const wire = (d: any, node: Record<string, unknown>): void => {
    d.nodes.find((n: any) => n.id === "waEcho").next = node.id;
    d.nodes.push({ ...node, next: "waAsk" });
  };
  /** A call of the `deep` sub-flow, which declares `deepAnswer` as its output. */
  const callNode = (d: any, over: Record<string, unknown>): void => {
    d.subflows.deep.variables = { deepAnswer: { type: "string" } };
    d.subflows.deep.outputs = ["deepAnswer"];
    // The caller variable must be declared; its name is reserved too.
    d.variables["trigger.z"] = { type: "string", default: "" };
    wire(d, { id: "call", flow: "deep", onError: "bye", ...over });
  };
  it.each(cases)("a flow cannot write trigger.* (%s)", (_name, mutate) => {
    const d = flow();
    mutate(d);
    const r = validateFlow(d);
    expect(codes(r)).toContain("FLOW_VARIABLE_RESERVED");
    expect(new Set(codes(r))).toEqual(new Set(["FLOW_VARIABLE_RESERVED"]));
  });
});

describe("trigger_entry: sub-flow home", () => {
  it("a trigger_entry inside a sub-flow is FLOW_SCHEMA", () => {
    const d = flow();
    d.subflows.x = {
      start: "xs",
      nodes: [
        { id: "te", type: "trigger_entry", name: "inner", next: "xs" },
        send("xs", "x", "xe", null),
        { id: "xe", type: "exit" },
      ],
    };
    const r = validateFlow(d);
    expect(r.errors).toContainEqual(
      expect.objectContaining({
        code: "FLOW_SCHEMA",
        path: "/subflows/x/nodes/0",
      }),
    );
  });
});

describe("trigger_entry: a trigger turn interrupts what the session is doing", () => {
  const turn = (t: FlowTriggerInput) => ({
    trigger: t,
    input: { text: t.text, source: "whatsapp" as const },
  });

  /** WhatsApp entry parks at a timed listen; the timeout leads to `afterTimeout`. */
  function timed(afterTimeout: any[], extra: Record<string, unknown> = {}) {
    return {
      version: 2,
      start: "hello",
      models: { default: model },
      ...extra,
      nodes: [
        { id: "hello", type: "speak", text: "Hi", next: "bye" },
        { id: "wa", type: "channel_entry", channel: "whatsapp", next: "ask" },
        {
          id: "ask",
          type: "msg_listen",
          timeout: "PT1M",
          next: "bye",
          onNoInput: afterTimeout[0].id,
        },
        ...afterTimeout,
        { id: "t", type: "trigger_entry", name: "welcome", next: "tSend" },
        send("tSend", "TRIGGER", "bye"),
        { id: "bye", type: "end", reason: "done" },
      ],
    };
  }

  it("a trigger cancels the parked msg_listen timer", async () => {
    const d = timed([send("tmo", "TIMEOUT", "bye")]);
    const v = validateFlow(d);
    expect(v.errors).toEqual([]);
    const h = makeHarness();
    const sent: string[] = [];
    const s = new FlowSession(
      compileFlow(v.flow!),
      {
        ...h.effects,
        sendText: async (t: string) => {
          sent.push(t);
        },
      },
      { sessionId: "s1", channel: "whatsapp" },
    );
    await s.start();
    await s.onTrigger(turn(trig()));
    await flush();
    h.advance(120_000);
    await flush();
    expect(sent).toEqual(["TRIGGER"]);
  });

  it("a trigger during an in-flight effect aborts it", async () => {
    const d = timed([
      {
        id: "tmo",
        type: "llm",
        instructions: "say something",
        send: "conversation",
        next: "late",
        onError: "bye",
      },
      send("late", "LATE", "bye"),
    ]);
    const v = validateFlow(d);
    expect(v.errors).toEqual([]);
    const h = makeHarness();
    const sent: string[] = [];
    let signal: AbortSignal | undefined;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const s = new FlowSession(
      compileFlow(v.flow!),
      {
        ...h.effects,
        sendText: async (t: string) => {
          sent.push(t);
        },
        llm: (_req: unknown, sig: AbortSignal) => {
          signal = sig;
          return (async function* () {
            await gate;
            yield { type: "done" as const, text: "late" };
          })();
        },
      },
      { sessionId: "s1", channel: "whatsapp" },
    );
    await s.start();
    h.advance(120_000);
    await flush();
    expect(signal).toBeDefined();
    expect(signal!.aborted).toBe(false);
    await s.onTrigger(turn(trig()));
    expect(signal!.aborted).toBe(true);
    release();
    await flush();
    await flush();
    expect(sent).toEqual(["TRIGGER"]);
  });

  it("a trigger inside a language-switching sub-flow restores the language", async () => {
    const d = {
      version: 2,
      start: "hello",
      language: "en",
      models: { default: model },
      subflows: {
        sf: {
          start: "sfAsk",
          nodes: [
            { id: "sfAsk", type: "msg_listen", next: "sfBack" },
            { id: "sfBack", type: "exit" },
          ],
        },
      },
      nodes: [
        { id: "hello", type: "speak", text: "Hi", next: "bye" },
        { id: "wa", type: "channel_entry", channel: "whatsapp", next: "call" },
        {
          id: "call",
          type: "subflow",
          flow: "sf",
          language: "de",
          next: "bye",
        },
        { id: "t", type: "trigger_entry", name: "welcome", next: "tSend" },
        send("tSend", "TRIGGER", "bye"),
        { id: "bye", type: "end", reason: "done" },
      ],
    };
    const v = validateFlow(d);
    expect(v.errors).toEqual([]);
    const h = makeHarness();
    const switches: string[] = [];
    const s = new FlowSession(
      compileFlow(v.flow!),
      {
        ...h.effects,
        sendText: async () => {},
        setLanguage: async (lang: string) => {
          switches.push(lang);
          return { ok: true as const, switched: true };
        },
      },
      { sessionId: "s1", channel: "whatsapp", language: "en" },
    );
    await s.start();
    expect(switches).toEqual(["de"]);
    expect(s.variables["session.language"]).toBe("de");
    await s.onTrigger(turn(trig()));
    await flush();
    expect(switches).toEqual(["de", "en"]);
    expect(s.variables["session.language"]).toBe("en");
  });
});
