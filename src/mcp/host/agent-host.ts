import { randomUUID } from "node:crypto";
import { SessionSpeakController } from "../../host/session-speak-controller.js";
import type {
  ChildToParentMessage,
  ParentToChildMessage,
} from "../../protocol.js";
import {
  startSandboxedChild,
  type SandboxedChild,
} from "../../sandbox/start-child.js";
import type { McpContext } from "../context.js";
import { McpToolError } from "../errors.js";
import { redactSecrets } from "../settings/redact.js";
import type { SecretsStore } from "../settings/secrets-store.js";
import {
  validateSettings,
  type ProjectSettings,
} from "../settings/project-settings.js";
import { detect } from "../tools/project.js";
import { flowSecretNames } from "../tools/settings.js";
import { buildProject, removeBuiltBundle } from "./build.js";
import {
  CHILD_HANDLERS,
  MAX_EVENT_TEXT,
  type HandlerCtx,
  type HostEventInput,
  type VoiceBridge,
} from "./ipc-table.js";

const SETTINGS_FILE = "voicethere.project.json";

/** Bound of the child start: from fork to `session_start_ack`. */
export const START_ACK_TIMEOUT_MS = 30_000;
/** After `session_end`: wait this long, then SIGTERM (backstop for a child that does not exit). */
export const TERM_AFTER_MS = 2_000;
/** After SIGTERM: wait this long, then SIGKILL. */
export const KILL_AFTER_TERM_MS = 2_000;
export const EVENT_RING = 500;
/** A chat with no `chat_send` or `chat_events` for this long is stopped (`idle`). */
export const CHAT_IDLE_TIMEOUT_MS = 15 * 60_000;

export interface HostEvent extends HostEventInput {
  seq: number;
  at: string;
}

export type Buffered = Extract<
  ParentToChildMessage,
  {
    type:
      | "speech_event"
      | "data_channel_message"
      | "data_channel_binary"
      | "idle_timeout";
  }
>;

export interface AgentHost {
  readonly live: boolean;
  readonly sessionId: string | null;
  start(
    kind: "chat" | "voice",
    ownerId: string,
    owner: object,
    voice?: VoiceBridge,
  ): Promise<{ sessionId: string; ready: boolean; entryPath: string }>;
  sendChat(text: string): number;
  /** Voice: forwards a speech or data-channel message, buffered until the ack. */
  forward(message: Buffered): void;
  readonly kind: "chat" | "voice";
  events(afterSeq: number, limit?: number): HostEvent[];
  lastSeq(): number;
  /** Resolves when `quietMs` pass with no new event after `afterSeq`, or `waitMs` elapse. */
  waitForEvents(
    afterSeq: number,
    quietMs: number,
    waitMs: number,
  ): Promise<{ events: HostEvent[]; waitedMs: number }>;
  stop(reason: string): Promise<void>;
  /** Only the MCP session that started the chat may use it. */
  assertOwner(callerId: string): void;
  stopIfOwner(owner: object, reason: string): Promise<void>;
  /** Synchronous hard kill, for process exit. */
  killNow(): void;
}

function projectSettings(ctx: McpContext): ProjectSettings | null {
  try {
    const raw = JSON.parse(ctx.workspace.readContent(SETTINGS_FILE)) as unknown;
    const v = validateSettings(raw);
    return v.ok ? v.settings : null;
  } catch {
    return null;
  }
}

export function createAgentHost(
  ctx: McpContext,
  store: SecretsStore,
): AgentHost {
  let child: SandboxedChild | null = null;
  let sessionId: string | null = null;
  let kind: "chat" | "voice" = "chat";
  let owner: object | null = null;
  let ownerId: string | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let startTimedOut = false;
  let endReason: string | null = null;
  let ready = false;
  let ended = true;
  let aborted = false;
  let seq = 0;
  let ring: HostEvent[] = [];
  let pending: Buffered[] = [];
  let timers: Array<ReturnType<typeof setTimeout>> = [];
  let speak: SessionSpeakController | null = null;
  let onReady: Array<() => void> = [];
  let onEnded: Array<() => void> = [];
  let onEvent: Array<() => void> = [];
  let voice: VoiceBridge | undefined;

  const emit = (e: HostEventInput): void => {
    const values = store.allValues();
    const ev: HostEvent = {
      seq: ++seq,
      at: new Date().toISOString(),
      type: e.type,
      ...(e.text !== undefined
        ? { text: redactSecrets(e.text, values).slice(0, MAX_EVENT_TEXT) }
        : {}),
      ...(e.payload !== undefined
        ? {
            payload: JSON.parse(
              redactSecrets(JSON.stringify(e.payload), values),
            ),
          }
        : {}),
      ...(e.reason !== undefined ? { reason: e.reason } : {}),
    };
    ring.push(ev);
    if (ring.length > EVENT_RING) ring = ring.slice(ring.length - EVENT_RING);
    for (const f of [...onEvent]) f();
  };

  const clearTimers = (): void => {
    for (const t of timers) clearTimeout(t);
    timers = [];
  };

  const touch = (): void => {
    clearTimeout(idleTimer);
    if (ended) return;
    idleTimer = setTimeout(() => {
      // Registered synchronously by stop(), before session_end.
      ctx.log("[mcp] chat idle: stopping");
      void stop("idle");
    }, ctx.chatIdleTimeoutMs ?? CHAT_IDLE_TIMEOUT_MS);
  };

  const reply = (m: ParentToChildMessage): void => {
    child?.send(m);
  };

  const flushPending = (): void => {
    const queued = pending;
    pending = [];
    for (const m of queued) reply(m);
  };

  const markReady = (): void => {
    if (ready) return;
    ready = true;
    touch();
    flushPending();
    for (const f of onReady.splice(0)) f();
  };

  const handlerCtx = (): HandlerCtx => ({
    sessionId: sessionId as string,
    kind,
    ...(voice ? { voice } : {}),
    speak: speak as SessionSpeakController,
    emit,
    reply,
    stop: (reason) => void stop(reason),
    markReady,
  });

  const onChildMessage = (m: ChildToParentMessage): void => {
    const handler = CHILD_HANDLERS[m.type] as
      ((msg: ChildToParentMessage, h: HandlerCtx) => void) | undefined;
    if (!handler || !sessionId) return;
    try {
      handler(m, handlerCtx());
    } catch {
      ctx.log("[mcp] an agent message could not be handled");
    }
  };

  const onChildExit = (): void => {
    clearTimers();
    clearTimeout(idleTimer);
    // Registered on exit: a stop decided the reason before; otherwise the agent crashed.
    emit({ type: "end", reason: endReason ?? "agent_crash" });
    endReason ??= "agent_crash";
    ended = true;
    child = null;
    removeBuiltBundle(ctx.root);
    pending = [];
    const v = voice;
    voice = undefined;
    v?.onEnd(endReason);
    for (const f of onEnded.splice(0)) f();
    for (const f of onReady.splice(0)) f();
  };

  async function stop(reason: string): Promise<void> {
    if (ended || !child) return;
    // Registered synchronously, before session_end and any await.
    endReason ??= reason;
    const c = child;
    const done = new Promise<void>((resolve) => onEnded.push(resolve));
    clearTimers();
    c.send({ type: "session_end", sessionId: sessionId as string });
    timers.push(
      setTimeout(() => {
        c.kill("SIGTERM");
        timers.push(setTimeout(() => c.kill("SIGKILL"), KILL_AFTER_TERM_MS));
      }, TERM_AFTER_MS),
    );
    await done;
  }

  return {
    get live() {
      return !ended;
    },
    get sessionId() {
      return ended ? null : sessionId;
    },
    get kind() {
      return kind;
    },
    async start(k, who, token, bridge) {
      if (!ended) {
        throw new McpToolError(
          "SESSION_ACTIVE",
          "A session is already running. Stop it first.",
        );
      }
      const info = detect(ctx);
      const settings = projectSettings(ctx);
      const entryPath = settings?.entryPath ?? info.entryPath;
      if (!entryPath) {
        throw new McpToolError("UNSUPPORTED_PROJECT", "No agent entry found.");
      }
      // Claim the slot before the first await: two starts cannot both build.
      ended = false;
      aborted = false;
      startTimedOut = false;
      owner = token;
      ownerId = who;
      // The next owner never sees the previous chat. seq keeps increasing.
      ring = [];
      try {
        const { bundlePath } = await buildProject(ctx, entryPath);
        if (aborted) {
          throw new McpToolError(
            "SESSION_NOT_FOUND",
            "The session was closed.",
          );
        }
        const env: Record<string, string> = {};
        for (const [name, value] of Object.entries(settings?.env ?? {})) {
          if (name.startsWith("AGENT_")) env[name] = value;
        }
        for (const [name, value] of store.allValues()) {
          if (name.startsWith("AGENT_")) env[name] = value;
        }
        const id = `local-${randomUUID().slice(0, 8)}`;
        const startedAt = Date.now();
        sessionId = id;
        kind = k;
        voice = bridge;
        endReason = null;
        ready = false;
        pending = [];
        speak = new SessionSpeakController(id, {
          send: (m) => reply(m),
          now: () => Date.now(),
        });
        child = startSandboxedChild({
          sessionId: id,
          bundlePath,
          allowlistedEnv: env,
          // One session per child: it exits by itself after session_end.
          exitAfterSessionEnd: true,
          onStderr: (msg) => emit({ type: "log", text: msg }),
        });
        child.onMessage(onChildMessage);
        child.onExit(onChildExit);
        child.send({
          type: "session_start",
          sessionId: id,
          env: { SESSION_ID: id, ROOM_ID: id, PEER_ID: "local" },
          // A chat reply is recorded by the agent, not spoken again.
          chatReplyRecordAvailable: k === "chat",
          speakControlAvailable: true,
        });
        emit({ type: "start", reason: k });
        // Names only: tell the user which declared secrets are not set.
        if (info.kind === "flow") {
          for (const name of flowSecretNames(ctx)) {
            if (env[name] === undefined) {
              emit({
                type: "agent_error",
                text: `The flow needs the secret ${name}, which is not set. Set it with the secrets tools.`,
              });
            }
          }
        }
        timers.push(
          setTimeout(() => {
            if (ready || ended) return;
            ctx.log(
              `[mcp] agent start: no ack waitedMs=${Date.now() - startedAt}`,
            );
            emit({
              type: "agent_error",
              text: "The agent did not signal ready in time.",
            });
            startTimedOut = true;
            // The end reason is registered synchronously inside stop().
            void stop("start_timeout");
          }, ctx.startAckTimeoutMs ?? START_ACK_TIMEOUT_MS),
        );
        await new Promise<void>((resolve) => onReady.push(resolve));
        if (startTimedOut) {
          throw new McpToolError(
            "START_TIMEOUT",
            "The agent did not start in time.",
          );
        }
        ctx.log(
          `[mcp] agent ready=${ready} waitedMs=${Date.now() - startedAt}`,
        );
        return { sessionId: id, ready, entryPath };
      } catch (err) {
        if (!child) ended = true;
        throw err;
      }
    },
    sendChat(text) {
      if (ended || !child || !sessionId) {
        throw new McpToolError("SESSION_NOT_FOUND", "No session is running.");
      }
      const after = seq;
      const msg: Buffered = {
        type: "data_channel_message",
        sessionId,
        payload: JSON.stringify({ type: "chat", text }),
      };
      touch();
      if (ready) reply(msg);
      else pending.push(msg);
      return after;
    },
    forward(msg) {
      if (ended || !child) return;
      touch();
      if (ready) reply(msg);
      else pending.push(msg);
    },
    events(afterSeq, limit = EVENT_RING) {
      touch();
      return ring.filter((e) => e.seq > afterSeq).slice(0, limit);
    },
    lastSeq: () => seq,
    waitForEvents(afterSeq, quietMs, waitMs) {
      const started = Date.now();
      return new Promise((resolve) => {
        let quiet: ReturnType<typeof setTimeout> | undefined;
        let cap: ReturnType<typeof setTimeout> | undefined;
        const finish = (): void => {
          clearTimeout(quiet);
          clearTimeout(cap);
          onEvent = onEvent.filter((f) => f !== bump);
          onEnded = onEnded.filter((f) => f !== finish);
          const waitedMs = Date.now() - started;
          ctx.log(`[mcp] chat turn waitedMs=${waitedMs}`);
          resolve({ events: ring.filter((e) => e.seq > afterSeq), waitedMs });
        };
        const bump = (): void => {
          clearTimeout(quiet);
          quiet = setTimeout(finish, quietMs);
        };
        onEvent.push(bump);
        // A session that ends settles the wait: no more events will come.
        if (ended) return finish();
        onEnded.push(finish);
        // The quiet window starts at the first event after the send, not at the send.
        if (ring.some((e) => e.seq > afterSeq)) bump();
        cap = setTimeout(finish, waitMs);
      });
    },
    stop,
    assertOwner(callerId) {
      if (ownerId !== null && ownerId !== callerId) {
        throw new McpToolError(
          "SESSION_NOT_OWNED",
          "This chat belongs to another MCP session.",
        );
      }
    },
    async stopIfOwner(who, reason) {
      if (owner !== who) return;
      // Closed while still building: the start sees this and spawns nothing.
      if (!child) aborted = true;
      await stop(reason);
    },
    killNow() {
      clearTimers();
      try {
        child?.kill("SIGKILL");
      } catch {
        // already gone
      }
    },
  };
}

// One live session per process: every MCP session of a project shares one host.
const hosts = new Map<string, AgentHost>();
let exitHookInstalled = false;

export function agentHostFor(ctx: McpContext, store: SecretsStore): AgentHost {
  let h = hosts.get(ctx.root);
  if (!h) {
    h = createAgentHost(ctx, store);
    hosts.set(ctx.root, h);
  }
  if (!exitHookInstalled) {
    exitHookInstalled = true;
    // Nothing is left running when the server process ends.
    process.once("exit", () => {
      for (const host of hosts.values()) host.killNow();
    });
  }
  return h;
}

/** Stops every live host (server shutdown, tests). */
export async function stopAllAgentHosts(reason = "shutdown"): Promise<void> {
  await Promise.all([...hosts.values()].map((h) => h.stop(reason)));
}

export function liveAgentHostCount(): number {
  return [...hosts.values()].filter((h) => h.live).length;
}
