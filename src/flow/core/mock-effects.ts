import type { FlowEffects, FlowLlmEvent } from "./effects.js";
import type { FlowMockCase, FlowMocks } from "./mocks.js";
import type { FlowTraceEvent } from "./trace.js";

export type MockBaseEffects = Pick<
  FlowEffects,
  "speak" | "chat" | "end" | "trace" | "clock"
> &
  Partial<
    Pick<
      FlowEffects,
      | "log"
      | "beforeNode"
      | "getLanguage"
      | "getAppliedLanguage"
      | "projectVoiceLanguage"
      | "clientLanguage"
      | "voiceLanguageSwitchAvailable"
      | "sendText"
      | "sendPrivateReply"
      | "ignoreComments"
      | "sendCallButton"
      | "sendVoice"
      | "reply"
      | "sendButtons"
      | "sendList"
      | "sendMedia"
      | "sendTemplate"
      | "requestCallPermission"
    >
  >;

export interface MockEffectsOptions {
  /** Receives every digit string the flow sends with a `send_dtmf` node (answered `sent`). */
  sentDtmf?: string[];
  /** Receives every number the flow dials with a `dial` node (answered `answered`). */
  dialed?: string[];
  /** Which case answers a node. Default: the first one. */
  pick?: (nodeId: string, cases: FlowMockCase[]) => FlowMockCase | undefined;
}

function coded(code: string): Error {
  const err = new Error(code) as Error & { code: string };
  err.code = code;
  return err;
}

/**
 * Effects that answer `http`, `tool`, `llm` and `classify` from mock cases.
 * The interpreter does not pass node ids to effects, so the current node is
 * tracked from its `enter` trace events (child tool events carry `parent`).
 */
export function createMockEffects(
  base: MockBaseEffects,
  mocks: FlowMocks,
  opts: MockEffectsOptions = {},
): FlowEffects {
  let current = "";
  const pick = opts.pick ?? ((_id, cases) => cases[0]);

  function caseFor(nodeId: string = current): FlowMockCase {
    const cases = Object.hasOwn(mocks.nodes, nodeId)
      ? mocks.nodes[nodeId]
      : undefined;
    const c = cases && cases.length > 0 ? pick(nodeId, cases) : undefined;
    if (!c) throw coded("MOCK_MISSING");
    return c;
  }

  return {
    speak: (text, o) => base.speak(text, o),
    ...(base.chat ? { chat: (t: string) => base.chat!(t) } : {}),
    ...(base.sendText
      ? { sendText: (t: string, o: { turnId: string }) => base.sendText!(t, o) }
      : {}),
    ...(base.sendPrivateReply
      ? {
          sendPrivateReply: (t: string, o: { turnId: string }) =>
            base.sendPrivateReply!(t, o),
        }
      : {}),
    ...(base.ignoreComments
      ? {
          ignoreComments: (
            opts: { scope: "post" | "account"; days?: number },
            o: { turnId: string },
          ) => base.ignoreComments!(opts, o),
        }
      : {}),
    ...(base.sendCallButton
      ? {
          sendCallButton: (t: string, l: string, o: { turnId: string }) =>
            base.sendCallButton!(t, l, o),
        }
      : {}),
    ...(base.sendVoice
      ? {
          sendVoice: (
            t: string,
            v: string | undefined,
            o: { turnId: string },
          ) => base.sendVoice!(t, v, o),
        }
      : {}),
    ...(base.reply
      ? {
          reply: (
            t: string,
            m: "match" | "text" | "voice",
            o: { turnId: string },
          ) => base.reply!(t, m, o),
        }
      : {}),
    ...(base.sendButtons
      ? {
          sendButtons: (
            b: string,
            btns: { id: string; title: string }[],
            o: { turnId: string },
          ) => base.sendButtons!(b, btns, o),
        }
      : {}),
    ...(base.sendList
      ? {
          sendList: (
            l: Parameters<NonNullable<FlowEffects["sendList"]>>[0],
            o: { turnId: string },
          ) => base.sendList!(l, o),
        }
      : {}),
    ...(base.sendMedia
      ? {
          sendMedia: (
            m: Parameters<NonNullable<FlowEffects["sendMedia"]>>[0],
            o: { turnId: string },
          ) => base.sendMedia!(m, o),
        }
      : {}),
    ...(base.requestCallPermission
      ? {
          requestCallPermission: (
            r: { body?: string },
            o: { turnId: string },
          ) => base.requestCallPermission!(r, o),
        }
      : {}),
    ...(base.sendTemplate
      ? {
          sendTemplate: (
            t: Parameters<NonNullable<FlowEffects["sendTemplate"]>>[0],
            o: { turnId: string },
          ) => base.sendTemplate!(t, o),
        }
      : {}),
    end: (reason) => base.end(reason),
    ...(base.log ? { log: base.log.bind(base) } : {}),
    clock: base.clock,
    ...(base.getLanguage ? { getLanguage: () => base.getLanguage!() } : {}),
    ...(base.getAppliedLanguage
      ? { getAppliedLanguage: () => base.getAppliedLanguage!() }
      : {}),
    ...(base.clientLanguage
      ? { clientLanguage: (c: string) => base.clientLanguage!(c) }
      : {}),
    ...(base.voiceLanguageSwitchAvailable !== undefined
      ? { voiceLanguageSwitchAvailable: base.voiceLanguageSwitchAvailable }
      : {}),
    ...(base.projectVoiceLanguage
      ? { projectVoiceLanguage: () => base.projectVoiceLanguage!() }
      : {}),
    ...(base.beforeNode
      ? { beforeNode: (id: string) => base.beforeNode!(id) }
      : {}),
    trace(e: FlowTraceEvent) {
      if (e.phase === "enter" && e.parent === undefined) current = e.nodeId;
      base.trace(
        e.type === "route" && e.phase === "exit" && e.via === "classifier"
          ? { ...e, via: "mock" }
          : e,
      );
    },
    async recording() {
      return { ok: true };
    },
    async sendDtmf(req) {
      opts.sentDtmf?.push(req.digits);
      return "sent";
    },
    async dialClient(req) {
      opts.dialed?.push(req.to);
      return { result: "answered", clientId: "mock-dial" };
    },
    async setLanguage() {
      const cases = Object.hasOwn(mocks.nodes, current)
        ? mocks.nodes[current]
        : undefined;
      const c = cases && cases.length > 0 ? pick(current, cases) : undefined;
      if (c?.languageFails) return { ok: false, message: "mock" };
      return { ok: true, switched: true };
    },
    async http() {
      const h = caseFor().http;
      if (!h) throw coded("MOCK_MISSING");
      if ("error" in h) throw coded(h.error);
      return {
        status: h.status,
        ...(h.headers ? { headers: h.headers } : {}),
        body: h.body,
      };
    },
    async tool(source) {
      const c = caseFor();
      const m = source === "custom" ? c.tool : c.mcp;
      if (!m) throw coded("MOCK_MISSING");
      if ("error" in m) throw coded(m.error);
      if ("isError" in m) return { content: m.content, isError: true };
      return {
        content:
          typeof m.result === "string" ? m.result : JSON.stringify(m.result),
      };
    },
    llm(req) {
      const c = caseFor();
      const fn = (async function* (): AsyncGenerator<FlowLlmEvent> {
        const l = c.llm;
        if (!l) throw coded("MOCK_MISSING");
        if ("error" in l) throw coded(l.error);
        // v1: toolCalls are trace-only (child start/end events); no tool mocks
        // run, and the mocked text is the answer.
        for (const t of l.toolCalls ?? []) {
          yield { type: "tool", name: t.name, phase: "start" };
          yield { type: "tool", name: t.name, phase: "end", durationMs: 0 };
        }
        if (req.speak) yield { type: "sentence", text: l.text };
        yield { type: "done", text: l.text };
      })();
      return fn;
    },
    async classify() {
      const r = caseFor().route;
      if (!r) throw coded("MOCK_MISSING");
      if ("error" in r) throw coded(r.error);
      return { path: r.path };
    },
  };
}
