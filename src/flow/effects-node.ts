import {
  agentLog,
  endSession,
  pauseRecording,
  recordReply,
  resumeRecording,
  sendDtmf,
  dialClient,
  startRecording,
  stopRecording,
  reportFlowError,
  sendToClient,
  getAppliedVoiceLanguage,
  getProjectVoiceLanguage,
  getVoiceLanguage,
  getVoiceLanguageSwitchSettings,
  getClientVoice,
  prepareVoiceLanguage,
  setVoiceLanguage,
  speak,
} from "../runtime.js";
import type { ToolRegistry } from "../llm/mcp/tool-registry.js";
import type { LlmProvider } from "../llm/types.js";
import { createClassifier } from "./classify.js";
import type {
  FlowEffects,
  FlowHttpRequest,
  FlowHttpResponse,
} from "./core/effects.js";
import type { FlowTraceEvent } from "./core/trace.js";
import type { FlowModel } from "./core/types.js";
import { switchWithWaitMessage } from "./language-wait.js";
import { runLlmNode } from "./llm-node.js";

export const HTTP_MAX_RESPONSE_BYTES = 64 * 1024;

export type FlowLog = (
  level: "info" | "warn",
  message: string,
  fields: Record<string, unknown>,
  sessionId?: string,
) => void;

export interface NodeEffectsOptions {
  sessionId: string;
  env: Record<string, string | undefined>;
  /** Resolves (and caches) the provider for a model entry. */
  providerFor: (model: FlowModel) => LlmProvider;
  registry?: ToolRegistry | undefined;
  /** Awaited before the first tool use (project service readiness). */
  beforeTools?: () => Promise<void>;
  /** Default: `agentLog`. Every log line of the effects goes through it. */
  log?: FlowLog;
  fetchImpl?: typeof fetch;
  /** True when the runner can switch STT/TTS language for this session. */
  voiceLanguageSwitchAvailable?: boolean;
  /** Test injection: replaces the runtime `setVoiceLanguage`. */
  setVoiceLanguageImpl?: typeof setVoiceLanguage;
  /** Test injection: replaces the runtime `prepareVoiceLanguage`. */
  prepareVoiceLanguageImpl?: typeof prepareVoiceLanguage;
  /** Test injection: replaces the runtime `getVoiceLanguageSwitchSettings`. */
  languageSwitchSettingsImpl?: typeof getVoiceLanguageSwitchSettings;
  /** Test injection: replaces the runtime `speak` for the language wait message. */
  waitMessageSpeakImpl?: typeof speak;
  /** Test injection: the total wait of a language switch (default `FLOW_LANGUAGE_SWITCH_TOTAL_MS`). */
  languageSwitchTotalMs?: number;
}

function coded(code: string, message: string): Error {
  const err = new Error(message) as Error & { code: string };
  err.code = code;
  return err;
}

async function readCapped(res: Response, max: number): Promise<string> {
  const body = res.body;
  if (!body) return "";
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      void reader.cancel().catch(() => {});
      throw coded("HTTP_RESPONSE_TOO_LARGE", "response too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function exposedNames(source: string, tool: string): string[] {
  const clean = (n: string): string => {
    const out = n.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
    return out.length > 0 ? out : "_";
  };
  return [clean(tool), clean(`${source}__${tool}`)];
}

interface SpokenCaption {
  sessionId: string;
  /** The flow's turn id. */
  turnId: string;
  /** The id the client pairs the caption by. */
  id: string;
  text: string;
  pending: number;
  status: "completed" | "interrupted" | "cancelled" | "failed";
  closed: boolean;
}

/** One speak of the caption ended; the last one sends `assistant_done`. */
function settleCaption(c: SpokenCaption, status: string): void {
  // "unsupported": a runner without speak control; the audio still plays.
  if (
    c.status === "completed" &&
    status !== "played" &&
    status !== "unsupported"
  ) {
    c.status =
      status === "interrupted" || status === "cancelled" ? status : "failed";
  }
  c.pending--;
  if (c.pending > 0 || c.closed) return;
  c.closed = true;
  sendToClient(c.sessionId, {
    type: "assistant_done",
    turnId: c.id,
    text: c.text,
    spoken: true,
    status: c.status,
  });
}

/** Effects of a flow session wired to the agent runtime. */
export function createNodeEffects(o: NodeEffectsOptions): FlowEffects {
  const log: FlowLog =
    o.log ??
    ((level, message, fields, sessionId) =>
      agentLog(level, message, fields, sessionId));
  const doFetch = o.fetchImpl ?? fetch;
  const sid = o.sessionId;

  // The caption of spoken text: the same assistant_delta / assistant_done (spoken: true)
  // an LLM agent sends. One caption covers the speaks of a turn that overlap; a speak
  // after the caption was closed starts the next caption of that turn (`<turnId>:<n>`).
  let caption: SpokenCaption | undefined;
  let captionsOfTurn = 0;

  return {
    speak(text, so) {
      // A caption goes to every participant, so a targeted speak shows none.
      const shown = so.filler || so.audience === "target" ? "" : text.trim();
      let c: SpokenCaption | undefined;
      if (shown) {
        if (!caption || caption.turnId !== so.turnId) captionsOfTurn = 0;
        if (!caption || caption.closed || caption.turnId !== so.turnId) {
          const n = captionsOfTurn++;
          caption = {
            sessionId: sid,
            turnId: so.turnId,
            id: n === 0 ? so.turnId : `${so.turnId}:${n}`,
            text: "",
            pending: 0,
            status: "completed",
            closed: false,
          };
        }
        c = caption;
        c.text = c.text ? `${c.text} ${shown}` : shown;
        c.pending++;
        // Before the speak: the client pairs the text with the audio that follows.
        sendToClient(sid, {
          type: "assistant_delta",
          turnId: c.id,
          text: shown,
          spoken: true,
        });
      }
      const h = speak(sid, text, {
        interruptible: so.interruptible,
        turnId: so.turnId,
        ...(so.filler ? { kind: "filler" as const } : {}),
        ...(so.clientId !== undefined ? { clientId: so.clientId } : {}),
        ...(so.audience !== undefined ? { audience: so.audience } : {}),
      });
      const done = h.done.then((r) => ({ status: r.status }));
      if (c) {
        const cap = c;
        void done.then(
          (r) => settleCaption(cap, r.status),
          () => settleCaption(cap, "failed"),
        );
      }
      return {
        done,
        cancel: () => h.cancel(),
      };
    },
    chat(text, co) {
      sendToClient(sid, {
        type: "chat_reply",
        text,
        ...(co?.turnId ? { turnId: co.turnId } : {}),
      });
      // Text-only row on runners that support it; otherwise the runner writes the
      // agent row from a speak request (0.27.2 behaviour).
      if (
        recordReply(sid, text, co?.turnId ? { turnId: co.turnId } : undefined)
      )
        return undefined;
      const h = speak(
        sid,
        text,
        co?.turnId ? { turnId: co.turnId } : undefined,
      );
      return {
        done: h.done.then((r) => ({ status: r.status })),
        cancel: () => h.cancel(),
      };
    },
    async http(req: FlowHttpRequest, signal): Promise<FlowHttpResponse> {
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === "string") headers[k] = v;
        else {
          const secret = o.env[v.secret];
          if (secret === undefined || secret === "")
            throw coded("FLOW_SECRET_MISSING", "secret is not set");
          headers[k] = `${v.prefix}${secret}`;
        }
      }
      let body: string | undefined;
      if (req.body !== undefined && req.method !== "GET") {
        body = JSON.stringify(req.body);
        if (
          !Object.keys(headers).some((h) => h.toLowerCase() === "content-type")
        )
          headers["Content-Type"] = "application/json";
      }
      let res: Response;
      try {
        res = await doFetch(req.url, {
          method: req.method,
          headers,
          ...(body !== undefined ? { body } : {}),
          redirect: "manual",
          signal,
        });
      } catch {
        throw coded(
          signal.aborted ? "HTTP_TIMEOUT" : "HTTP_NETWORK",
          "request failed",
        );
      }
      if (res.status >= 300 && res.status < 400) {
        void res.body?.cancel().catch(() => {});
        throw coded("HTTP_REDIRECT_BLOCKED", "redirect blocked");
      }
      let text: string;
      try {
        text = await readCapped(res, HTTP_MAX_RESPONSE_BYTES);
      } catch (err) {
        if ((err as { code?: string }).code) throw err;
        throw coded(
          signal.aborted ? "HTTP_TIMEOUT" : "HTTP_NETWORK",
          "response read failed",
        );
      }
      let parsed: unknown = text;
      try {
        parsed = JSON.parse(text);
      } catch {
        // not JSON: keep the text
      }
      return { status: res.status, body: parsed };
    },
    async tool(source, tool, args, signal, to) {
      await o.beforeTools?.();
      const reg = o.registry;
      if (!reg) return { content: "no tools available", isError: true };
      const names = new Set(exposedNames(source, tool));
      const entry = reg
        .list()
        .find((e) => e.owner === source && names.has(e.spec.name));
      if (!entry)
        return { content: `tool ${tool} is not available`, isError: true };
      return reg.call(entry.spec.name, args, {
        signal,
        timeoutMs: to?.timeoutMs ?? 15_000,
        sessionId: sid,
      });
    },
    llm(req, signal) {
      const provider = o.providerFor(req.model);
      const run = async function* () {
        if (req.tools !== "none") await o.beforeTools?.();
        yield* runLlmNode(provider, o.registry, req, signal, {
          sessionId: sid,
          log: (level, message, fields) => log(level, message, fields, sid),
        });
      };
      return run();
    },
    classify(req, signal) {
      return createClassifier(o.providerFor(req.model))(req, signal);
    },
    getLanguage: () => getVoiceLanguage(sid),
    getAppliedLanguage: () => getAppliedVoiceLanguage(sid),
    projectVoiceLanguage: () => getProjectVoiceLanguage(sid),
    clientLanguage: (clientId) => {
      const tts = getClientVoice(sid, clientId)?.tts?.language;
      return tts ?? getVoiceLanguage(sid, clientId);
    },
    ...(o.voiceLanguageSwitchAvailable !== undefined
      ? { voiceLanguageSwitchAvailable: o.voiceLanguageSwitchAvailable }
      : {}),
    async setLanguage(language, signal, lo) {
      if (o.voiceLanguageSwitchAvailable !== true) {
        log("info", "language_switch_skipped", { language }, sid);
        return { ok: true, switched: false };
      }
      const settings = (
        o.languageSwitchSettingsImpl ?? getVoiceLanguageSwitchSettings
      )(sid);
      // A runner without switch settings never answers a prepare: switch directly.
      if (settings !== undefined)
        return switchWithWaitMessage(
          {
            sessionId: sid,
            prepare: o.prepareVoiceLanguageImpl ?? prepareVoiceLanguage,
            setVoiceLanguage: o.setVoiceLanguageImpl ?? setVoiceLanguage,
            speak: o.waitMessageSpeakImpl ?? speak,
            settings,
            fromLanguage: lo?.from ?? getVoiceLanguage(sid, lo?.client),
            log: (message, fields) => log("info", message, fields, sid),
            ...(o.languageSwitchTotalMs !== undefined
              ? { totalMs: o.languageSwitchTotalMs }
              : {}),
          },
          language,
          signal,
          lo?.client,
        );
      const r = await (o.setVoiceLanguageImpl ?? setVoiceLanguage)(sid, {
        language,
        scope: "both",
        ...(lo?.client !== undefined ? { clientId: lo.client } : {}),
      });
      if (!r.ok)
        return { ok: false, message: r.message ?? r.reason ?? "switch failed" };
      return { ok: true, switched: true };
    },
    async recording(action) {
      const impl = {
        start: startRecording,
        pause: pauseRecording,
        resume: resumeRecording,
        stop: stopRecording,
      }[action];
      const r = await impl(sid);
      return {
        ok: r.ok,
        ...(r.reason !== undefined ? { reason: r.reason } : {}),
      };
    },
    sendDtmf(req) {
      return sendDtmf(sid, {
        digits: req.digits,
        ...(req.clientId !== undefined ? { clientId: req.clientId } : {}),
      });
    },
    dialClient(req) {
      return dialClient(sid, {
        to: req.to,
        ...(req.timeoutMs !== undefined ? { timeoutMs: req.timeoutMs } : {}),
      });
    },
    end(reason) {
      log("info", "flow_end", { reason }, sid);
      endSession(sid, { reason });
    },
    log(level, message, fields) {
      log(level, message, fields, sid);
    },
    flowError(e) {
      reportFlowError(sid, e);
    },
    trace(e: FlowTraceEvent) {
      // Metadata only: ids, types, edges, durations, error codes, variable
      // names and token counts. Never `e.vars`, values or transcripts.
      log(
        "info",
        "flow_step",
        {
          nodeId: e.nodeId,
          type: e.type,
          phase: e.phase,
          seq: e.seq,
          ...(e.edge !== undefined ? { edge: e.edge } : {}),
          ...(e.via !== undefined ? { via: e.via } : {}),
          ...(e.durationMs !== undefined ? { durationMs: e.durationMs } : {}),
          ...(e.varsChanged ? { varsChanged: e.varsChanged } : {}),
          ...(e.error !== undefined ? { error: e.error } : {}),
          ...(e.parent !== undefined ? { parent: e.parent } : {}),
          ...(e.tool !== undefined ? { tool: e.tool } : {}),
          ...(e.tokens ? { tokens: e.tokens } : {}),
        },
        sid,
      );
      if (e.type === "route" && e.phase === "exit") {
        log(
          "info",
          "flow_route",
          {
            nodeId: e.nodeId,
            ...(e.edge !== undefined && e.error === undefined
              ? { path: e.edge }
              : {}),
            ...(e.via !== undefined ? { via: e.via } : {}),
            ...(e.durationMs !== undefined ? { latencyMs: e.durationMs } : {}),
            ...(e.error !== undefined ? { error: e.error } : {}),
            ...(e.tokens ? { tokens: e.tokens } : {}),
          },
          sid,
        );
      }
    },
    clock: {
      now: () => Date.now(),
      setTimeout(fn, ms) {
        const t = setTimeout(fn, ms);
        return () => clearTimeout(t);
      },
    },
  };
}
