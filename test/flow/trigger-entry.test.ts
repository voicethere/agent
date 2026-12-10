import { describe, expect, it } from "vitest";
import {
  compileFlow,
  FlowSession,
  validateFlow,
  type FlowSnapshotV1,
  type FlowTriggerInput,
} from "../../src/flow/core/index.js";
import { makeHarness } from "./harness.js";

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
