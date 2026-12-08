import { describe, expect, it } from "vitest";
import {
  compileFlow,
  createMockEffects,
  FlowSession,
  validateFlow,
  type FlowEffects,
} from "../../src/flow/core/index.js";
import { createFlowAgent } from "../../src/flow/create-flow-agent.js";
import { createFlowTestRun } from "../../src/flow/testing/index.js";
import { flush, makeHarness } from "./harness.js";

const model = { provider: "openrouter", model: "m", apiKeySecret: "AGENT_K" };

function doc(nodes: any[], extra: Record<string, unknown> = {}): any {
  return {
    version: 1,
    start: nodes[0].id,
    models: { default: model },
    nodes,
    ...extra,
  };
}

const say = (id: string, next: string) => ({
  id,
  type: "speak",
  text: id,
  next,
});

function menu(dtmf?: Record<string, unknown>, timeoutMs?: number): any {
  return doc([
    {
      id: "ask",
      type: "listen",
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      ...(dtmf ? { dtmf } : {}),
      next: "got",
      onNoInput: "quiet",
    },
    say("got", "fin"),
    say("quiet", "fin"),
    { id: "fin", type: "end", reason: "ok" },
  ]);
}

async function start(d: any, extra: Partial<FlowEffects> = {}) {
  const h = makeHarness();
  const fx: FlowEffects = { ...h.effects, ...extra };
  const s = new FlowSession(compileFlow(d), fx, {
    sessionId: "s1",
    channel: "voice",
  });
  await s.start();
  await flush();
  return { h, s };
}

const spoken = (h: ReturnType<typeof makeHarness>) =>
  h.speaks.map((x) => x.text);

describe("listen dtmf option", () => {
  it("ends on the terminator, which is not stored", async () => {
    const { h, s } = await start(menu({ maxDigits: 6, terminator: "#" }));
    for (const d of "123") await s.onDtmf(d);
    expect(spoken(h)).toEqual([]);
    await s.onDtmf("#");
    await flush();
    expect(spoken(h)).toEqual(["got"]);
    expect(s.variables["last.digits"]).toBe("123");
    expect(s.variables["last.source"]).toBe("dtmf");
    expect(s.variables["last.transcript"]).toBeUndefined();
  });

  it("ends at maxDigits without a terminator", async () => {
    const { h, s } = await start(menu({ maxDigits: 4 }));
    for (const d of "1234") await s.onDtmf(d);
    await flush();
    expect(spoken(h)).toEqual(["got"]);
    expect(s.variables["last.digits"]).toBe("1234");
  });

  it("without a terminator # and * are ordinary digits", async () => {
    const { s } = await start(menu({ maxDigits: 3 }));
    for (const d of "1#*") await s.onDtmf(d);
    await flush();
    expect(s.variables["last.digits"]).toBe("1#*");
  });

  it("ends after the pause timeout with the digits so far", async () => {
    const { h, s } = await start(menu({ maxDigits: 6, timeoutMs: 1000 }, 8000));
    await s.onDtmf("4");
    h.advance(900);
    await s.onDtmf("2");
    h.advance(900); // 1800 ms since the first digit, 900 since the last
    await flush();
    expect(spoken(h)).toEqual([]);
    h.advance(200);
    await flush();
    expect(spoken(h)).toEqual(["got"]);
    expect(s.variables["last.digits"]).toBe("42");
  });

  it("a first digit replaces the no-input timer", async () => {
    const { h, s } = await start(
      menu({ maxDigits: 6, timeoutMs: 20000 }, 1000),
    );
    await s.onDtmf("7");
    h.advance(5000);
    await flush();
    expect(spoken(h)).not.toContain("quiet");
  });

  it("no digits and no speech takes onNoInput", async () => {
    const { h } = await start(menu({ maxDigits: 4 }, 1000));
    h.advance(1000);
    await flush();
    expect(spoken(h)).toEqual(["quiet"]);
  });

  it("speech still ends the node as source speech", async () => {
    const { h, s } = await start(menu({ maxDigits: 4 }));
    await s.onDtmf("1");
    await s.onUserText("hello", { source: "voice" });
    await flush();
    expect(spoken(h)).toEqual(["got"]);
    expect(s.variables["last.source"]).toBe("speech");
    expect(s.variables["last.transcript"]).toBe("hello");
    expect(Object.hasOwn(s.variables, "last.digits")).toBe(false);
  });

  it("digits are dropped when the listen node has no dtmf option", async () => {
    const { h, s } = await start(menu());
    for (const d of "1234") await s.onDtmf(d);
    await flush();
    expect(spoken(h)).toEqual([]);
    expect(Object.hasOwn(s.variables, "last.source")).toBe(false);
  });

  it("ignores a value that is not a key", async () => {
    const { h, s } = await start(menu({ maxDigits: 1 }));
    await s.onDtmf("x");
    await s.onDtmf("12");
    await flush();
    expect(spoken(h)).toEqual([]);
  });
});

function recDoc(action = "start"): any {
  return doc([
    { id: "rec", type: "recording", action, next: "yes", onFailed: "no" },
    say("yes", "fin"),
    say("no", "fin"),
    { id: "fin", type: "end", reason: "ok" },
  ]);
}

describe("stop during digit entry", () => {
  it("stop() during digit entry leaves no pending timer", async () => {
    let live = 0;
    const h = makeHarness();
    const base = h.effects.clock;
    const clock = {
      now: base.now,
      setTimeout(fn: () => void, ms: number) {
        live++;
        let done = false;
        const cancel = base.setTimeout(() => {
          if (!done) {
            done = true;
            live--;
          }
          fn();
        }, ms);
        return () => {
          if (!done) {
            done = true;
            live--;
          }
          cancel();
        };
      },
    };
    const { s } = await start(menu({ maxDigits: 6, timeoutMs: 1000 }, 8000), {
      clock,
    });
    expect(live).toBe(1); // the no-input timer
    await s.onDtmf("4");
    expect(live).toBe(1); // replaced by the pause timer
    s.stop();
    expect(live).toBe(0);
  });
});

describe("recording node", () => {
  it.each(["start", "pause", "resume", "stop"])(
    "%s calls the effect and takes next on ok",
    async (action) => {
      const calls: string[] = [];
      const { h } = await start(recDoc(action), {
        async recording(a) {
          calls.push(a);
          return { ok: true };
        },
      });
      expect(calls).toEqual([action]);
      expect(spoken(h)).toEqual(["yes"]);
    },
  );

  it("takes onFailed when the runner refuses", async () => {
    const { h } = await start(recDoc(), {
      async recording() {
        return { ok: false, reason: "disabled" };
      },
    });
    expect(spoken(h)).toEqual(["no"]);
  });

  it("takes onFailed when the effect throws", async () => {
    const { h } = await start(recDoc(), {
      async recording() {
        throw new Error("boom");
      },
    });
    expect(spoken(h)).toEqual(["no"]);
  });

  it("takes onFailed when recording is not supported", async () => {
    const { h } = await start(recDoc());
    expect(spoken(h)).toEqual(["no"]);
  });
});

function dtmfDoc(digits: string, client?: string): any {
  return doc(
    [
      { id: "ext", type: "set", assign: { extension: "42" }, next: "send" },
      {
        id: "send",
        type: "send_dtmf",
        digits,
        ...(client !== undefined ? { client } : {}),
        next: "yes",
        onFailed: "no",
      },
      say("yes", "fin"),
      say("no", "fin"),
      { id: "fin", type: "end", reason: "ok" },
    ],
    { variables: { extension: { type: "string" } } },
  );
}

describe("send_dtmf node", () => {
  it("renders the template and sends the exact digits", async () => {
    const sent: unknown[] = [];
    const { h } = await start(dtmfDoc("{{extension}}#"), {
      async sendDtmf(req) {
        sent.push(req);
        return "sent";
      },
    });
    expect(sent).toEqual([{ digits: "42#" }]);
    expect(spoken(h)).toEqual(["yes"]);
  });

  it("passes the client selector", async () => {
    const sent: unknown[] = [];
    await start(dtmfDoc("1", "c-{{extension}}"), {
      async sendDtmf(req) {
        sent.push(req);
        return "sent";
      },
    });
    expect(sent).toEqual([{ digits: "1", clientId: "c-42" }]);
  });

  it("takes failed without calling the effect when the render is invalid", async () => {
    let calls = 0;
    const { h } = await start(dtmfDoc("{{extension}}x"), {
      async sendDtmf() {
        calls++;
        return "sent";
      },
    });
    expect(calls).toBe(0);
    expect(spoken(h)).toEqual(["no"]);
  });

  it("takes failed without calling the effect when the render is empty or too long", async () => {
    for (const digits of ["{{missing}}", "{{extension}}".repeat(17)]) {
      let calls = 0;
      const { h } = await start(dtmfDoc(digits), {
        async sendDtmf() {
          calls++;
          return "sent";
        },
      });
      expect(calls).toBe(0);
      expect(spoken(h)).toEqual(["no"]);
    }
  });

  it.each(["not_phone", "unsupported", "timeout", "invalid_client"])(
    "takes failed on %s",
    async (result) => {
      const { h } = await start(dtmfDoc("1"), {
        async sendDtmf() {
          return result;
        },
      });
      expect(spoken(h)).toEqual(["no"]);
    },
  );

  it("takes failed when the effect throws or is absent", async () => {
    const a = await start(dtmfDoc("1"), {
      async sendDtmf() {
        throw new Error("boom");
      },
    });
    expect(spoken(a.h)).toEqual(["no"]);
    const b = await start(dtmfDoc("1"));
    expect(spoken(b.h)).toEqual(["no"]);
  });
});

describe("dial node", () => {
  function dialDoc(extra: Record<string, unknown> = {}): any {
    return doc(
      [
        { id: "ext", type: "set", assign: { number: "+15550123" }, next: "d" },
        {
          id: "d",
          type: "dial",
          to: "{{number}}",
          next: "yes",
          onFailed: "no",
          ...extra,
        },
        say("yes", "fin"),
        say("no", "fin"),
        say("busy", "fin"),
        say("away", "fin"),
        { id: "fin", type: "end", reason: "ok" },
      ],
      { variables: { number: { type: "string" } } },
    );
  }
  const dialing = (
    result: string,
    reqs: unknown[] = [],
  ): Partial<FlowEffects> => ({
    async dialClient(req) {
      reqs.push(req);
      return { result };
    },
  });

  it("renders the number, passes timeoutMs and takes next when answered", async () => {
    const reqs: unknown[] = [];
    const { h } = await start(
      dialDoc({ timeoutMs: 20000 }),
      dialing("answered", reqs),
    );
    expect(reqs).toEqual([{ to: "+15550123", timeoutMs: 20000 }]);
    expect(spoken(h)).toEqual(["yes"]);
  });

  it("omits timeoutMs when the node has none", async () => {
    const reqs: unknown[] = [];
    await start(dialDoc(), dialing("answered", reqs));
    expect(reqs).toEqual([{ to: "+15550123" }]);
  });

  it.each([
    ["busy", "busy"],
    ["no_answer", "away"],
  ])("takes the dedicated branch on %s", async (result, branch) => {
    const { h } = await start(
      dialDoc({ onBusy: "busy", onNoAnswer: "away" }),
      dialing(result),
    );
    expect(spoken(h)).toEqual([branch]);
  });

  it.each(["busy", "no_answer"])(
    "%s falls back to onFailed without a dedicated branch",
    async (result) => {
      const { h } = await start(dialDoc(), dialing(result));
      expect(spoken(h)).toEqual(["no"]);
    },
  );

  it.each([
    "rejected",
    "not_allowed",
    "failed",
    "unsupported",
    "timeout",
    "session_ended",
  ])("takes onFailed on %s", async (result) => {
    const { h } = await start(
      dialDoc({ onBusy: "busy", onNoAnswer: "away" }),
      dialing(result),
    );
    expect(spoken(h)).toEqual(["no"]);
  });

  it("takes onFailed when the effect throws or is absent", async () => {
    const a = await start(dialDoc(), {
      async dialClient() {
        throw new Error("boom");
      },
    });
    expect(spoken(a.h)).toEqual(["no"]);
    const b = await start(dialDoc());
    expect(spoken(b.h)).toEqual(["no"]);
  });

  it("validates, with the dedicated branches as edges", () => {
    expect(
      validateFlow(dialDoc({ onBusy: "busy", onNoAnswer: "away" })).ok,
    ).toBe(true);
  });

  it.each([
    "+15550123",
    "+12345678",
    "+442071838750",
    "{{number}}",
    "+1{{number}}",
  ])("accepts the dial target %s at save time", (to) => {
    expect(
      validateFlow(dialDoc({ to, onBusy: "busy", onNoAnswer: "away" })).ok,
    ).toBe(true);
  });

  it.each([
    "15550123",
    "+0555",
    "+1",
    "+1234567",
    "+1 555 0123",
    "sip:a@example.com",
    "",
  ])("rejects the literal dial target %j with FLOW_DIAL_TO_INVALID", (to) => {
    const r = validateFlow(dialDoc({ to }));
    expect(r.errors.map((e) => e.code)).toContain("FLOW_DIAL_TO_INVALID");
  });

  it("rejects a dangling onBusy target and an out-of-range timeoutMs", () => {
    expect(validateFlow(dialDoc({ onBusy: "nope" })).ok).toBe(false);
    expect(validateFlow(dialDoc({ timeoutMs: 100 })).ok).toBe(false);
    expect(validateFlow(dialDoc({ timeoutMs: 90000 })).ok).toBe(false);
  });

  it("the mock effects dial and record the number", async () => {
    const dialed: string[] = [];
    const fx = createMockEffects({} as any, { nodes: {} } as any, { dialed });
    await expect(fx.dialClient!({ to: "+15550999" })).resolves.toMatchObject({
      result: "answered",
    });
    expect(dialed).toEqual(["+15550999"]);
  });
});

describe("call nodes on a messaging session", () => {
  it.each([
    [
      "send_dtmf",
      { id: "n", type: "send_dtmf", digits: "1", next: "yes", onFailed: "no" },
    ],
    [
      "dial",
      { id: "n", type: "dial", to: "+15550123", next: "yes", onFailed: "no" },
    ],
    [
      "recording",
      {
        id: "n",
        type: "recording",
        action: "start",
        next: "yes",
        onFailed: "no",
      },
    ],
  ])(
    "%s on a whatsapp session takes onFailed without calling the effect",
    async (_name, node) => {
      const d = doc([
        node,
        { id: "yes", type: "end", reason: "ok" },
        { id: "no", type: "end", reason: "failed" },
      ]);
      const h = makeHarness();
      const calls: string[] = [];
      const fx: FlowEffects = {
        ...h.effects,
        async sendDtmf() {
          calls.push("dtmf");
          return "ok";
        },
        async recording() {
          calls.push("recording");
          return { ok: true };
        },
      };
      const s = new FlowSession(compileFlow(d), fx, {
        sessionId: "s1",
        channel: "whatsapp",
      });
      await s.start();
      await flush();
      expect(calls).toEqual([]);
      expect(h.ends).toEqual(["failed"]);
    },
  );
});

describe("validation", () => {
  const codes = (d: unknown) => validateFlow(d).errors.map((e) => e.code);

  it("accepts the new nodes and options", () => {
    expect(validateFlow(recDoc()).ok).toBe(true);
    expect(validateFlow(dtmfDoc("{{extension}}#")).ok).toBe(true);
    expect(validateFlow(dtmfDoc("12,#A")).ok).toBe(true);
    expect(
      validateFlow(menu({ maxDigits: 32, terminator: "*", timeoutMs: 500 })).ok,
    ).toBe(true);
    expect(
      validateFlow(menu({ maxDigits: 1, terminator: "#", timeoutMs: 60000 }))
        .ok,
    ).toBe(true);
  });

  it("rejects an unknown recording action", () => {
    const d = recDoc("rewind");
    const r = validateFlow(d);
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.path === "/nodes/0/action")).toBe(true);
  });

  it("rejects literal digits that sendDtmf would refuse", () => {
    for (const digits of ["12x", "", "1".repeat(33), "1 2", "a"]) {
      const c = codes(dtmfDoc(digits));
      expect(c.length, digits).toBeGreaterThan(0);
    }
    expect(codes(dtmfDoc("12x"))).toContain("FLOW_DTMF_DIGITS_INVALID");
  });

  it("rejects out-of-range dtmf options", () => {
    for (const dtmf of [
      { maxDigits: 0 },
      { maxDigits: 33 },
      { maxDigits: 1.5 },
      { timeoutMs: 499 },
      { timeoutMs: 60001 },
      { terminator: "A" },
      { terminator: "##" },
      { extra: true },
    ]) {
      expect(validateFlow(menu(dtmf)).ok, JSON.stringify(dtmf)).toBe(false);
    }
  });

  it("requires the failed branch and checks both targets", () => {
    const d = recDoc();
    delete d.nodes[0].onFailed;
    expect(validateFlow(d).ok).toBe(false);
    const e = recDoc();
    e.nodes[0].onFailed = "nowhere";
    expect(codes(e)).toContain("FLOW_UNKNOWN_TARGET");
  });

  it("knows the call and last-source variables but not others", () => {
    const ok = doc([
      {
        id: "a",
        type: "speak",
        text: "{{call.from}} {{call.to}} {{call.callId}} {{call.headers.x-tenant}} {{last.source}} {{last.digits}} {{session.transport}}",
        next: "fin",
      },
      { id: "fin", type: "end", reason: "ok" },
    ]);
    expect(validateFlow(ok).ok).toBe(true);
    const bad = doc([
      { id: "a", type: "speak", text: "{{call.other}}", next: "fin" },
      { id: "fin", type: "end", reason: "ok" },
    ]);
    expect(validateFlow(bad).ok).toBe(false);
  });
});

describe("call variables", () => {
  function boot(call?: unknown) {
    const h = makeHarness();
    const handlers = createFlowAgent({
      flow: doc([
        {
          id: "a",
          type: "speak",
          text: "[{{call.from}}|{{call.to}}|{{call.callId}}|{{call.headers.x-tenant}}|{{call.headers.missing}}]",
          next: "fin",
        },
        { id: "fin", type: "end", reason: "ok" },
      ]),
      provider: {} as any,
      env: () => ({ AGENT_K: "k" }),
      effectsFactory: () => h.effects,
    });
    handlers.onSessionStart!({
      sessionId: "s1",
      env: {},
      channel: call ? "sip" : "webrtc",
      ...(call ? { call } : {}),
    } as any);
    return h;
  }

  it("renders call fields on a phone session", async () => {
    const h = boot({
      callId: "c1",
      direction: "inbound",
      from: { number: "+4915112345" },
      to: { number: "+4930999" },
      headers: { "x-tenant": "acme" },
    });
    await flush();
    expect(spoken(h)).toEqual(["[+4915112345|+4930999|c1|acme|]"]);
  });

  it("renders empty on a browser session", async () => {
    const h = boot();
    await flush();
    expect(spoken(h)).toEqual(["[||||]"]);
  });

  it("a condition on a call variable sees it as undefined on a browser session", async () => {
    const h = makeHarness();
    const handlers = createFlowAgent({
      flow: doc([
        {
          id: "c",
          type: "condition",
          rules: { all: [{ var: "call.from", op: "exists" }] },
          then: "phone",
          else: "web",
        },
        say("phone", "fin"),
        say("web", "fin"),
        { id: "fin", type: "end", reason: "ok" },
      ]),
      provider: {} as any,
      env: () => ({ AGENT_K: "k" }),
      effectsFactory: () => h.effects,
    });
    handlers.onSessionStart!({
      sessionId: "s1",
      env: {},
      channel: "webrtc",
    } as any);
    await flush();
    expect(spoken(h)).toEqual(["web"]);
  });

  it("session.transport is sip on a phone session and webrtc otherwise", async () => {
    for (const channel of ["sip", "webrtc"]) {
      const h = makeHarness();
      const handlers = createFlowAgent({
        flow: doc([
          {
            id: "a",
            type: "speak",
            text: "{{session.transport}}",
            next: "fin",
          },
          { id: "fin", type: "end", reason: "ok" },
        ]),
        provider: {} as any,
        env: () => ({ AGENT_K: "k" }),
        effectsFactory: () => h.effects,
      });
      handlers.onSessionStart!({ sessionId: "s1", env: {}, channel } as any);
      await flush();
      expect(spoken(h)).toEqual([channel]);
    }
  });

  it("counts digits only from the default phone client", async () => {
    const h = makeHarness();
    const handlers = createFlowAgent({
      flow: menu({ maxDigits: 2 }),
      provider: {} as any,
      env: () => ({ AGENT_K: "k" }),
      effectsFactory: () => h.effects,
    });
    handlers.onSessionStart!({
      sessionId: "s1",
      env: {},
      channel: "sip",
      client: { clientId: "phone-1", kind: "phone" },
    } as any);
    await flush();
    await handlers.onDtmf!({
      sessionId: "s1",
      clientId: "phone-2",
      digit: "1",
    });
    await handlers.onDtmf!({
      sessionId: "s1",
      clientId: "phone-2",
      digit: "2",
    });
    await flush();
    expect(spoken(h)).toEqual([]);
    await handlers.onDtmf!({
      sessionId: "s1",
      clientId: "phone-1",
      digit: "1",
    });
    await handlers.onDtmf!({
      sessionId: "s1",
      clientId: "phone-2",
      digit: "9",
    });
    await handlers.onDtmf!({
      sessionId: "s1",
      clientId: "phone-1",
      digit: "2",
    });
    await flush();
    expect(spoken(h)).toEqual(["got"]);
  });

  it("call variables reach an isolated sub-flow", async () => {
    const h = makeHarness();
    const handlers = createFlowAgent({
      flow: doc(
        [
          { id: "c", type: "subflow", flow: "sf", next: "fin" },
          { id: "fin", type: "end", reason: "ok" },
        ],
        {
          subflows: {
            sf: {
              start: "x",
              nodes: [
                {
                  id: "x",
                  type: "speak",
                  text: "[{{call.from}}|{{call.headers.x-tenant}}]",
                  next: "out",
                },
                { id: "out", type: "exit" },
              ],
            },
          },
        },
      ),
      provider: {} as any,
      env: () => ({ AGENT_K: "k" }),
      effectsFactory: () => h.effects,
    });
    handlers.onSessionStart!({
      sessionId: "s1",
      env: {},
      channel: "sip",
      call: {
        callId: "c1",
        direction: "inbound",
        from: { number: "+4915112345" },
        to: { number: "+4930999" },
        headers: { "x-tenant": "acme" },
      },
    } as any);
    await flush();
    expect(spoken(h)).toEqual(["[+4915112345|acme]"]);
  });

  it("forwards onDtmf to the session's listen node", async () => {
    const h = makeHarness();
    const handlers = createFlowAgent({
      flow: menu({ maxDigits: 2 }),
      provider: {} as any,
      env: () => ({ AGENT_K: "k" }),
      effectsFactory: () => h.effects,
    });
    handlers.onSessionStart!({
      sessionId: "s1",
      env: {},
      channel: "sip",
    } as any);
    await flush();
    await handlers.onDtmf!({ sessionId: "s1", clientId: "c", digit: "1" });
    await handlers.onDtmf!({ sessionId: "s1", clientId: "c", digit: "2" });
    await flush();
    expect(spoken(h)).toEqual(["got"]);
    // unknown session: no throw
    await handlers.onDtmf!({ sessionId: "nope", clientId: "c", digit: "1" });
  });
});

describe("flow test harness", () => {
  it("scripts DTMF and records the digits the flow sends", async () => {
    const d = doc([
      {
        id: "ask",
        type: "listen",
        dtmf: { maxDigits: 3, terminator: "#" },
        next: "send",
        onNoInput: "ask",
      },
      {
        id: "send",
        type: "send_dtmf",
        digits: "{{last.digits}}#",
        next: "rec",
        onFailed: "fin",
      },
      {
        id: "rec",
        type: "recording",
        action: "start",
        next: "fin",
        onFailed: "fin",
      },
      { id: "fin", type: "end", reason: "ok" },
    ]);
    const run = createFlowTestRun(d);
    await run.start();
    const t = await run.dtmf("12#");
    expect(t.path).toEqual(["send", "rec", "fin"]);
    expect(run.sentDtmf).toEqual(["12#"]);
    expect(run.vars["last.source"]).toBe("dtmf");
    expect(t.ended).toEqual({ reason: "ok" });
  });

  it("createMockEffects answers recording ok and sendDtmf sent", async () => {
    const sentDtmf: string[] = [];
    const h = makeHarness();
    const fx = createMockEffects(
      h.effects,
      { version: 1, nodes: {} },
      { sentDtmf },
    );
    expect(await fx.recording!("stop")).toEqual({ ok: true });
    expect(await fx.sendDtmf!({ digits: "9" })).toBe("sent");
    expect(sentDtmf).toEqual(["9"]);
  });
});
