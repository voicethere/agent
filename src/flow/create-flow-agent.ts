import {
  agentLog,
  getMessagingInboundFlowState,
  isMessagingSession,
  isVoiceLanguageSwitchAvailable,
  parseChatText,
  prepareVoiceLanguage,
  reply as messagingReply,
  sendButtons as messagingSendButtons,
  sendCallButton as messagingSendCallButton,
  sendList as messagingSendList,
  sendMedia as messagingSendMedia,
  requestCallPermission as messagingRequestCallPermission,
  sendTemplate as messagingSendTemplate,
  sendPrivateReply as messagingSendPrivateReply,
  ignoreComments as messagingIgnoreComments,
  sendText as messagingSendText,
  sendVoice as messagingSendVoice,
  setMessagingStateProvider,
} from "../runtime.js";
import type { AgentHandlers, SessionContext } from "../runtime.js";
import type { MessageContext } from "../messaging.js";
import type { CallInfo } from "../protocol.js";
import { LLM_AGENT_CONFIG_DEFAULTS } from "../llm/agent/config.js";
import { buildToolRegistry } from "../llm/agent/build-tool-registry.js";
import { toLlmImage } from "../llm/image.js";
import { createLlmProvider } from "../llm/providers.js";
import type { McpToolSource } from "../llm/mcp/mcp-tool-source.js";
import type { McpToolSourceOptions } from "../llm/mcp/mcp-tool-source.js";
import type { CustomTool, ToolRegistry } from "../llm/mcp/tool-registry.js";
import type { LlmProvider, LlmProviderModule } from "../llm/types.js";
import { compileFlow } from "./core/compile.js";
import type { FlowEffects } from "./core/effects.js";
import {
  FLOW_TRIGGER_ENTRY_MISSING,
  FlowSession,
  flowEntryIndex,
  isFlowSnapshotV1,
  type FlowTriggerTurn,
  type UserInputOptions,
} from "./core/interpreter.js";
import { migrateFlow } from "./core/migrate.js";
import { createMockEffects } from "./core/mock-effects.js";
import { validateMocks } from "./core/mocks.js";
import type { FlowMocks } from "./core/mocks.js";
import { isIsoLanguage } from "./core/language.js";
import type { FlowChannel, FlowDocument, FlowModel } from "./core/types.js";
import { validateFlow } from "./core/validate.js";
import { createNodeEffects } from "./effects-node.js";
import type { NodeEffectsOptions } from "./effects-node.js";

const D = LLM_AGENT_CONFIG_DEFAULTS;

export interface CreateFlowAgentOptions {
  /** The parsed `voicethere.flow.json`. Migrated, validated and compiled here. */
  flow: unknown;
  /** Custom tools (`defineTool`) that `llm` nodes may offer. */
  tools?: CustomTool[];
  /** Provider SDK modules, e.g. `[openai]` from `@voicethere/agent/llm/openai`. */
  providers?: readonly LlmProviderModule[];
  /** Environment used to resolve secrets. Default `process.env`. */
  env?: () => Record<string, string | undefined>;
  /** Test injection for MCP tool sources. */
  sourceFactory?: (opts: McpToolSourceOptions) => McpToolSource;
  /** Test injection: replaces the runtime-backed effects. */
  effectsFactory?: (opts: NodeEffectsOptions) => FlowEffects;
  /** Test injection: one provider for every model. */
  provider?: LlmProvider;
  /**
   * Local and test use only: answers http / mcp / llm / route from mock cases
   * (parsed `voicethere.flow.mocks.json`). No keys or network are needed. The
   * template's `agent.ts` never passes it.
   */
  mocks?: unknown;
}

/** Literal ISO 639-1 `language` values of every sub-flow and loop node. */
function literalCallLanguages(flow: FlowDocument): string[] {
  const out = new Set<string>();
  const nodes = [
    ...flow.nodes,
    ...Object.values(flow.subflows ?? {}).flatMap((sf) => sf.nodes),
  ];
  for (const n of nodes) {
    if ((n.type === "subflow" || n.type === "loop") && n.language) {
      const l = n.language.trim();
      if (isIsoLanguage(l)) out.add(l);
    }
  }
  return [...out];
}

/** Flow variables of a phone call: `call.from`, `call.to`, `call.callId`, `call.headers.<name>`. */
function callVars(call: CallInfo): Record<string, unknown> {
  return {
    "call.from": call.from.number,
    "call.to": call.to.number,
    "call.callId": call.callId,
    "call.headers": { ...call.headers },
  };
}

function flowError(message: string, code: string): Error {
  const err = new Error(message) as Error & { code: string };
  err.code = code;
  return err;
}

function codeOf(err: unknown): string {
  const c = (err as { code?: unknown } | null)?.code;
  return typeof c === "string" && c !== "" ? c : "FLOW_TASK_ERROR";
}

/**
 * Builds the agent handlers for a flow. Handlers only post to the session's
 * task and return (`rt.serial-queue-head-of-line`): they never await a speak,
 * an HTTP call or an LLM round.
 */
/**
 * Longest `onSessionEnd` waits for a running turn: the runner's 120 s turn
 * bound plus 5 s. After that the session is stopped without the turn's report.
 */
export const FLOW_SESSION_END_TURN_WAIT_MS = 125_000;

/** Global key of the tool-name capture hook (see `createFlowAgent`). */
export const FLOW_TOOL_CAPTURE_KEY = Symbol.for("voicethere.flowToolCapture");

/**
 * Thrown by `createFlowAgent` right after it handed the tool names to the capture hook, so
 * the entry that called it stops before it starts any session.
 */
export class FlowToolCaptureDone extends Error {
  constructor() {
    super("flow tool names captured");
    this.name = "FlowToolCaptureDone";
  }
}

export function createFlowAgent(opts: CreateFlowAgentOptions): AgentHandlers {
  // The local MCP server runs the project's entry in a sandboxed child to learn which custom
  // tools it offers. It installs a function under `FLOW_TOOL_CAPTURE_KEY`; this is the one
  // place that sees the `tools` array, whatever helper built it. Only the names cross the
  // hook, never the tool objects or their handlers. Without a hook nothing changes.
  const capture = (globalThis as Record<symbol, unknown>)[
    FLOW_TOOL_CAPTURE_KEY
  ];
  if (typeof capture === "function") {
    capture(
      (opts.tools ?? []).map((t) => (t as { name?: unknown } | null)?.name),
    );
    throw new FlowToolCaptureDone();
  }
  const migrated = migrateFlow(opts.flow);
  const validated = validateFlow(migrated.doc);
  if (!validated.ok || !validated.flow) {
    const first = validated.errors
      .slice(0, 5)
      .map((e) => `${e.code} ${e.path}: ${e.message}`)
      .join("\n");
    throw flowError(`invalid flow:\n${first}`, "FLOW_INVALID");
  }
  const flow = validated.flow;
  const compiled = compileFlow(flow);
  const callLanguages = literalCallLanguages(flow);

  let mocks: FlowMocks | undefined;
  if (opts.mocks !== undefined) {
    const mv = validateMocks(opts.mocks, flow);
    if (!mv.ok || !mv.mocks) {
      const first = mv.errors
        .slice(0, 5)
        .map((e) => `${e.code} ${e.path}: ${e.message}`)
        .join("\n");
      throw flowError(`invalid mocks:\n${first}`, "FLOW_MOCKS_INVALID");
    }
    mocks = mv.mocks;
  }

  if (!opts.provider && !mocks) {
    for (const [name, m] of Object.entries(compiled.models)) {
      if (!(opts.providers ?? []).some((mod) => mod.ids.includes(m.provider))) {
        const sub = m.provider === "openrouter" ? "openai" : m.provider;
        const q = '"';
        throw flowError(
          `voicethere.flow.json model ${q}${name}${q} selects provider ${q}${m.provider}${q}, but agent.ts does not register it. Add: import { ${sub} } from ${q}@voicethere/agent/llm/${sub}${q}; and pass providers: [${sub}]`,
          "FLOW_INVALID",
        );
      }
    }
  }

  const getEnv = opts.env ?? (() => process.env);
  const providerCache = new Map<string, LlmProvider>();
  let registry: ToolRegistry | undefined;
  let serviceSource: McpToolSource | undefined;
  let serviceWaited = false;
  const sessions = new Map<string, FlowSession>();
  /**
   * Last valid snapshot per messaging session: the inbound state until a turn
   * finishes, then the snapshot after it. A failed turn keeps the previous one.
   */
  const lastSnapshot = new Map<string, unknown>();
  /** Running onMessage turn per session. */
  const inflight = new Map<string, Promise<void>>();
  /** Sessions that ended while a turn ran; dropped after that turn's state is read. */
  const endedDuringTurn = new Set<string>();
  setMessagingStateProvider((sessionId) => {
    const v = lastSnapshot.get(sessionId) ?? null;
    if (endedDuringTurn.has(sessionId) && !inflight.has(sessionId)) {
      endedDuringTurn.delete(sessionId);
      lastSnapshot.delete(sessionId);
    }
    return v;
  });
  /** The session's default phone client (same default as `sendDtmf`); keypad digits count only from it. */
  const phoneClient = new Map<string, string>();

  function providerFor(model: FlowModel): LlmProvider {
    if (opts.provider) return opts.provider;
    const key = `${model.provider}\u0000${model.baseUrl ?? ""}\u0000${model.apiKeySecret}`;
    const hit = providerCache.get(key);
    if (hit) return hit;
    const apiKey = getEnv()[model.apiKeySecret];
    if (apiKey === undefined || apiKey === "")
      throw flowError(
        `environment variable ${model.apiKeySecret} is not set`,
        "LLM_API_KEY_MISSING",
      );
    const p = createLlmProvider(
      {
        provider: model.provider,
        apiKey,
        ...(model.baseUrl ? { baseUrl: model.baseUrl } : {}),
      },
      opts.providers ?? [],
    );
    providerCache.set(key, p);
    return p;
  }

  async function beforeTools(): Promise<void> {
    if (serviceWaited || !serviceSource) return;
    serviceWaited = true;
    if (serviceSource.status === "ready") return;
    await serviceSource.ready(D.serviceWaitMs);
  }

  function fire(sessionId: string, work: Promise<void>): void {
    work.catch((err: unknown) => {
      // Code only: an error message can carry customer content.
      agentLog("error", "flow task failed", { code: codeOf(err) }, sessionId);
    });
  }

  return {
    flow: true,
    onAgentStart() {
      if (!opts.provider && !opts.effectsFactory && !mocks) {
        // Fail the deploy load check early, not on the first caller turn.
        const env = getEnv();
        for (const m of Object.values(compiled.models)) {
          const v = env[m.apiKeySecret];
          if (v === undefined || v === "")
            throw flowError(
              `environment variable ${m.apiKeySecret} is not set`,
              "LLM_API_KEY_MISSING",
            );
        }
      }
      // Mock mode never starts tool sources (no network).
      if (mocks) return;
      const toolSources = flow.tools?.toolSources ?? [];
      const customTools = opts.tools ?? [];
      if (toolSources.length === 0 && customTools.length === 0) return;
      const built = buildToolRegistry({
        env: getEnv(),
        toolSources,
        customTools,
        secretNames: [
          "AGENT_SERVICE_TOKEN",
          ...Object.values(compiled.models).map((m) => m.apiKeySecret),
        ],
        toolCallLogs: D.toolCallLogs,
        servicePath: D.servicePath,
        makeSource: opts.sourceFactory,
      });
      registry = built.registry;
      serviceSource = built.serviceSource;
    },

    onSessionStart(ctx: SessionContext) {
      const sessionId = ctx.sessionId;
      // Messaging sessions start their flow on the first message (onMessage).
      if (isMessagingSession(sessionId)) return;
      const baseEffects = (opts.effectsFactory ?? createNodeEffects)({
        sessionId,
        env: getEnv(),
        providerFor,
        registry,
        beforeTools,
        voiceLanguageSwitchAvailable: isVoiceLanguageSwitchAvailable(ctx),
      });
      const effects = mocks
        ? createMockEffects(baseEffects, mocks)
        : baseEffects;
      const session = new FlowSession(compiled, effects, {
        sessionId,
        channel: "voice",
        ...(ctx.via !== undefined ? { via: ctx.via } : {}),
        initialVars: {
          "session.transport": ctx.channel === "sip" ? "sip" : "webrtc",
          "session.provider": ctx.whatsappCall ? "whatsapp" : "",
          "session.caller_number": ctx.whatsappCall?.from ?? "",
          ...(ctx.call ? callVars(ctx.call) : {}),
        },
      });
      if (ctx.client?.kind === "phone")
        phoneClient.set(sessionId, ctx.client.clientId);
      sessions.set(sessionId, session);
      if (!mocks && isVoiceLanguageSwitchAvailable(ctx)) {
        // Warm the pools of every literal call language; never blocks the start.
        for (const language of callLanguages) {
          prepareVoiceLanguage(sessionId, { language }).then(
            (r) => {
              if (!r.ok)
                agentLog(
                  "warn",
                  "language_prepare_failed",
                  { language },
                  sessionId,
                );
            },
            () =>
              agentLog(
                "warn",
                "language_prepare_failed",
                { language },
                sessionId,
              ),
          );
        }
      }
      fire(sessionId, session.start());
    },

    onUserSpeechFinal(ctx) {
      const s = sessions.get(ctx.sessionId);
      const text = ctx.text.trim();
      if (!s || !text) return;
      fire(
        ctx.sessionId,
        s.onUserText(text, {
          source: "voice",
          ...(ctx.clientId !== undefined ? { clientId: ctx.clientId } : {}),
          ...(ctx.utteranceId !== undefined
            ? { utteranceId: ctx.utteranceId }
            : {}),
        }),
      );
    },

    onDtmf(ctx) {
      const s = sessions.get(ctx.sessionId);
      if (!s) return;
      const want = phoneClient.get(ctx.sessionId);
      if (want !== undefined && ctx.clientId !== want) return;
      fire(ctx.sessionId, s.onDtmf(ctx.digit));
    },

    onDataChannelMessage(ctx) {
      const text = parseChatText(ctx.message);
      const s = sessions.get(ctx.sessionId);
      if (!s || !text) return;
      fire(ctx.sessionId, s.onUserText(text, { source: "chat" }));
    },

    onMessage(ctx) {
      const run = runMessage(ctx);
      const tracked = run.then(
        () => undefined,
        () => undefined,
      );
      inflight.set(ctx.sessionId, tracked);
      return run.finally(() => {
        if (inflight.get(ctx.sessionId) === tracked)
          inflight.delete(ctx.sessionId);
      });
    },

    async onSessionEnd(ctx) {
      const sessionId = ctx.sessionId;
      const running = inflight.get(sessionId);
      if (running) {
        // The turn still reports its snapshot (turn_done), so wait for it, but
        // only up to the runner's turn bound plus a margin: a hung llm, http or
        // mcp node must not outlive the session. stop() runs either way.
        endedDuringTurn.add(sessionId);
        const startedAt = Date.now();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timedOut = new Promise<"timeout">((resolve) => {
          timer = setTimeout(
            () => resolve("timeout"),
            FLOW_SESSION_END_TURN_WAIT_MS,
          );
        });
        try {
          const r = await Promise.race([running.then(() => "done"), timedOut]);
          if (r === "timeout")
            agentLog(
              "warn",
              "flow_session_end_turn_wait_timeout",
              { waitedMs: Date.now() - startedAt },
              sessionId,
            );
        } finally {
          clearTimeout(timer);
        }
      } else {
        lastSnapshot.delete(sessionId);
      }
      sessions.get(sessionId)?.stop();
      sessions.delete(sessionId);
      phoneClient.delete(sessionId);
    },
  };

  async function runMessage(ctx: MessageContext): Promise<void> {
    const sessionId = ctx.sessionId;
    const channel: FlowChannel = ctx.channel;
    const caption = (ctx.text ?? ctx.transcript ?? "").trim();
    const isPhoto =
      ctx.type === "media" &&
      (ctx.media === undefined || ctx.media.mimeType.startsWith("image/"));
    const llmImage = isPhoto ? toLlmImage(ctx.media) : undefined;
    const photo: UserInputOptions["photo"] | undefined = isPhoto
      ? {
          loaded: llmImage !== undefined,
          ...(llmImage
            ? { image: { mimeType: llmImage.mimeType, data: llmImage.data } }
            : {}),
        }
      : undefined;
    const text = isPhoto && caption === "" ? "[Photo]" : caption;
    // A trigger turn (an automation's "Run flow") starts at the named entry
    // and carries the message itself; it does not feed the message to a listen node.
    const turn: FlowTriggerTurn | undefined = ctx.trigger
      ? {
          trigger: { ...ctx.trigger },
          input: {
            text,
            source: channel,
            messageType: ctx.type,
            wasVoice: ctx.type === "audio",
            ...(ctx.interactiveReplyId !== undefined
              ? { buttonId: ctx.interactiveReplyId }
              : {}),
            ...(photo ? { photo } : {}),
          },
        }
      : undefined;
    if (turn && !compiled.triggerEntries.has(turn.trigger.entry)) {
      throw flowError(FLOW_TRIGGER_ENTRY_MISSING, FLOW_TRIGGER_ENTRY_MISSING);
    }
    let s = sessions.get(sessionId);
    if (s?.ended) {
      // The conversation ended on an end node: the next message starts over.
      sessions.delete(sessionId);
      s = undefined;
    }
    if (!s) {
      const inbound = lastSnapshot.has(sessionId)
        ? lastSnapshot.get(sessionId)
        : (getMessagingInboundFlowState(sessionId) ?? null);
      lastSnapshot.set(sessionId, inbound);
      if (flowEntryIndex(compiled, channel) === undefined) {
        throw flowError("FLOW_CHANNEL_UNSERVED", "FLOW_CHANNEL_UNSERVED");
      }
      const baseEffects = (opts.effectsFactory ?? createNodeEffects)({
        sessionId,
        env: getEnv(),
        providerFor,
        registry,
        beforeTools,
        voiceLanguageSwitchAvailable: false,
      });
      const withSend = {
        ...baseEffects,
        sendText:
          baseEffects.sendText ??
          (async (text: string) => {
            await messagingSendText(sessionId, text);
          }),
        sendPrivateReply:
          baseEffects.sendPrivateReply ??
          (async (text: string) => {
            await messagingSendPrivateReply(sessionId, text);
          }),
        ignoreComments:
          baseEffects.ignoreComments ??
          (async (options: { scope: "post" | "account"; days?: number }) => {
            await messagingIgnoreComments(sessionId, options);
          }),
        sendCallButton:
          baseEffects.sendCallButton ??
          (async (text: string, label: string) => {
            await messagingSendCallButton(sessionId, { text, label });
          }),
        sendVoice:
          baseEffects.sendVoice ??
          (async (text: string, voice: string | undefined) => {
            await messagingSendVoice(
              sessionId,
              text,
              voice !== undefined ? { voice } : {},
            );
          }),
        reply:
          baseEffects.reply ??
          (async (text: string, mode: "match" | "text" | "voice") => {
            await messagingReply(sessionId, text, { mode });
          }),
        sendButtons:
          baseEffects.sendButtons ??
          (async (body: string, buttons: { id: string; title: string }[]) => {
            await messagingSendButtons(sessionId, { body, buttons });
          }),
        sendList:
          baseEffects.sendList ??
          (async (
            list: Parameters<NonNullable<FlowEffects["sendList"]>>[0],
          ) => {
            await messagingSendList(sessionId, list);
          }),
        sendMedia:
          baseEffects.sendMedia ??
          (async (
            media: Parameters<NonNullable<FlowEffects["sendMedia"]>>[0],
          ) => {
            await messagingSendMedia(sessionId, media);
          }),
        requestCallPermission:
          baseEffects.requestCallPermission ??
          (async (request: { body?: string }) => {
            await messagingRequestCallPermission(sessionId, request);
          }),
        sendTemplate:
          baseEffects.sendTemplate ??
          (async (
            template: Parameters<NonNullable<FlowEffects["sendTemplate"]>>[0],
          ) => {
            await messagingSendTemplate(sessionId, template);
          }),
      };
      const effects = mocks ? createMockEffects(withSend, mocks) : withSend;
      const created = new FlowSession(compiled, effects, {
        sessionId,
        channel,
        initialVars: { "session.provider": "", "session.caller_number": "" },
      });
      sessions.set(sessionId, created);
      if (isFlowSnapshotV1(inbound)) await created.restore(inbound, turn);
      else await created.start(turn);
      s = created;
    } else if (turn) {
      await s.onTrigger(turn);
    }
    // A button or list reply may carry no text; it still answers the node
    // that is waiting.
    if (!turn && (text || ctx.interactiveReplyId !== undefined)) {
      await s.onUserText(text, {
        source: channel,
        messageType: ctx.type,
        wasVoice: ctx.type === "audio",
        ...(ctx.interactiveReplyId !== undefined
          ? { buttonId: ctx.interactiveReplyId }
          : {}),
        ...(photo ? { photo } : {}),
      });
    }
    lastSnapshot.set(sessionId, s.snapshot());
  }
}
