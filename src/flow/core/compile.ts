import { compileRuleGroup, type FlowLookup } from "./conditions.js";
import { parseTemplate, type TemplatePart } from "./template.js";
import { isoDurationMs } from "./channel-support.js";
import { FLOW_DEFAULT_CHANNELS } from "./types.js";
import type {
  FlowChannel,
  FlowDocument,
  FlowHttpHeader,
  FlowModel,
  FlowNode,
} from "./types.js";

export type CompiledValue =
  | { kind: "tpl"; parts: TemplatePart[] }
  | { kind: "array"; items: CompiledValue[] }
  | { kind: "object"; entries: [string, CompiledValue][] }
  | { kind: "literal"; value: unknown };

export function compileValue(v: unknown): CompiledValue {
  if (typeof v === "string") return { kind: "tpl", parts: parseTemplate(v) };
  if (Array.isArray(v)) return { kind: "array", items: v.map(compileValue) };
  if (v && typeof v === "object") {
    return {
      kind: "object",
      entries: Object.entries(v as Record<string, unknown>).map(([k, x]) => [
        k,
        compileValue(x),
      ]),
    };
  }
  return { kind: "literal", value: v };
}

export function renderValue(
  v: CompiledValue,
  render: (parts: TemplatePart[]) => string,
): unknown {
  switch (v.kind) {
    case "tpl":
      return render(v.parts);
    case "array":
      return v.items.map((i) => renderValue(i, render));
    case "object":
      return Object.fromEntries(
        v.entries.map(([k, x]) => [k, renderValue(x, render)]),
      );
    default:
      return v.value;
  }
}

/** Lower-case, trim, collapse spaces, strip trailing `.!?`. */
export function normalizeUtterance(s: string): string {
  const t = s.toLowerCase().replace(/\s+/g, " ").trim();
  // Linear scan instead of /[.!?]+$/: that regex is quadratic on long runs of
  // punctuation that do not end the string, and this runs on caller text.
  let end = t.length;
  while (end > 0 && ".!?".includes(t[end - 1]!)) end--;
  return t.slice(0, end).trim();
}

export interface CompiledRoutePath {
  id: string;
  examples: string[];
  exampleSet: Set<string>;
  keywords: Set<string>;
  next: number;
}

export type CompiledHeader =
  | { kind: "tpl"; parts: TemplatePart[] }
  | { kind: "secret"; secret: string; prefix: string };

export type CompiledNode = CompiledNodeBody & {
  /** Name of the sub-flow that holds the node; `id` is then `<flow>/<id>`. */
  scope?: string;
};

type CompiledNodeBody =
  | {
      type: "speak";
      id: string;
      text: TemplatePart[];
      translations: Record<string, TemplatePart[]> | undefined;
      interruptible: boolean;
      client: TemplatePart[] | undefined;
      audience: "all" | "target" | undefined;
      next: number;
    }
  | {
      type: "listen";
      id: string;
      timeoutMs: number;
      dtmf:
        | {
            maxDigits: number;
            terminator: string | undefined;
            timeoutMs: number;
          }
        | undefined;
      next: number;
      onNoInput: number;
    }
  | {
      type: "recording";
      id: string;
      action: "start" | "pause" | "resume" | "stop";
      next: number;
      onFailed: number;
    }
  | {
      type: "dial";
      id: string;
      to: TemplatePart[];
      timeoutMs: number | undefined;
      next: number;
      onBusy: number;
      onNoAnswer: number;
      onFailed: number;
    }
  | {
      type: "send_dtmf";
      id: string;
      digits: TemplatePart[];
      client: TemplatePart[] | undefined;
      next: number;
      onFailed: number;
    }
  | { type: "wait"; id: string; ms: number; next: number }
  | {
      type: "route";
      id: string;
      input: TemplatePart[];
      paths: CompiledRoutePath[];
      onNone: number;
      onError: number | undefined;
      timeoutMs: number;
      model: string | undefined;
      historyTurns: number;
    }
  | {
      type: "condition";
      id: string;
      test: (lookup: FlowLookup) => boolean;
      then: number;
      else: number;
    }
  | {
      type: "decision";
      id: string;
      branches: {
        id: string;
        test: (lookup: FlowLookup) => boolean;
        next: number;
      }[];
      default: number;
    }
  | {
      type: "set";
      id: string;
      assign: { name: string; value: TemplatePart[] | number | boolean }[];
      next: number;
    }
  | {
      type: "http";
      id: string;
      method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
      url: TemplatePart[];
      headers: [string, CompiledHeader][];
      body: CompiledValue | undefined;
      map: [string, string][];
      timeoutMs: number;
      next: number;
      onError: number | undefined;
    }
  | {
      type: "mcp";
      id: string;
      source: string;
      tool: string;
      args: CompiledValue | undefined;
      map: [string, string][];
      timeoutMs: number;
      next: number;
      onError: number | undefined;
    }
  | {
      type: "tool";
      id: string;
      tool: string;
      args: CompiledValue | undefined;
      map: [string, string][];
      saveAs: string | undefined;
      timeoutMs: number;
      next: number;
      onError: number | undefined;
    }
  | {
      type: "llm";
      id: string;
      instructions: TemplatePart[];
      send: "conversation" | "message";
      message: TemplatePart[] | undefined;
      historyTurns: number | undefined;
      model: string | undefined;
      speak: boolean;
      saveAs: string | undefined;
      tools: "none" | "all" | string[];
      maxRounds: number;
      filler: { text: string; afterMs: number } | undefined;
      next: number;
      onError: number | undefined;
    }
  | {
      type: "end";
      id: string;
      reason: string;
      text: TemplatePart[] | undefined;
      translations: Record<string, TemplatePart[]> | undefined;
    }
  | {
      type: "subflow";
      id: string;
      flow: string;
      language: TemplatePart[] | undefined;
      start: number;
      inputs: [string, CompiledValue][];
      outputs: [string, string][];
      next: number;
      onError: number | undefined;
    }
  | {
      type: "loop";
      id: string;
      flow: string;
      language: TemplatePart[] | undefined;
      start: number;
      times: number | TemplatePart[];
      until: ((lookup: FlowLookup) => boolean) | undefined;
      inputs: [string, CompiledValue][];
      outputs: [string, string][];
      next: number;
      onError: number | undefined;
    }
  | { type: "exit"; id: string }
  | {
      type: "trigger_entry";
      id: string;
      name: string;
      /** Main-flow target, or the sub-flow's start when `flow` is set. */
      next: number;
      /** Sub-flow run first; its `exit` ends the conversation. */
      flow: string | undefined;
    }
  | {
      type: "channel_entry";
      id: string;
      channel: FlowChannel;
      /** Main-flow target, or the sub-flow's start when `flow` is set. */
      next: number;
      /** Sub-flow run first; its `exit` ends the conversation. */
      flow: string | undefined;
    }
  | {
      type: "msg_send_text";
      id: string;
      text: TemplatePart[];
      next: number;
      onError: number | undefined;
    }
  | {
      type: "msg_private_reply";
      id: string;
      text: TemplatePart[];
      next: number;
      onError: number | undefined;
    }
  | {
      type: "msg_ignore_comments";
      id: string;
      /** Not `scope`: compiled nodes carry their sub-flow name there. */
      ignoreScope: "post" | "account";
      days: number | undefined;
      next: number;
      onError: number | undefined;
    }
  | {
      type: "tg_call_button";
      id: string;
      text: TemplatePart[];
      buttonLabel: TemplatePart[];
      next: number;
      onError: number | undefined;
    }
  | {
      type: "msg_send_voice";
      id: string;
      text: TemplatePart[];
      voice: TemplatePart[] | undefined;
      next: number;
      onError: number | undefined;
    }
  | {
      type: "msg_reply";
      id: string;
      text: TemplatePart[];
      mode: TemplatePart[];
      next: number;
      onError: number | undefined;
    }
  | {
      type: "msg_buttons";
      id: string;
      body: TemplatePart[];
      buttons: { id: string; title: TemplatePart[]; next: number }[];
      onOther: number;
      timeoutMs: number | undefined;
      onNoInput: number | undefined;
      onError: number | undefined;
    }
  | {
      type: "msg_list";
      id: string;
      body: TemplatePart[];
      buttonText: TemplatePart[];
      sections: {
        title: TemplatePart[] | undefined;
        rows: {
          id: string;
          title: TemplatePart[];
          description: TemplatePart[] | undefined;
          next: number;
        }[];
      }[];
      onOther: number;
      timeoutMs: number | undefined;
      onNoInput: number | undefined;
      onError: number | undefined;
    }
  | {
      type: "msg_media";
      id: string;
      url: TemplatePart[];
      mediaType: "image" | "document";
      caption: TemplatePart[] | undefined;
      next: number;
      onError: number | undefined;
    }
  | {
      type: "wa_call_permission";
      id: string;
      body: TemplatePart[] | undefined;
      next: number;
      onError: number | undefined;
    }
  | {
      type: "wa_template";
      id: string;
      name: TemplatePart[];
      language: TemplatePart[];
      parameters: TemplatePart[][] | Record<string, TemplatePart[]> | undefined;
      next: number;
      onError: number | undefined;
    }
  | {
      type: "msg_listen";
      id: string;
      saveAs: string | undefined;
      /** Undefined: waits without a deadline. */
      timeoutMs: number | undefined;
      next: number;
      onNoInput: number | undefined;
    };

export interface CompiledSubflow {
  start: number;
  shared: boolean;
  /** Input and variable defaults of an isolated sub-flow. */
  defaults: Record<string, unknown>;
  outputs: string[];
  onError?: number;
}

export interface CompiledFlow {
  nodes: CompiledNode[];
  start: number;
  /** Channels the `start` entry serves. */
  channels: FlowChannel[];
  /** Entry node index per channel (`channel_entry`). */
  entries: Partial<Record<FlowChannel, number>>;
  /** Entry node index per trigger entry name (`trigger_entry`). */
  triggerEntries: Map<string, number>;
  indexOf: Map<string, number>;
  models: Record<string, FlowModel>;
  defaults: Record<string, unknown>;
  subflows: Record<string, CompiledSubflow>;
  errorSubflow?: string;
  /** Base language of the flow (ISO 639-1), if declared. */
  language?: string;
  /**
   * Indices of nodes whose `onError` is their scope's default (the flow-wide
   * or the sub-flow's `onError`), not an error target of their own.
   */
  defaultedError: Set<number>;
}

function compileHeader(h: FlowHttpHeader): CompiledHeader {
  if (typeof h === "string") return { kind: "tpl", parts: parseTemplate(h) };
  return { kind: "secret", secret: h.secret, prefix: h.prefix ?? "" };
}

function resolveModels(flow: FlowDocument): Record<string, FlowModel> {
  const out: Record<string, FlowModel> = {};
  for (const name of Object.keys(flow.models)) {
    let entry = flow.models[name];
    const seen = new Set<string>([name]);
    while (entry && "use" in entry) {
      if (seen.has(entry.use)) throw new Error(`model cycle at "${entry.use}"`);
      seen.add(entry.use);
      entry = flow.models[entry.use];
    }
    if (!entry) throw new Error(`model "${name}" resolves to nothing`);
    out[name] = entry as FlowModel;
  }
  return out;
}

/** Compiles a validated flow. `ui` is ignored. */
export function compileFlow(flow: FlowDocument): CompiledFlow {
  const indexOf = new Map<string, number>();
  const subflowDocs = Object.entries(flow.subflows ?? {});
  let offset = 0;
  flow.nodes.forEach((n, i) => indexOf.set(n.id, offset + i));
  offset += flow.nodes.length;
  for (const [name, sf] of subflowDocs) {
    sf.nodes.forEach((n, i) => indexOf.set(`${name}/${n.id}`, offset + i));
    offset += sf.nodes.length;
  }
  const pairs = (m: Record<string, string> | undefined): [string, string][] =>
    m ? Object.entries(m) : [];

  const subflowStart = (name: string): number => {
    const sf = flow.subflows?.[name];
    const i = sf ? indexOf.get(`${name}/${sf.start}`) : undefined;
    if (i === undefined) throw new Error(`unknown sub-flow "${name}"`);
    return i;
  };

  const defaultedError = new Set<number>();
  /** Set by `errTarget` when a node took its scope's default error target. */
  let usedScopeDefault = false;
  /** `scope` is the sub-flow name, or undefined for the main flow. */
  const compileNode = (
    n: FlowNode,
    scope: string | undefined,
  ): CompiledNode => {
    const ix = (id: string): number => {
      const key = scope === undefined ? id : `${scope}/${id}`;
      const i = indexOf.get(key);
      if (i === undefined) throw new Error(`unknown node "${key}"`);
      return i;
    };
    const compileTranslations = (
      m: Record<string, string> | undefined,
    ): Record<string, TemplatePart[]> | undefined =>
      m === undefined
        ? undefined
        : Object.fromEntries(
            Object.entries(m).map(([k, v]) => [k, parseTemplate(v)]),
          );
    const fallback =
      scope === undefined ? flow.onError : flow.subflows?.[scope]?.onError;
    const errTarget = (id: string | undefined): number | undefined => {
      if (id === undefined && fallback !== undefined) usedScopeDefault = true;
      const t = id ?? fallback;
      return t === undefined ? undefined : ix(t);
    };
    const callInputs = (
      m: Record<string, string | number | boolean> | undefined,
    ): [string, CompiledValue][] =>
      Object.entries(m ?? {}).map(([k, v]) => [k, compileValue(v)]);
    switch (n.type) {
      case "speak":
        return {
          type: "speak",
          id: n.id,
          text: parseTemplate(n.text),
          translations: compileTranslations(n.translations),
          interruptible: n.interruptible ?? true,
          client: n.client === undefined ? undefined : parseTemplate(n.client),
          audience: n.audience,
          next: ix(n.next),
        };
      case "listen":
        return {
          type: "listen",
          id: n.id,
          timeoutMs: n.timeoutMs ?? 8000,
          dtmf:
            n.dtmf === undefined
              ? undefined
              : {
                  maxDigits: n.dtmf.maxDigits ?? 1,
                  terminator: n.dtmf.terminator,
                  timeoutMs: n.dtmf.timeoutMs ?? 5000,
                },
          next: ix(n.next),
          onNoInput: ix(n.onNoInput),
        };
      case "recording":
        return {
          type: "recording",
          id: n.id,
          action: n.action,
          next: ix(n.next),
          onFailed: ix(n.onFailed),
        };
      case "send_dtmf":
        return {
          type: "send_dtmf",
          id: n.id,
          digits: parseTemplate(n.digits),
          client: n.client === undefined ? undefined : parseTemplate(n.client),
          next: ix(n.next),
          onFailed: ix(n.onFailed),
        };
      case "dial":
        return {
          type: "dial",
          id: n.id,
          to: parseTemplate(n.to),
          timeoutMs: n.timeoutMs,
          next: ix(n.next),
          onBusy: ix(n.onBusy ?? n.onFailed),
          onNoAnswer: ix(n.onNoAnswer ?? n.onFailed),
          onFailed: ix(n.onFailed),
        };
      case "wait":
        return { type: "wait", id: n.id, ms: n.ms, next: ix(n.next) };
      case "route":
        return {
          type: "route",
          id: n.id,
          input: parseTemplate(n.input ?? "{{last.transcript}}"),
          paths: n.paths.map((p) => ({
            id: p.id,
            examples: p.examples,
            exampleSet: new Set(p.examples.map(normalizeUtterance)),
            keywords: new Set(
              (p.keywords ?? []).map((k) => k.trim().toLowerCase()),
            ),
            next: ix(p.next),
          })),
          onNone: ix(n.onNone),
          onError: errTarget(n.onError),
          timeoutMs: n.timeoutMs ?? 3000,
          model: n.model,
          historyTurns: n.historyTurns ?? 0,
        };
      case "condition":
        return {
          type: "condition",
          id: n.id,
          test: compileRuleGroup(n.rules),
          then: ix(n.then),
          else: ix(n.else),
        };
      case "decision":
        return {
          type: "decision",
          id: n.id,
          branches: n.branches.map((b) => ({
            id: b.id,
            test: compileRuleGroup(b.rules),
            next: ix(b.next),
          })),
          default: ix(n.default),
        };
      case "set":
        return {
          type: "set",
          id: n.id,
          assign: Object.entries(n.assign).map(([name, v]) => ({
            name,
            value: typeof v === "string" ? parseTemplate(v) : v,
          })),
          next: ix(n.next),
        };
      case "http":
        return {
          type: "http",
          id: n.id,
          method: n.method,
          url: parseTemplate(n.url),
          headers: Object.entries(n.headers ?? {}).map(([k, h]) => [
            k,
            compileHeader(h),
          ]),
          body: n.body === undefined ? undefined : compileValue(n.body),
          map: pairs(n.map),
          timeoutMs: n.timeoutMs ?? 5000,
          next: ix(n.next),
          onError: errTarget(n.onError),
        };
      case "mcp":
        return {
          type: "mcp",
          id: n.id,
          source: n.source,
          tool: n.tool,
          args: n.args === undefined ? undefined : compileValue(n.args),
          map: pairs(n.map),
          timeoutMs: n.timeoutMs ?? 15000,
          next: ix(n.next),
          onError: errTarget(n.onError),
        };
      case "tool":
        return {
          type: "tool",
          id: n.id,
          tool: n.tool,
          args: n.args === undefined ? undefined : compileValue(n.args),
          map: pairs(n.map),
          saveAs: n.saveAs,
          timeoutMs: n.timeoutMs ?? 15000,
          next: ix(n.next),
          onError: errTarget(n.onError),
        };
      case "llm":
        return {
          type: "llm",
          id: n.id,
          instructions: parseTemplate(n.instructions),
          send: n.send,
          message:
            n.message === undefined ? undefined : parseTemplate(n.message),
          historyTurns: n.historyTurns,
          model: n.model,
          speak: n.speak ?? false,
          saveAs: n.saveAs,
          tools: n.tools ?? "none",
          maxRounds: n.maxRounds ?? 5,
          filler: n.filler,
          next: ix(n.next),
          onError: errTarget(n.onError),
        };
      case "end":
        return {
          type: "end",
          id: n.id,
          reason: n.reason,
          text: n.text === undefined ? undefined : parseTemplate(n.text),
          translations: compileTranslations(n.translations),
        };
      case "subflow":
        return {
          type: "subflow",
          id: n.id,
          flow: n.flow,
          language:
            n.language === undefined ? undefined : parseTemplate(n.language),
          start: subflowStart(n.flow),
          inputs: callInputs(n.inputs),
          outputs: pairs(n.outputs),
          next: ix(n.next),
          onError: errTarget(n.onError),
        };
      case "loop":
        return {
          type: "loop",
          id: n.id,
          flow: n.flow,
          language:
            n.language === undefined ? undefined : parseTemplate(n.language),
          start: subflowStart(n.flow),
          times: typeof n.times === "number" ? n.times : parseTemplate(n.times),
          until: n.until === undefined ? undefined : compileRuleGroup(n.until),
          inputs: callInputs(n.inputs),
          outputs: pairs(n.outputs),
          next: ix(n.next),
          onError: errTarget(n.onError),
        };
      case "exit":
        return { type: "exit", id: n.id };
      case "channel_entry":
        return {
          type: "channel_entry",
          id: n.id,
          channel: n.channel,
          next: n.subflow !== undefined ? subflowStart(n.subflow) : ix(n.next!),
          flow: n.subflow,
        };
      case "trigger_entry":
        return {
          type: "trigger_entry",
          id: n.id,
          name: n.name,
          next: n.subflow !== undefined ? subflowStart(n.subflow) : ix(n.next!),
          flow: n.subflow,
        };
      case "msg_send_text":
        return {
          type: "msg_send_text",
          id: n.id,
          text: parseTemplate(n.text),
          next: ix(n.next),
          onError: errTarget(n.onError),
        };
      case "msg_private_reply":
        return {
          type: "msg_private_reply",
          id: n.id,
          text: parseTemplate(n.text),
          next: ix(n.next),
          onError: errTarget(n.onError),
        };
      case "msg_ignore_comments":
        return {
          type: "msg_ignore_comments",
          id: n.id,
          ignoreScope: n.scope ?? "post",
          days: n.days,
          next: ix(n.next),
          onError: errTarget(n.onError),
        };
      case "tg_call_button":
        return {
          type: "tg_call_button",
          id: n.id,
          text: parseTemplate(n.text),
          buttonLabel: parseTemplate(n.buttonLabel),
          next: ix(n.next),
          onError: errTarget(n.onError),
        };
      case "msg_send_voice":
        return {
          type: "msg_send_voice",
          id: n.id,
          text: parseTemplate(n.text),
          voice: n.voice === undefined ? undefined : parseTemplate(n.voice),
          next: ix(n.next),
          onError: errTarget(n.onError),
        };
      case "msg_reply":
        return {
          type: "msg_reply",
          id: n.id,
          text: parseTemplate(n.text),
          mode: parseTemplate(n.mode),
          next: ix(n.next),
          onError: errTarget(n.onError),
        };
      case "msg_buttons":
        return {
          type: "msg_buttons",
          id: n.id,
          body: parseTemplate(n.body),
          buttons: n.buttons.map((b) => ({
            id: b.id,
            title: parseTemplate(b.title),
            next: ix(b.next),
          })),
          onOther: ix(n.onOther),
          timeoutMs:
            (n.timeout === undefined ? null : isoDurationMs(n.timeout)) ??
            undefined,
          onNoInput: n.onNoInput === undefined ? undefined : ix(n.onNoInput),
          onError: errTarget(n.onError),
        };
      case "msg_list":
        return {
          type: "msg_list",
          id: n.id,
          body: parseTemplate(n.body),
          buttonText: parseTemplate(n.buttonText),
          sections: n.sections.map((sec) => ({
            title:
              sec.title === undefined ? undefined : parseTemplate(sec.title),
            rows: sec.rows.map((r) => ({
              id: r.id,
              title: parseTemplate(r.title),
              description:
                r.description === undefined
                  ? undefined
                  : parseTemplate(r.description),
              next: ix(r.next),
            })),
          })),
          onOther: ix(n.onOther),
          timeoutMs:
            (n.timeout === undefined ? null : isoDurationMs(n.timeout)) ??
            undefined,
          onNoInput: n.onNoInput === undefined ? undefined : ix(n.onNoInput),
          onError: errTarget(n.onError),
        };
      case "msg_media":
        return {
          type: "msg_media",
          id: n.id,
          url: parseTemplate(n.url),
          mediaType: n.mediaType,
          caption:
            n.caption === undefined ? undefined : parseTemplate(n.caption),
          next: ix(n.next),
          onError: errTarget(n.onError),
        };
      case "wa_call_permission":
        return {
          type: "wa_call_permission",
          id: n.id,
          body: n.body === undefined ? undefined : parseTemplate(n.body),
          next: ix(n.next),
          onError: errTarget(n.onError),
        };
      case "wa_template":
        return {
          type: "wa_template",
          id: n.id,
          name: parseTemplate(n.name),
          language: parseTemplate(n.language),
          parameters: Array.isArray(n.parameters)
            ? n.parameters.map((p) => parseTemplate(p))
            : n.parameters === undefined
              ? undefined
              : Object.fromEntries(
                  Object.entries(n.parameters).map(([k, v]) => [
                    k,
                    parseTemplate(v),
                  ]),
                ),
          next: ix(n.next),
          onError: errTarget(n.onError),
        };
      case "msg_listen": {
        const ms =
          n.timeout === undefined ? undefined : isoDurationMs(n.timeout);
        return {
          type: "msg_listen",
          id: n.id,
          saveAs: n.saveAs,
          timeoutMs: ms ?? undefined,
          next: ix(n.next),
          onNoInput: n.onNoInput === undefined ? undefined : ix(n.onNoInput),
        };
      }
    }
  };

  const compileScope = (
    nodes: FlowNode[],
    scope: string | undefined,
  ): CompiledNode[] =>
    nodes.map((n) => {
      usedScopeDefault = false;
      const c = compileNode(n, scope);
      if (usedScopeDefault)
        defaultedError.add(
          indexOf.get(scope === undefined ? n.id : `${scope}/${n.id}`)!,
        );
      return scope === undefined ? c : { ...c, id: `${scope}/${n.id}`, scope };
    });

  const subflows: Record<string, CompiledSubflow> = {};
  for (const [name, sf] of subflowDocs) {
    const defaults: Record<string, unknown> = {};
    if (!sf.shareVariables) {
      for (const [k, v] of Object.entries(sf.variables ?? {}))
        if (v.default !== undefined) defaults[k] = v.default;
      for (const [k, v] of Object.entries(sf.inputs ?? {}))
        if (v.default !== undefined) defaults[k] = v.default;
    }
    subflows[name] = {
      start: subflowStart(name),
      shared: sf.shareVariables === true,
      defaults,
      outputs: sf.outputs ?? [],
      ...(sf.onError !== undefined
        ? { onError: indexOf.get(`${name}/${sf.onError}`)! }
        : {}),
    };
  }

  const defaults: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(flow.variables ?? {})) {
    if (v.default !== undefined) defaults[k] = v.default;
  }

  const nodes = compileScope(flow.nodes, undefined);
  for (const [name, sf] of subflowDocs)
    nodes.push(...compileScope(sf.nodes, name));

  const entries: Partial<Record<FlowChannel, number>> = {};
  const triggerEntries = new Map<string, number>();
  for (const n of flow.nodes) {
    if (n.type === "channel_entry") entries[n.channel] = indexOf.get(n.id)!;
    if (n.type === "trigger_entry")
      triggerEntries.set(n.name, indexOf.get(n.id)!);
  }

  return {
    nodes,
    start: indexOf.get(flow.start)!,
    channels: [...(flow.channels ?? FLOW_DEFAULT_CHANNELS)],
    entries,
    triggerEntries,
    indexOf,
    models: resolveModels(flow),
    defaults,
    subflows,
    defaultedError,
    ...(flow.language !== undefined ? { language: flow.language } : {}),
    ...(flow.errorSubflow !== undefined
      ? { errorSubflow: flow.errorSubflow }
      : {}),
  };
}
