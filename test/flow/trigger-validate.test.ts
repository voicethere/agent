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
const ign = (id: string, next: string): any => ({
  id,
  type: "msg_ignore_comments",
  scope: "post",
  days: 30,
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
/** The channel warnings of a result; a sub-flow entry with a Return node adds its own FLOW_ENTRY_SUBFLOW_EXIT. */
const chanWarn = (r: { warnings: { code: string; message: string }[] }) =>
  r.warnings.filter((w) => w.code === "FLOW_TRIGGER_NODE_CHANNEL");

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

  it("msg_ignore_comments behind a trigger follows the channel table: Instagram only", () => {
    const bad = validateFlow(
      flow(["telegram"], [trigger("t", "go", "ig"), ign("ig", "bye")]),
    );
    expect(bad.errors).toEqual([
      expect.objectContaining({
        code: "FLOW_NODE_UNSUPPORTED_ON_CHANNEL",
        nodeId: "ig",
      }),
    ]);
    const mixed = validateFlow(
      flow(
        ["instagram", "telegram"],
        [trigger("t", "go", "ig"), ign("ig", "bye")],
      ),
    );
    expect(mixed.errors).toEqual([]);
    expect(chanWarn(mixed)).toEqual([
      expect.objectContaining({ nodeId: "ig" }),
    ]);
    expect(chanWarn(mixed)[0]!.message).toMatch(/telegram/);
    const ok = validateFlow(
      flow(["instagram"], [trigger("t", "go", "ig"), ign("ig", "bye")]),
    );
    expect([...ok.errors, ...ok.warnings]).toEqual([]);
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

/** A sub-flow whose nodes all hang off a Return node, with an error target inside the sub-flow. */
const sub = (start: string, nodes: any[]): any => ({
  start,
  nodes: [...nodes, { id: "x", type: "exit" }],
});
const subNode = (n: any): any => ({ ...n, onError: "x" });
const call = (id: string, flowName: string, next: string): any => ({
  id,
  type: "subflow",
  flow: flowName,
  next,
  onError: "bye",
});

describe("trigger_entry: findings through sub-flows", () => {
  it("two private replies in one sub-flow stay a warning", () => {
    const r = validateFlow(
      flow(["telegram", "instagram"], [trigger("t", "go", undefined, "sf")], {
        subflows: {
          sf: sub("p1", [
            subNode(priv("p1", "a", "p2")),
            subNode(priv("p2", "b", "x")),
          ]),
        },
      }),
    );
    expect(r.errors).toEqual([]);
    expect(codes(chanWarn(r))).toEqual(["FLOW_TRIGGER_NODE_CHANNEL"]);
    expect(chanWarn(r)[0]!.message).toMatch(/on telegram$/);
    expect(chanWarn(r)[0]!.message).toContain("Through its sub-flow");
  });

  it("a sub-flow that branches by channel is not refused", () => {
    const r = validateFlow(
      flow(["whatsapp", "instagram"], [trigger("t", "go", undefined, "sf")], {
        subflows: {
          sf: sub("d", [
            {
              id: "d",
              type: "decision",
              branches: [
                {
                  id: "ig",
                  rules: {
                    all: [
                      { var: "session.channel", op: "eq", value: "instagram" },
                    ],
                  },
                  next: "p1",
                },
              ],
              default: "w1",
            },
            subNode(priv("p1", "a", "x")),
            subNode(tpl("w1", "x")),
          ]),
        },
      }),
    );
    expect(r.errors).toEqual([]);
    expect(codes(chanWarn(r))).toEqual([
      "FLOW_TRIGGER_NODE_CHANNEL",
      "FLOW_TRIGGER_NODE_CHANNEL",
    ]);
    const msgs = chanWarn(r)
      .map((w) => w.message)
      .sort();
    expect(msgs[0]).toMatch(/msg_private_reply.*on whatsapp$/);
    expect(msgs[1]).toMatch(/wa_template.*on instagram$/);
  });

  it("two templates in one sub-flow no channel can run are one error", () => {
    const r = validateFlow(
      flow(["telegram", "chat"], [trigger("t", "go", undefined, "sf")], {
        subflows: {
          sf: sub("w1", [subNode(tpl("w1", "w2")), subNode(tpl("w2", "x"))]),
        },
      }),
    );
    expect(codes(r.errors)).toEqual(["FLOW_NODE_UNSUPPORTED_ON_CHANNEL"]);
    expect(r.errors[0]!.message).toMatch(/on telegram, chat$/);
  });

  it("a limit in a sub-flow called twice counts each channel once", () => {
    const sfBtn = sub("b", [
      subNode({
        ...buttons("b", 5, "x"),
        onError: undefined,
      }),
    ]);
    sfBtn.nodes[0].onError = "x";
    const r = validateFlow(
      flow(
        ["whatsapp", "telegram"],
        [
          trigger("t", "go", "c1"),
          call("c1", "sf", "c2"),
          call("c2", "sf", "bye"),
        ],
        { subflows: { sf: sfBtn } },
      ),
    );
    expect(r.errors).toEqual([]);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]!.nodeId).toBe("sf/b");
    expect(r.warnings[0]!.message.split("whatsapp")).toHaveLength(2);

    const r2 = validateFlow(
      flow(
        ["telegram", "instagram"],
        [
          trigger("t", "go", "c1"),
          call("c1", "sf", "c2"),
          call("c2", "sf", "bye"),
        ],
        {
          subflows: {
            sf: sub("p", [subNode(priv("p", "x".repeat(1001), "x"))]),
          },
        },
      ),
    );
    expect(codes(r2.errors)).toEqual(["FLOW_SCHEMA"]);
    expect(r2.errors[0]!.nodeId).toBe("sf/p");
    expect(r2.errors[0]!.path).toMatch(/\/text$/);
    expect(r2.errors[0]!.message).toContain('trigger entry "go"');
    expect(r2.errors[0]!.message.split("instagram")).toHaveLength(2);
  });

  it("two speaking llm nodes in one sub-flow name the channel once", () => {
    const llm = (id: string, next: string): any => ({
      id,
      type: "llm",
      instructions: "Answer",
      send: "conversation",
      speak: true,
      next,
      onError: "x",
    });
    const r = validateFlow(
      flow(["telegram"], [trigger("t", "go", undefined, "sf")], {
        subflows: { sf: sub("l1", [llm("l1", "l2"), llm("l2", "x")]) },
      }),
    );
    const sp = r.warnings.filter(
      (w) => w.code === "FLOW_LLM_SPEAK_UNSERVED_ON_CHANNEL",
    );
    expect(sp).toHaveLength(1);
    expect(sp[0]!.message).toMatch(/on telegram$/);
    expect(sp[0]!.message).toMatch(/^Its sub-flow reaches/);
  });

  it("a node that breaks a different limit on each channel is an error for both limits", () => {
    const mix = buttons("bt", 5, "bye");
    mix.buttons[0].id = "i".repeat(70);
    const r = validateFlow(
      flow(["whatsapp", "telegram"], [trigger("t", "go", "bt"), mix]),
    );
    expect(r.errors).toEqual([
      expect.objectContaining({
        code: "FLOW_SCHEMA",
        nodeId: "bt",
        path: "/nodes/2/buttons",
        message: expect.stringMatching(/At most 3 buttons on whatsapp/),
      }),
      expect.objectContaining({
        code: "FLOW_SCHEMA",
        nodeId: "bt",
        path: "/nodes/2/buttons/0/id",
        message: expect.stringMatching(/Button id.* on telegram/),
      }),
    ]);
    expect(chanWarn(r)).toEqual([]);
  });

  it("the same limit on one channel only stays a warning", () => {
    const one = buttons("bt", 2, "bye");
    one.buttons[0].id = "i".repeat(70);
    const r = validateFlow(
      flow(["whatsapp", "telegram"], [trigger("t", "go", "bt"), one]),
    );
    expect(r.errors).toEqual([]);
    expect(codes(chanWarn(r))).toEqual(["FLOW_TRIGGER_NODE_CHANNEL"]);
    expect(chanWarn(r)[0]!.message).toMatch(/on telegram \(behind/);
  });
});

/** Fixed-seed generator: the validator is checked against a per-channel walk done here. */
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Kind =
  | "text"
  | "tpl"
  | "priv"
  | "priv_long"
  | "ignore"
  | "btn5"
  | "btn9"
  | "btn_mix";
const KINDS: Kind[] = [
  "text",
  "tpl",
  "priv",
  "priv_long",
  "ignore",
  "btn5",
  "btn9",
  "btn_mix",
];
const SUPPORT: Record<Kind, string[]> = {
  text: ["chat", "whatsapp", "telegram", "instagram"],
  tpl: ["whatsapp"],
  priv: ["instagram"],
  priv_long: ["instagram"],
  ignore: ["instagram"],
  btn5: ["whatsapp", "telegram"],
  btn9: ["whatsapp", "telegram"],
  btn_mix: ["whatsapp", "telegram"],
};
const OVER: Record<Kind, string[]> = {
  text: [],
  tpl: [],
  priv: [],
  priv_long: ["instagram"],
  ignore: [],
  btn5: ["whatsapp"],
  btn9: ["whatsapp", "telegram"],
  // 5 buttons break the WhatsApp count, one 70-byte id breaks Telegram's id limit.
  btn_mix: ["whatsapp", "telegram"],
};
const ALL_CHANNELS = ["chat", "whatsapp", "telegram", "instagram"];

function mk(kind: Kind, id: string, next: string, err: string): any {
  switch (kind) {
    case "text":
      return { ...send(id, next), onError: err };
    case "tpl":
      return { ...tpl(id, next), onError: err };
    case "priv":
      return { ...priv(id, "hi", next), onError: err };
    case "priv_long":
      return { ...priv(id, "x".repeat(1001), next), onError: err };
    case "ignore":
      return { ...ign(id, next), onError: err };
    case "btn5":
      return { ...buttons(id, 5, next), onError: err };
    case "btn9":
      return { ...buttons(id, 9, next), onError: err };
    case "btn_mix": {
      const b = buttons(id, 5, next);
      b.buttons[0].id = "i".repeat(70);
      return { ...b, onError: err };
    }
  }
}

describe("trigger_entry: generated flows agree with a per-channel walk", () => {
  it("an error behind a trigger appears iff one node fails on every receiving channel, and no message names a channel twice", () => {
    const rand = rng(20261226);
    const pick = <T>(xs: T[]): T => xs[Math.floor(rand() * xs.length)]!;
    let withError = 0;
    let withoutError = 0;
    for (let iter = 0; iter < 400; iter++) {
      const served = ALL_CHANNELS.filter(() => rand() < 0.55);
      if (served.length < 2)
        served.push(...ALL_CHANNELS.slice(0, 2 - served.length));
      const served2 = [...new Set(served)].slice(0, 3);
      const subflows: Record<string, any> = {};
      const nodes: any[] = [];
      // Expected error node ids: the node itself when some channel can run it, else the call or entry that reaches it.
      const expectedIds = new Set<string>();
      const fails = (k: Kind): boolean =>
        served2.every((c) => !SUPPORT[k].includes(c) || OVER[k].includes(c));
      const note = (k: Kind, own: string, via: string): void => {
        if (!fails(k)) return;
        expectedIds.add(
          SUPPORT[k].some((c) => served2.includes(c)) ? own : via,
        );
      };
      const nSubs = 1 + Math.floor(rand() * 2);
      const subKinds: Record<string, Kind[]> = {};
      for (let s = 0; s < nSubs; s++) {
        const ks = Array.from({ length: 1 + Math.floor(rand() * 3) }, () =>
          pick(KINDS),
        );
        subKinds[`s${s}`] = ks;
        subflows[`s${s}`] = sub(
          "n0",
          ks.map((k, i) =>
            mk(k, `n${i}`, i + 1 < ks.length ? `n${i + 1}` : "x", "x"),
          ),
        );
      }
      const nTrig = 1 + Math.floor(rand() * 2);
      for (let t = 0; t < nTrig; t++) {
        const style = Math.floor(rand() * 3);
        if (style === 0) {
          const sname = `s${Math.floor(rand() * nSubs)}`;
          nodes.push(trigger(`t${t}`, `e${t}`, undefined, sname));
          subKinds[sname]!.forEach((k, i) =>
            note(k, `${sname}/n${i}`, `t${t}`),
          );
        } else {
          const ks = Array.from({ length: 1 + Math.floor(rand() * 2) }, () =>
            pick(KINDS),
          );
          const called: string[] = [];
          if (style === 2) {
            const sname = `s${Math.floor(rand() * nSubs)}`;
            called.push(sname);
            if (rand() < 0.5) called.push(sname);
          }
          const chain: any[] = [];
          const total = ks.length + called.length;
          let idx = 0;
          const nextId = (): string =>
            idx + 1 < total ? `t${t}_${idx + 1}` : "bye";
          ks.forEach((k) => {
            chain.push(mk(k, `t${t}_${idx}`, nextId(), "bye"));
            note(k, `t${t}_${idx}`, `t${t}_${idx}`);
            idx++;
          });
          called.forEach((c) => {
            chain.push(call(`t${t}_${idx}`, c, nextId()));
            subKinds[c]!.forEach((k, i) =>
              note(k, `${c}/n${i}`, `t${t}_${idx}`),
            );
            idx++;
          });
          nodes.push(trigger(`t${t}`, `e${t}`, `t${t}_0`), ...chain);
        }
      }
      const doc = flow(served2, nodes, { subflows });
      const r = validateFlow(doc);
      const expected = expectedIds.size > 0;
      const unexpected = r.errors.filter(
        (e) =>
          e.code !== "FLOW_NODE_UNSUPPORTED_ON_CHANNEL" &&
          e.code !== "FLOW_SCHEMA",
      );
      expect(unexpected, JSON.stringify(doc)).toEqual([]);
      const limitOrUnsupported = r.errors.filter(
        (e) =>
          e.code === "FLOW_NODE_UNSUPPORTED_ON_CHANNEL" ||
          (e.code === "FLOW_SCHEMA" &&
            /must be at most|At most|at most/.test(e.message)),
      );
      expect(r.errors, JSON.stringify(doc)).toHaveLength(
        limitOrUnsupported.length,
      );
      // per node: the same set of error nodes, not only the same yes or no
      expect(
        [...new Set(limitOrUnsupported.map((e) => e.nodeId))].sort(),
        JSON.stringify({ doc, served2 }),
      ).toEqual([...expectedIds].sort());
      for (const i of [...r.errors, ...r.warnings]) {
        for (const c of ALL_CHANNELS) {
          const n = i.message.match(new RegExp(`\\b${c}\\b`, "g"))?.length ?? 0;
          expect(n, `${i.message} ${JSON.stringify(doc)}`).toBeLessThanOrEqual(
            1,
          );
        }
      }
      if (expected) withError++;
      else withoutError++;
    }
    // both outcomes occur, so the property is not vacuous
    expect(withError).toBeGreaterThan(30);
    expect(withoutError).toBeGreaterThan(30);
  });
});
