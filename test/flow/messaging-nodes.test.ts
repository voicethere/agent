import { describe, expect, it } from "vitest";
import {
  compileFlow,
  FLOW_CHANNEL_LIMITS,
  FLOW_NODE_CHANNEL_SUPPORT,
  flowNodeSupportsChannel,
  FlowSession,
  nodeSupportsChannel,
  validateFlow,
  type FlowChannel,
  type FlowEffects,
  type FlowSnapshotV1,
} from "../../src/flow/core/index.js";
import { CHANNEL_LIMITS } from "../../src/messaging.js";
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

const end = (id: string, reason = "done"): any => ({
  id,
  type: "end",
  reason,
});
const codes = (r: { errors: { code: string }[] }) =>
  r.errors.map((e) => e.code);
const coded = (code: string): Error => Object.assign(new Error(code), { code });

/** Voice start plus an entry per messaging channel, all into node `n`. */
const WHO = {
  who: { type: "string", default: "" },
  f: { type: "string", default: "" },
  v: { type: "string", default: "" },
  pref: { type: "string", default: "" },
  lang: { type: "string", default: "" },
  x: { type: "string", default: "" },
};

function flowWith(node: any, extra: Record<string, unknown> = {}): any {
  // Only the end nodes the node points at, so none is unreachable.
  const used = new Set(
    (JSON.stringify(node).match(/"(err|other|noinput|a|b)"/g) ?? []).map((m) =>
      m.slice(1, -1),
    ),
  );
  return doc({ channels: ["voice"], variables: WHO, ...extra }, [
    { id: "hello", type: "speak", text: "Hi", next: "bye" },
    { id: "wa", type: "channel_entry", channel: "whatsapp", next: node.id },
    node,
    end("bye"),
    ...[...used].map((id) => end(id, id)),
  ]);
}

interface Sent {
  kind: string;
  args: any;
}

function make(
  channel: FlowChannel,
  d: any,
  over: Partial<FlowEffects> = {},
  vars: Record<string, unknown> = {},
) {
  const h = makeHarness();
  const sent: Sent[] = [];
  const rec =
    (kind: string) =>
    async (...args: any[]) => {
      sent.push({ kind, args });
    };
  const effects: FlowEffects = {
    ...h.effects,
    sendText: rec("text"),
    sendVoice: rec("voice"),
    reply: rec("reply"),
    sendButtons: rec("buttons"),
    sendList: rec("list"),
    sendMedia: rec("media"),
    sendTemplate: rec("template"),
    requestCallPermission: rec("permission"),
    ...over,
  };
  const build = (flow: any = d) =>
    new FlowSession(compileFlow(flow), effects, {
      sessionId: "s1",
      channel,
      initialVars: vars,
    });
  return { h, sent, build, s: build() };
}

const BUTTONS = {
  id: "ask",
  type: "msg_buttons",
  body: "Pick {{who}}",
  buttons: [
    { id: "yes", title: "Yes", next: "a" },
    { id: "no", title: "No {{who}}", next: "b" },
  ],
  onOther: "other",
  onError: "err",
};
const LIST = {
  id: "ask",
  type: "msg_list",
  body: "Pick",
  buttonText: "Open",
  sections: [
    {
      title: "Sizes",
      rows: [
        { id: "s", title: "Small", description: "S", next: "a" },
        { id: "l", title: "Large", next: "b" },
      ],
    },
  ],
  onOther: "other",
  onError: "err",
};

describe("messaging nodes: support matrix", () => {
  it("every new node type has a row", () => {
    for (const t of [
      "msg_send_voice",
      "msg_reply",
      "msg_buttons",
      "msg_list",
      "msg_media",
      "wa_template",
      "wa_call_permission",
      "msg_private_reply",
      "msg_ignore_comments",
    ]) {
      expect(Object.keys(FLOW_NODE_CHANNEL_SUPPORT)).toContain(t);
    }
  });

  it("each node runs on its channels only", () => {
    const on = (t: any) =>
      (["voice", "chat", "whatsapp", "telegram"] as const).filter((c) =>
        nodeSupportsChannel(t, c),
      );
    expect(on("msg_send_voice")).toEqual(["whatsapp", "telegram"]);
    expect(on("msg_buttons")).toEqual(["whatsapp", "telegram"]);
    expect(on("msg_media")).toEqual(["whatsapp", "telegram"]);
    expect(on("msg_list")).toEqual(["whatsapp"]);
    expect(on("wa_template")).toEqual(["whatsapp"]);
    expect(on("wa_call_permission")).toEqual(["whatsapp"]);
    expect(on("msg_reply")).toEqual(["chat", "whatsapp", "telegram"]);
  });

  it("a literal voice mode of msg_reply does not run on chat", () => {
    const n = (mode: string) => ({ type: "msg_reply" as const, mode });
    expect(flowNodeSupportsChannel(n("voice"), "chat")).toBe(false);
    expect(flowNodeSupportsChannel(n(" Voice "), "chat")).toBe(false);
    expect(flowNodeSupportsChannel(n("text"), "chat")).toBe(true);
    expect(flowNodeSupportsChannel(n("{{pref}}"), "chat")).toBe(true);
    expect(flowNodeSupportsChannel(n("voice"), "whatsapp")).toBe(true);
  });

  it("the validator limits equal CHANNEL_LIMITS of the messaging runtime", () => {
    for (const c of [
      "whatsapp",
      "telegram",
      "instagram",
      "facebook",
    ] as const) {
      const a = FLOW_CHANNEL_LIMITS[c]!;
      const { supportsTemplates, supportsLists, ...b } = CHANNEL_LIMITS[c];
      void supportsTemplates;
      void supportsLists;
      const { buttonIdUnit, ...rest } = a;
      expect(rest).toEqual(b);
      expect(buttonIdUnit).toBe(c === "telegram" ? "bytes" : "characters");
      expect(a.privateReplyBytes).toBe(
        c === "instagram" || c === "facebook" ? 1000 : 0,
      );
    }
  });
});

describe("messaging nodes: validator", () => {
  it("valid nodes pass", () => {
    const nodes: any[] = [
      {
        id: "n",
        type: "msg_send_voice",
        text: "Hi",
        next: "bye",
        onError: "err",
      },
      {
        id: "n",
        type: "msg_reply",
        text: "Hi",
        mode: "match",
        next: "bye",
        onError: "err",
      },
      { ...structuredClone(BUTTONS), id: "n" },
      { ...structuredClone(LIST), id: "n" },
      {
        id: "n",
        type: "msg_media",
        url: "https://x.test/a.png",
        mediaType: "image",
        caption: "c",
        next: "bye",
        onError: "err",
      },
      {
        id: "n",
        type: "wa_template",
        name: "welcome",
        language: "en",
        parameters: ["p1", "{{x}}"],
        next: "bye",
        onError: "err",
      },
    ];
    for (const n of nodes) {
      expect(validateFlow(flowWith(n)).errors, n.type).toEqual([]);
    }
  });

  it("every node is FLOW_NODE_UNSUPPORTED_ON_CHANNEL when the voice start reaches it", () => {
    const nodes: any[] = [
      {
        id: "n",
        type: "msg_send_voice",
        text: "Hi",
        next: "bye",
        onError: "err",
      },
      { ...structuredClone(BUTTONS), id: "n" },
      { ...structuredClone(LIST), id: "n" },
      {
        id: "n",
        type: "msg_media",
        url: "https://x.test/a",
        mediaType: "image",
        next: "bye",
        onError: "err",
      },
      {
        id: "n",
        type: "wa_template",
        name: "t",
        language: "en",
        next: "bye",
        onError: "err",
      },
      {
        id: "n",
        type: "msg_reply",
        text: "Hi",
        mode: "text",
        next: "bye",
        onError: "err",
      },
    ];
    for (const n of nodes) {
      const d = flowWith(n);
      d.nodes[0].next = "n";
      expect(validateFlow(d).errors, n.type).toContainEqual(
        expect.objectContaining({
          code: "FLOW_NODE_UNSUPPORTED_ON_CHANNEL",
          nodeId: "n",
        }),
      );
    }
  });

  it("buttons and media are unsupported on chat, a list and a template on telegram", () => {
    const viaEntry = (channel: string, n: any) => {
      const d = flowWith(n);
      d.nodes[1].channel = channel;
      return validateFlow(d);
    };
    expect(
      codes(viaEntry("chat", { ...structuredClone(BUTTONS), id: "n" })),
    ).toContain("FLOW_NODE_UNSUPPORTED_ON_CHANNEL");
    expect(
      codes(viaEntry("telegram", { ...structuredClone(LIST), id: "n" })),
    ).toContain("FLOW_NODE_UNSUPPORTED_ON_CHANNEL");
    expect(
      codes(
        viaEntry("telegram", {
          id: "n",
          type: "wa_template",
          name: "t",
          language: "en",
          next: "bye",
          onError: "err",
        }),
      ),
    ).toContain("FLOW_NODE_UNSUPPORTED_ON_CHANNEL");
    expect(
      viaEntry("telegram", { ...structuredClone(BUTTONS), id: "n" }).errors,
    ).toEqual([]);
  });

  it("msg_reply mode voice on a chat entry is unsupported; text and a template are fine", () => {
    const reply = (mode: string): any => ({
      id: "n",
      type: "msg_reply",
      text: "Hi",
      mode,
      next: "bye",
      onError: "err",
    });
    const onChat = (mode: string) => {
      const d = flowWith(reply(mode));
      d.nodes[1].channel = "chat";
      return validateFlow(d);
    };
    expect(codes(onChat("voice"))).toContain(
      "FLOW_NODE_UNSUPPORTED_ON_CHANNEL",
    );
    expect(onChat("text").errors).toEqual([]);
    expect(onChat("{{pref}}").errors).toEqual([]);
    expect(validateFlow(flowWith(reply("voice"))).errors).toEqual([]);
  });

  it("a literal mode outside match|text|voice is FLOW_SCHEMA", () => {
    const d = flowWith({
      id: "n",
      type: "msg_reply",
      text: "Hi",
      mode: "shout",
      next: "bye",
      onError: "err",
    });
    expect(validateFlow(d).errors).toContainEqual(
      expect.objectContaining({ code: "FLOW_SCHEMA", path: "/nodes/2/mode" }),
    );
  });

  it("button limits on whatsapp: count, title, id, body, duplicates", () => {
    const run = (patch: (n: any) => void) => {
      const n: any = JSON.parse(
        JSON.stringify({ ...structuredClone(BUTTONS), id: "n" }),
      );
      patch(n);
      return validateFlow(flowWith(n)).errors;
    };
    const four = (n: any) => {
      n.buttons = ["1", "2", "3", "4"].map((id) => ({
        id,
        title: id,
        next: "a",
      }));
    };
    expect(run(four)).toContainEqual(
      expect.objectContaining({
        code: "FLOW_SCHEMA",
        path: "/nodes/2/buttons",
      }),
    );
    expect(run((n) => (n.buttons[0].title = "x".repeat(21)))).toContainEqual(
      expect.objectContaining({
        code: "FLOW_SCHEMA",
        path: "/nodes/2/buttons/0/title",
      }),
    );
    expect(run((n) => (n.buttons[0].title = "x".repeat(20)))).toEqual([]);
    expect(run((n) => (n.buttons[0].id = "x".repeat(257)))).toContainEqual(
      expect.objectContaining({ path: "/nodes/2/buttons/0/id" }),
    );
    expect(run((n) => (n.body = "x".repeat(1025)))).toContainEqual(
      expect.objectContaining({ path: "/nodes/2/body" }),
    );
    expect(run((n) => (n.buttons[1].id = "yes"))).toContainEqual(
      expect.objectContaining({ path: "/nodes/2/buttons/1/id" }),
    );
    expect(run((n) => (n.buttons = []))).toContainEqual(
      expect.objectContaining({ path: "/nodes/2/buttons" }),
    );
  });

  it("telegram allows 8 buttons and counts the button id in bytes", () => {
    const run = (patch: (n: any) => void) => {
      const n: any = { ...structuredClone(BUTTONS), id: "n" };
      patch(n);
      const d = flowWith(n);
      d.nodes[1].channel = "telegram";
      return validateFlow(d).errors;
    };
    const many = (k: number) => (n: any) => {
      n.buttons = Array.from({ length: k }, (_, i) => ({
        id: `b${i}`,
        title: "t",
        next: "a",
      }));
    };
    expect(run(many(8))).toEqual([]);
    expect(run(many(9))).toContainEqual(
      expect.objectContaining({ path: "/nodes/2/buttons" }),
    );
    // 33 two-byte characters: 33 characters, 66 bytes
    expect(run((n) => (n.buttons[0].id = "é".repeat(33)))).toContainEqual(
      expect.objectContaining({ path: "/nodes/2/buttons/0/id" }),
    );
    expect(run((n) => (n.buttons[0].id = "é".repeat(32)))).toEqual([]);
  });

  it("a node served on whatsapp and telegram reports the stricter limit once", () => {
    const n: any = { ...structuredClone(BUTTONS), id: "n" };
    n.buttons = Array.from({ length: 4 }, (_, i) => ({
      id: `b${i}`,
      title: "t",
      next: "a",
    }));
    const d = flowWith(n);
    d.nodes.push({
      id: "tg",
      type: "channel_entry",
      channel: "telegram",
      next: "n",
    });
    const errs = validateFlow(d).errors.filter(
      (e) => e.path === "/nodes/2/buttons",
    );
    expect(errs).toHaveLength(1);
    expect(errs[0]!.message).toContain("whatsapp");
  });

  it("list limits: rows, titles, description, button text, section title", () => {
    const run = (patch: (n: any) => void) => {
      const n: any = JSON.parse(
        JSON.stringify({ ...structuredClone(LIST), id: "n" }),
      );
      patch(n);
      return validateFlow(flowWith(n)).errors;
    };
    expect(
      run((n) => {
        n.sections[0].rows = Array.from({ length: 11 }, (_, i) => ({
          id: `r${i}`,
          title: "t",
          next: "a",
        }));
      }),
    ).toContainEqual(
      expect.objectContaining({
        code: "FLOW_SCHEMA",
        path: "/nodes/2/sections",
      }),
    );
    expect(
      run((n) => {
        n.sections[0].rows = Array.from({ length: 10 }, (_, i) => ({
          id: `r${i}`,
          title: "t",
          next: "a",
        }));
      }),
    ).toEqual([]);
    expect(
      run((n) => (n.sections[0].rows[0].title = "x".repeat(25))),
    ).toContainEqual(
      expect.objectContaining({ path: "/nodes/2/sections/0/rows/0/title" }),
    );
    expect(
      run((n) => (n.sections[0].rows[0].description = "x".repeat(73))),
    ).toContainEqual(
      expect.objectContaining({
        path: "/nodes/2/sections/0/rows/0/description",
      }),
    );
    expect(run((n) => (n.buttonText = "x".repeat(21)))).toContainEqual(
      expect.objectContaining({ path: "/nodes/2/buttonText" }),
    );
    expect(run((n) => (n.sections[0].title = "x".repeat(25)))).toContainEqual(
      expect.objectContaining({ path: "/nodes/2/sections/0/title" }),
    );
    expect(run((n) => (n.sections[0].rows[1].id = "s"))).toContainEqual(
      expect.objectContaining({ path: "/nodes/2/sections/0/rows/1/id" }),
    );
    expect(run((n) => (n.sections = []))).toContainEqual(
      expect.objectContaining({ path: "/nodes/2/sections" }),
    );
  });

  it("a template in a button or row id is FLOW_SCHEMA", () => {
    const b: any = { ...structuredClone(BUTTONS), id: "n" };
    b.buttons[0].id = "{{who}}";
    expect(validateFlow(flowWith(b)).errors).toContainEqual(
      expect.objectContaining({
        code: "FLOW_SCHEMA",
        path: "/nodes/2/buttons/0/id",
        message:
          "button/row ids are sent as written; templates are not allowed",
      }),
    );
    const l: any = { ...structuredClone(LIST), id: "n" };
    l.sections[0].rows[0].id = "r-{{who}}";
    expect(validateFlow(flowWith(l)).errors).toContainEqual(
      expect.objectContaining({
        code: "FLOW_SCHEMA",
        path: "/nodes/2/sections/0/rows/0/id",
      }),
    );
  });

  it("a templated value is not measured against a limit", () => {
    const n: any = { ...structuredClone(BUTTONS), id: "n" };
    n.buttons[0].title = "{{who}} {{who}} {{who}} {{who}} {{who}}";
    expect(validateFlow(flowWith(n)).errors).toEqual([]);
  });

  it("button and row targets must exist; timeout needs an ISO duration up to 7 days", () => {
    const n: any = JSON.parse(
      JSON.stringify({ ...structuredClone(BUTTONS), id: "n" }),
    );
    n.buttons[0].next = "nope";
    expect(validateFlow(flowWith(n)).errors).toContainEqual(
      expect.objectContaining({
        code: "FLOW_UNKNOWN_TARGET",
        path: "/nodes/2/buttons/0/next",
      }),
    );
    const l: any = JSON.parse(
      JSON.stringify({ ...structuredClone(LIST), id: "n" }),
    );
    l.sections[0].rows[1].next = "nope";
    expect(validateFlow(flowWith(l)).errors).toContainEqual(
      expect.objectContaining({
        code: "FLOW_UNKNOWN_TARGET",
        path: "/nodes/2/sections/0/rows/1/next",
      }),
    );
    for (const t of ["soon", "P8D"]) {
      const x: any = {
        ...structuredClone(BUTTONS),
        id: "n",
        timeout: t,
        onNoInput: "noinput",
      };
      expect(validateFlow(flowWith(x)).errors).toContainEqual(
        expect.objectContaining({ path: "/nodes/2/timeout" }),
      );
    }
    const ok: any = {
      ...structuredClone(BUTTONS),
      id: "n",
      timeout: "P7D",
      onNoInput: "noinput",
    };
    expect(validateFlow(flowWith(ok)).errors).toEqual([]);
  });

  it("missing required fields are schema errors", () => {
    const base: any = { ...structuredClone(BUTTONS), id: "n" };
    delete base.onOther;
    expect(codes(validateFlow(flowWith(base)))).toContain("FLOW_SCHEMA");
    expect(
      codes(
        validateFlow(
          flowWith({
            id: "n",
            type: "msg_reply",
            text: "x",
            next: "bye",
            onError: "err",
          }),
        ),
      ),
    ).toContain("FLOW_SCHEMA");
  });

  it("a buttons loop that waits is not a busy loop", () => {
    const n: any = { ...structuredClone(BUTTONS), id: "n" };
    n.buttons[0].next = "n";
    n.onOther = "n";
    expect(codes(validateFlow(flowWith(n)))).not.toContain("FLOW_BUSY_LOOP");
  });

  it("the new built-ins are known variables", () => {
    const d = flowWith({
      id: "n",
      type: "msg_send_voice",
      text: "{{last.messageType}} {{last.buttonId}} {{last.wasVoice}}",
      next: "bye",
      onError: "err",
    });
    expect(validateFlow(d).errors).toEqual([]);
    expect(validateFlow(d).warnings).toEqual([]);
  });
});

describe("msg_send_voice, msg_media, wa_template", () => {
  it("msg_send_voice sends the rendered text and voice, then continues", async () => {
    const { h, sent, s } = make(
      "whatsapp",
      flowWith({
        id: "n",
        type: "msg_send_voice",
        text: "Hi {{who}}",
        voice: "{{v}}",
        next: "bye",
        onError: "err",
      }),
      {},
      { who: "Sam", v: "anna" },
    );
    await s.start();
    expect(sent).toEqual([
      {
        kind: "voice",
        args: ["Hi Sam", "anna", { turnId: expect.any(String) }],
      },
    ]);
    expect(h.ends).toEqual(["done"]);
    expect(s.conversation).toEqual([{ role: "assistant", text: "Hi Sam" }]);
  });

  it("msg_send_voice without a voice passes undefined", async () => {
    const { sent, s } = make(
      "whatsapp",
      flowWith({
        id: "n",
        type: "msg_send_voice",
        text: "Hi",
        next: "bye",
        onError: "err",
      }),
    );
    await s.start();
    expect(sent[0]!.args[1]).toBeUndefined();
  });

  it("msg_media sends the media with a rendered caption", async () => {
    const { sent, s } = make(
      "whatsapp",
      flowWith({
        id: "n",
        type: "msg_media",
        url: "https://x.test/{{f}}.pdf",
        mediaType: "document",
        caption: "For {{who}}",
        next: "bye",
        onError: "err",
      }),
      {},
      { f: "menu", who: "Sam" },
    );
    await s.start();
    expect(sent).toEqual([
      {
        kind: "media",
        args: [
          {
            mediaType: "document",
            url: "https://x.test/menu.pdf",
            caption: "For Sam",
          },
          { turnId: expect.any(String) },
        ],
      },
    ]);
  });

  it("wa_template sends positional and named parameters", async () => {
    const node = (parameters: unknown): any => ({
      id: "n",
      type: "wa_template",
      name: "welcome",
      language: "{{lang}}",
      parameters,
      next: "bye",
      onError: "err",
    });
    const a = make(
      "whatsapp",
      flowWith(node(["{{who}}", "x"])),
      {},
      { who: "Sam", lang: "de" },
    );
    await a.s.start();
    expect(a.sent[0]).toEqual({
      kind: "template",
      args: [
        { name: "welcome", language: "de", parameters: ["Sam", "x"] },
        { turnId: expect.any(String) },
      ],
    });
    const b = make(
      "whatsapp",
      flowWith(node({ name: "{{who}}" })),
      {},
      { who: "Sam", lang: "de" },
    );
    await b.s.start();
    expect(b.sent[0]!.args[0].parameters).toEqual({ name: "Sam" });
    const c = make("whatsapp", flowWith(node(undefined)), {}, { lang: "de" });
    await c.s.start();
    expect(c.sent[0]!.args[0]).toEqual({ name: "welcome", language: "de" });
  });

  it("wa_call_permission sends the rendered body, or none, then continues", async () => {
    const node = (body?: string): any => ({
      id: "n",
      type: "wa_call_permission",
      ...(body !== undefined ? { body } : {}),
      next: "bye",
      onError: "err",
    });
    const a = make(
      "whatsapp",
      flowWith(node("Call {{who}}?")),
      {},
      { who: "Sam" },
    );
    await a.s.start();
    expect(a.sent).toEqual([
      {
        kind: "permission",
        args: [{ body: "Call Sam?" }, { turnId: expect.any(String) }],
      },
    ]);
    expect(a.h.ends).toEqual(["done"]);
    const b = make("whatsapp", flowWith(node()));
    await b.s.start();
    expect(b.sent[0]!.args[0]).toEqual({});
  });

  it("wa_call_permission is rejected on telegram and voice, and a body over the limit fails validate", () => {
    const node = (body?: string): any => ({
      id: "n",
      type: "wa_call_permission",
      ...(body !== undefined ? { body } : {}),
      next: "bye",
      onError: "err",
    });
    const tg = doc({ channels: ["telegram"] }, [
      { id: "tg", type: "channel_entry", channel: "telegram", next: "n" },
      node(),
      end("bye"),
      end("err"),
    ]);
    expect(codes(validateFlow(tg))).toContain(
      "FLOW_NODE_UNSUPPORTED_ON_CHANNEL",
    );
    const voice = doc({ channels: ["voice"] }, [
      { id: "hello", type: "speak", text: "Hi", next: "n" },
      node(),
      end("bye"),
      end("err"),
    ]);
    expect(codes(validateFlow(voice))).toContain(
      "FLOW_NODE_UNSUPPORTED_ON_CHANNEL",
    );
    const limit = FLOW_CHANNEL_LIMITS.whatsapp!.buttonBody;
    const wa = (len: number) =>
      validateFlow(flowWith(node("x".repeat(len)))).errors;
    expect(wa(limit)).toEqual([]);
    expect(wa(limit + 1).length).toBeGreaterThan(0);
  });

  const sends: [string, any, string][] = [
    [
      "msg_send_voice",
      {
        id: "n",
        type: "msg_send_voice",
        text: "Hi",
        next: "bye",
        onError: "err",
      },
      "sendVoice",
    ],
    [
      "msg_media",
      {
        id: "n",
        type: "msg_media",
        url: "https://x.test/a",
        mediaType: "image",
        next: "bye",
        onError: "err",
      },
      "sendMedia",
    ],
    [
      "wa_template",
      {
        id: "n",
        type: "wa_template",
        name: "t",
        language: "en",
        next: "bye",
        onError: "err",
      },
      "sendTemplate",
    ],
    [
      "wa_call_permission",
      {
        id: "n",
        type: "wa_call_permission",
        next: "bye",
        onError: "err",
      },
      "requestCallPermission",
    ],
    ["msg_buttons", { ...structuredClone(BUTTONS), id: "n" }, "sendButtons"],
    ["msg_list", { ...structuredClone(LIST), id: "n" }, "sendList"],
    [
      "msg_reply",
      {
        id: "n",
        type: "msg_reply",
        text: "Hi",
        mode: "text",
        next: "bye",
        onError: "err",
      },
      "reply",
    ],
  ];

  it.each(sends)(
    "%s on a voice session takes onError with FLOW_NODE_UNSUPPORTED_ON_CHANNEL",
    async (_t, node) => {
      const d = flowWith(node);
      d.nodes[0].next = "n";
      const { h, s } = make("voice", d);
      await s.start();
      expect(h.ends).toEqual(["err"]);
      expect(s.variables["lastError.code"]).toBe(
        "FLOW_NODE_UNSUPPORTED_ON_CHANNEL",
      );
    },
  );

  it.each(sends)(
    "%s without its effect takes onError with FLOW_NODE_UNSUPPORTED_ON_CHANNEL",
    async (_t, node, effect) => {
      const { h, s } = make("whatsapp", flowWith(node), {
        [effect]: undefined,
      });
      await s.start();
      expect(h.ends).toEqual(["err"]);
      expect(s.variables["lastError.code"]).toBe(
        "FLOW_NODE_UNSUPPORTED_ON_CHANNEL",
      );
    },
  );

  it.each(sends)(
    "%s with a rejected send takes onError with the MessagingError code",
    async (_t, node, effect) => {
      const { h, s } = make("whatsapp", flowWith(node), {
        [effect]: () => Promise.reject(coded("MSG_INVALID_MESSAGE")),
      });
      await s.start();
      expect(h.ends).toEqual(["err"]);
      expect(s.variables["lastError.code"]).toBe("MSG_INVALID_MESSAGE");
    },
  );

  it("a send rejected without a code is MSG_SEND_FAILED", async () => {
    const { h, s } = make(
      "whatsapp",
      flowWith({
        id: "n",
        type: "msg_media",
        url: "https://x.test/a",
        mediaType: "image",
        next: "bye",
        onError: "err",
      }),
      { sendMedia: () => Promise.reject(new Error("boom")) },
    );
    await s.start();
    expect(h.ends).toEqual(["err"]);
    expect(s.variables["lastError.code"]).toBe("MSG_SEND_FAILED");
  });

  it("a list node on telegram takes onError at runtime", async () => {
    const d = flowWith({ ...structuredClone(LIST), id: "n" });
    const { h, s } = make("telegram", d);
    await s.start();
    // No telegram entry: telegram falls back to the start node (voice speak).
    expect(h.ends).not.toEqual(["err"]);
    const d2 = flowWith({ ...structuredClone(LIST), id: "n" });
    d2.nodes[1].channel = "telegram";
    const t = make("telegram", d2);
    await t.s.start();
    expect(t.h.ends).toEqual(["err"]);
    expect(t.s.variables["lastError.code"]).toBe(
      "FLOW_NODE_UNSUPPORTED_ON_CHANNEL",
    );
  });
});

describe("msg_reply", () => {
  const reply = (mode: string): any => ({
    id: "n",
    type: "msg_reply",
    text: "Hi {{who}}",
    mode,
    next: "bye",
    onError: "err",
  });

  it.each(["match", "text", "voice"] as const)(
    "mode %s calls reply with that mode on whatsapp",
    async (mode) => {
      const { h, sent, s } = make(
        "whatsapp",
        flowWith(reply(mode)),
        {},
        { who: "Sam" },
      );
      await s.start();
      expect(sent).toEqual([
        {
          kind: "reply",
          args: ["Hi Sam", mode, { turnId: expect.any(String) }],
        },
      ]);
      expect(h.ends).toEqual(["done"]);
    },
  );

  it("a templated mode resolves from a variable (case and spaces ignored)", async () => {
    const { sent, s } = make(
      "whatsapp",
      flowWith(reply("{{pref}}")),
      {},
      { who: "Sam", pref: " Voice " },
    );
    await s.start();
    expect(sent[0]!.args[1]).toBe("voice");
  });

  it("a templated mode that resolves to nothing valid is MSG_INVALID_MESSAGE", async () => {
    const { h, sent, s } = make(
      "whatsapp",
      flowWith(reply("{{pref}}")),
      {},
      { pref: "shout" },
    );
    await s.start();
    expect(sent).toEqual([]);
    expect(h.ends).toEqual(["err"]);
    expect(s.variables["lastError.code"]).toBe("MSG_INVALID_MESSAGE");
  });

  it("on chat, match and text reply through chat_reply", async () => {
    for (const mode of ["match", "text"]) {
      const d = flowWith(reply(mode));
      d.nodes[1].channel = "chat";
      const { h, sent, s } = make("chat", d, {}, { who: "Sam" });
      await s.start();
      expect(h.chats).toEqual(["Hi Sam"]);
      expect(sent).toEqual([]);
      expect(h.ends).toEqual(["done"]);
    }
  });

  it("on chat a templated voice mode takes onError with FLOW_NODE_UNSUPPORTED_ON_CHANNEL", async () => {
    const d = flowWith(reply("{{pref}}"));
    d.nodes[1].channel = "chat";
    const { h, s } = make("chat", d, {}, { pref: "voice" });
    await s.start();
    expect(h.chats).toEqual([]);
    expect(h.ends).toEqual(["err"]);
    expect(s.variables["lastError.code"]).toBe(
      "FLOW_NODE_UNSUPPORTED_ON_CHANNEL",
    );
  });
});

describe("msg_buttons", () => {
  const flow = (patch: Record<string, unknown> = {}): any =>
    flowWith({ ...structuredClone(BUTTONS), ...patch });

  it("sends rendered body and titles, then waits without moving on", async () => {
    const { h, sent, s } = make("whatsapp", flow(), {}, { who: "Sam" });
    await s.start();
    expect(sent).toEqual([
      {
        kind: "buttons",
        args: [
          "Pick Sam",
          [
            { id: "yes", title: "Yes" },
            { id: "no", title: "No Sam" },
          ],
          { turnId: expect.any(String) },
        ],
      },
    ]);
    expect(h.ends).toEqual([]);
    expect(s.snapshot().nodeId).toBe("ask");
  });

  it("a reply with a matching id routes to that button", async () => {
    for (const [id, end_] of [
      ["yes", "a"],
      ["no", "b"],
    ] as const) {
      const { h, s } = make("whatsapp", flow());
      await s.start();
      await s.onUserText("Yes please", {
        source: "whatsapp",
        messageType: "interactive",
        buttonId: id,
      });
      expect(h.ends).toEqual([end_]);
      expect(s.variables["last.buttonId"]).toBe(id);
      expect(s.variables["last.messageType"]).toBe("interactive");
    }
  });

  it("a button tap without text routes and keeps the history clean", async () => {
    const { h, s } = make("whatsapp", flow());
    await s.start();
    await s.onUserText("", {
      source: "whatsapp",
      messageType: "interactive",
      buttonId: "yes",
    });
    expect(h.ends).toEqual(["a"]);
    expect(s.conversation.filter((c) => c.role === "user")).toEqual([]);
  });

  it("any other message goes to onOther and is saved as last.*", async () => {
    const { h, s } = make("whatsapp", flow());
    await s.start();
    await s.onUserText("what is this?", {
      source: "whatsapp",
      messageType: "text",
    });
    expect(h.ends).toEqual(["other"]);
    expect(s.variables["last.transcript"]).toBe("what is this?");
    expect(s.variables["last.messageType"]).toBe("text");
    expect(s.variables["last.buttonId"]).toBe("");
  });

  it("an id that is not a button of this node goes to onOther", async () => {
    const { h, s } = make("whatsapp", flow());
    await s.start();
    await s.onUserText("old", {
      source: "whatsapp",
      messageType: "interactive",
      buttonId: "stale",
    });
    expect(h.ends).toEqual(["other"]);
  });

  it("a timeout takes onNoInput; without onNoInput it keeps waiting", async () => {
    const t = make("whatsapp", flow({ timeout: "PT1M", onNoInput: "noinput" }));
    await t.s.start();
    t.h.advance(61_000);
    await new Promise((r) => setImmediate(r));
    expect(t.h.ends).toEqual(["noinput"]);

    const u = make("whatsapp", flow({ timeout: "PT1M" }));
    await u.s.start();
    u.h.advance(61_000);
    await new Promise((r) => setImmediate(r));
    expect(u.h.ends).toEqual([]);
    await u.s.onUserText("", {
      source: "whatsapp",
      messageType: "interactive",
      buttonId: "yes",
    });
    expect(u.h.ends).toEqual(["a"]);
  });

  it("restore inside the node resumes the wait without sending again", async () => {
    const a = make(
      "whatsapp",
      flow({ timeout: "PT1H", onNoInput: "noinput" }),
      {},
      { who: "Sam" },
    );
    await a.s.start();
    const snap = JSON.parse(JSON.stringify(a.s.snapshot())) as FlowSnapshotV1;
    expect(snap.nodeId).toBe("ask");
    expect(snap.pendingListen).toEqual({ nodeId: "ask", deadline: 3_600_000 });

    const b = make("whatsapp", flow({ timeout: "PT1H", onNoInput: "noinput" }));
    await b.s.restore(snap);
    expect(b.sent).toEqual([]);
    expect(b.h.ends).toEqual([]);
    await b.s.onUserText("", {
      source: "whatsapp",
      messageType: "interactive",
      buttonId: "no",
    });
    expect(b.h.ends).toEqual(["b"]);
  });

  it("restore past the deadline takes onNoInput; restore then other text takes onOther", async () => {
    const d = flow({ timeout: "PT1M", onNoInput: "noinput" });
    const a = make("whatsapp", d);
    await a.s.start();
    const snap = a.s.snapshot();
    const late = make("whatsapp", d);
    late.h.advance(61_000);
    await late.s.restore(snap);
    expect(late.h.ends).toEqual(["noinput"]);

    const b = make("whatsapp", d);
    await b.s.restore(snap);
    await b.s.onUserText("hm", { source: "whatsapp", messageType: "text" });
    expect(b.h.ends).toEqual(["other"]);
  });

  it("an answer that arrives while the buttons are being sent is used once they are out", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { h, s } = make("whatsapp", flow(), { sendButtons: () => gate });
    const started = s.start();
    await new Promise((r) => setImmediate(r));
    await s.onUserText("typed", {
      source: "whatsapp",
      messageType: "text",
    });
    release();
    await started;
    expect(h.ends).toEqual(["other"]);
  });

  it("a text-less tap is ignored unless buttons or a list wait, with one flow_tap_ignored log", async () => {
    const logs: [string, Record<string, unknown>][] = [];
    const log = (_l: string, m: string, f: Record<string, unknown>) => {
      logs.push([m, f]);
    };
    const tap = {
      source: "whatsapp" as const,
      messageType: "interactive",
      buttonId: "yes",
    };
    // msg_listen: ignored, state untouched
    const l = make(
      "whatsapp",
      flowWith({ id: "n", type: "msg_listen", saveAs: "ans", next: "bye" }),
      { log },
    );
    await l.s.start();
    const before = JSON.stringify(l.s.snapshot());
    await l.s.onUserText("", tap);
    expect(JSON.stringify(l.s.snapshot())).toBe(before);
    expect(l.s.variables["last.buttonId"]).toBeUndefined();
    expect(l.s.variables["ans"]).toBeUndefined();
    expect(logs).toEqual([
      ["flow_tap_ignored", { nodeId: "n", buttonId: "yes" }],
    ]);
    await l.s.onUserText("tea", { source: "whatsapp", messageType: "text" });
    expect(l.s.variables["ans"]).toBe("tea");
    // not waiting (buttons still being sent): ignored, not buffered
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const b = make("whatsapp", flow(), { sendButtons: () => gate, log });
    const started = b.s.start();
    await new Promise((r) => setImmediate(r));
    await b.s.onUserText("", tap);
    release();
    await started;
    expect(b.h.ends).toEqual([]);
    expect(logs).toHaveLength(2);
  });
});

describe("msg_list", () => {
  const flow = (patch: Record<string, unknown> = {}): any =>
    flowWith({ ...structuredClone(LIST), ...patch });

  it("sends the rendered list and waits", async () => {
    const { h, sent, s } = make("whatsapp", flow());
    await s.start();
    expect(sent).toEqual([
      {
        kind: "list",
        args: [
          {
            body: "Pick",
            buttonText: "Open",
            sections: [
              {
                title: "Sizes",
                rows: [
                  { id: "s", title: "Small", description: "S" },
                  { id: "l", title: "Large" },
                ],
              },
            ],
          },
          { turnId: expect.any(String) },
        ],
      },
    ]);
    expect(h.ends).toEqual([]);
  });

  it("the chosen row routes; other text goes to onOther; timeout to onNoInput", async () => {
    const row = make("whatsapp", flow());
    await row.s.start();
    await row.s.onUserText("Large", {
      source: "whatsapp",
      messageType: "interactive",
      buttonId: "l",
    });
    expect(row.h.ends).toEqual(["b"]);
    expect(row.s.variables["last.buttonId"]).toBe("l");

    const other = make("whatsapp", flow());
    await other.s.start();
    await other.s.onUserText("none", {
      source: "whatsapp",
      messageType: "text",
    });
    expect(other.h.ends).toEqual(["other"]);

    const t = make("whatsapp", flow({ timeout: "PT5M", onNoInput: "noinput" }));
    await t.s.start();
    t.h.advance(5 * 60_000 + 1);
    await new Promise((r) => setImmediate(r));
    expect(t.h.ends).toEqual(["noinput"]);
  });

  it("restore inside the node resumes the wait and routes the row", async () => {
    const d = flow({ timeout: "PT1H", onNoInput: "noinput" });
    const a = make("whatsapp", d);
    await a.s.start();
    const snap = JSON.parse(JSON.stringify(a.s.snapshot())) as FlowSnapshotV1;
    expect(snap.pendingListen).toEqual({ nodeId: "ask", deadline: 3_600_000 });
    const b = make("whatsapp", d);
    await b.s.restore(snap);
    expect(b.sent).toEqual([]);
    await b.s.onUserText("Small", {
      source: "whatsapp",
      messageType: "interactive",
      buttonId: "s",
    });
    expect(b.h.ends).toEqual(["a"]);
  });
});

describe("last.messageType, last.buttonId, last.wasVoice", () => {
  const listenFlow = (): any =>
    flowWith({ id: "n", type: "msg_listen", saveAs: "ans", next: "bye" });

  it("are set from every messaging turn", async () => {
    const { s } = make("whatsapp", listenFlow());
    await s.start();
    await s.onUserText("hello", {
      source: "whatsapp",
      messageType: "audio",
      wasVoice: true,
    });
    expect(s.variables["last.messageType"]).toBe("audio");
    expect(s.variables["last.wasVoice"]).toBe(true);
    expect(s.variables["last.buttonId"]).toBe("");
  });

  it("a later text turn resets buttonId and wasVoice", async () => {
    const d = doc({ channels: ["voice"] }, [
      { id: "hello", type: "speak", text: "Hi", next: "bye" },
      { id: "wa", type: "channel_entry", channel: "whatsapp", next: "l1" },
      { id: "l1", type: "msg_listen", next: "l2" },
      { id: "l2", type: "msg_listen", next: "bye" },
      end("bye"),
    ]);
    const { s } = make("whatsapp", d);
    await s.start();
    await s.onUserText("Yes", {
      source: "whatsapp",
      messageType: "interactive",
      buttonId: "yes",
    });
    expect(s.variables["last.buttonId"]).toBe("yes");
    expect(s.variables["last.wasVoice"]).toBe(false);
    await s.onUserText("typed", { source: "whatsapp", messageType: "text" });
    expect(s.variables["last.buttonId"]).toBe("");
    expect(s.variables["last.messageType"]).toBe("text");
  });

  it("survive a snapshot", async () => {
    const { s } = make(
      "whatsapp",
      doc({ channels: ["voice"] }, [
        { id: "hello", type: "speak", text: "Hi", next: "bye" },
        { id: "wa", type: "channel_entry", channel: "whatsapp", next: "l1" },
        { id: "l1", type: "msg_listen", next: "l2" },
        { id: "l2", type: "msg_listen", next: "bye" },
        end("bye"),
      ]),
    );
    await s.start();
    await s.onUserText("v", {
      source: "whatsapp",
      messageType: "audio",
      wasVoice: true,
    });
    const snap = JSON.parse(JSON.stringify(s.snapshot()));
    expect(snap.vars["last.wasVoice"]).toBe(true);
    expect(snap.vars["last.messageType"]).toBe("audio");
  });

  it("a flow can branch on them", async () => {
    const d = doc({ channels: ["voice"] }, [
      { id: "hello", type: "speak", text: "Hi", next: "bye" },
      { id: "wa", type: "channel_entry", channel: "whatsapp", next: "l1" },
      { id: "l1", type: "msg_listen", next: "c" },
      {
        id: "c",
        type: "condition",
        rules: { all: [{ var: "last.wasVoice", op: "eq", value: true }] },
        then: "a",
        else: "b",
      },
      end("a", "a"),
      end("b", "b"),
      end("bye"),
    ]);
    expect(validateFlow(d).errors).toEqual([]);
    const { h, s } = make("whatsapp", d);
    await s.start();
    await s.onUserText("v", {
      source: "whatsapp",
      messageType: "audio",
      wasVoice: true,
    });
    expect(h.ends).toEqual(["a"]);
  });
});

void nodeSupportsChannel;
