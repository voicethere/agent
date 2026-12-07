import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { type Server, createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { VoiceAgentConfig } from "@node-webrtc-rust/sdk/voice";
import type { McpContext } from "../context.js";
import { McpToolError } from "../errors.js";
import type { AgentHost, Buffered } from "../host/agent-host.js";
import type { VoiceBridge } from "../host/ipc-table.js";
import { loadManifest, resolveModelsDir } from "../models/manager.js";
import {
  validateSettings,
  type ProjectSettings,
} from "../settings/project-settings.js";
import type { SecretsStore } from "../settings/secrets-store.js";
import { type VoiceStack, loadVoiceStack } from "./load-nwr.js";
import {
  type VoiceMissing,
  resolveVoiceConfig,
} from "./resolve-voice-config.js";
import {
  type PodSecrets,
  SIGNAL_PATH,
  type SignalTarget,
  type VoiceTickets,
  podSecrets,
  redactPodSecret,
  voiceTickets,
} from "./signal-proxy.js";

/** Phase bounds (rule bound-each-phase-separately); each logs `waitedMs`. */
export const POD_START_TIMEOUT_MS = 10_000;
export const MODEL_LOAD_TIMEOUT_MS = 120_000;
/** From `voice_session_start` to the browser joining through the proxy. */
export const SIGNAL_JOIN_TIMEOUT_MS = 60_000;
/** SessionPod `answerTimeoutMs` (offer → answer) and `connectTimeoutMs` (answer → connected). */
export const ANSWER_TIMEOUT_MS = 10_000;
export const ICE_CONNECT_TIMEOUT_MS = 20_000;
export const MAX_QUEUED_SPEAK = 32;
/** Cap of client messages (`send_to_client`) held until the peer joins. */
export const MAX_QUEUED_CLIENT_MESSAGES = 64;

/** What the agent sent before the peer joined, in the order it was sent. */
type QueuedItem = { speak: string } | { payload: unknown };
/** Bound of one SessionPod close; on timeout the teardown logs and continues. */
export const POD_CLOSE_TIMEOUT_MS = 5_000;
/** Bound of the internal SignalingServer close. */
export const SIGNAL_CLOSE_TIMEOUT_MS = 5_000;

const SETTINGS_FILE = "voicethere.project.json";

export interface VoiceConfigView {
  ready: boolean;
  stt: { provider: string; model?: string };
  tts: { provider: string; voice?: string };
  languageId: { enabled: boolean; allowlist?: string[] };
  missing: { secrets: string[]; models: string[]; packages: string[] };
}

export interface VoiceSessionInfo {
  sessionId: string;
  roomId: string;
  signalingUrl: string;
  joinToken: string;
  iceServers: [];
  expiresAt: string;
}

export interface VoiceHostDeps {
  loadStack?: (root: string) => Promise<VoiceStack>;
  /** Tests only: replaces the settings resolver (e.g. `{provider:"mock"}`, never allowed in settings). */
  resolveOverride?: () => { config: VoiceAgentConfig; missing: VoiceMissing };
  /** Environment read for WEBRTC_DEBUG; defaults to process.env. */
  env?: NodeJS.ProcessEnv;
  tickets?: VoiceTickets;
  pods?: PodSecrets;
}

export interface VoiceCaller {
  id: string;
  transport: "stdio" | "http";
  pairingId?: string;
}

export interface VoiceHost {
  readonly live: boolean;
  readonly pairingId: string | null;
  config(): Promise<VoiceConfigView>;
  /** `caller` is per MCP session: the host is shared by every session of a root. */
  start(caller: VoiceCaller, owner: object): Promise<VoiceSessionInfo>;
  stop(callerId: string, sessionId: string, reason: string): Promise<boolean>;
  stopForPairing(pairingId: string, reason: string): Promise<void>;
  /** Stops the session and closes the internal signaling server. */
  close(reason: string): Promise<void>;
  /** Address of the internal signaling server: a pipe or socket path, never a TCP port. */
  signalingAddress(): string | null;
}

let signalPort = 0;
/** Set by the HTTP server once it listens: the public signaling URL uses it. */
export function setVoiceSignalPort(port: number): void {
  signalPort = port;
}

function readSettings(ctx: McpContext): ProjectSettings | null {
  try {
    const v = validateSettings(
      JSON.parse(ctx.workspace.readContent(SETTINGS_FILE)) as unknown,
    );
    return v.ok ? v.settings : null;
  } catch {
    return null;
  }
}

function bounded<T>(
  p: Promise<T>,
  ms: number,
  phase: string,
  log: (l: string) => void,
): Promise<T> {
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const t = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      log(`[mcp] voice ${phase} timed out waitedMs=${Date.now() - started}`);
      reject(
        new McpToolError(
          "START_TIMEOUT",
          `Voice ${phase} did not finish in time.`,
        ),
      );
    }, ms);
  });
  return Promise.race([p, t]).then(
    (v) => {
      clearTimeout(timer);
      log(`[mcp] voice ${phase} waitedMs=${Date.now() - started}`);
      return v;
    },
    (e: unknown) => {
      clearTimeout(timer);
      throw e;
    },
  );
}

type Pod = InstanceType<VoiceStack["helpers"]["SessionPod"]>;
type Signaling = InstanceType<VoiceStack["signaling"]["SignalingServer"]>;

interface InternalSignaling {
  sig: Signaling;
  server: Server;
  target: SignalTarget;
  /** Pipe or socket path of the attached server (no TCP port). */
  address: string;
  cleanup(): void;
}

/** A unix socket in a fresh 0700 temp dir, or a named pipe on Windows. */
function pipePath(): { path: string; cleanup(): void } {
  const id = randomBytes(8).toString("hex");
  if (process.platform === "win32") {
    return {
      path: `\\\\.\\pipe\\voicethere-signal-${id}`,
      cleanup: () => undefined,
    };
  }
  const dir = mkdtempSync(join(tmpdir(), "vt-sig-"));
  return {
    path: join(dir, "s"),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}
type VoiceCtx = Parameters<
  NonNullable<
    import("@node-webrtc-rust/helpers").VoiceSessionHandler["onPeerConnected"]
  >
>[0];

/** Same parsing as nwr signaling debug.js: 1, true or yes, trimmed, case-insensitive. */
export function webrtcDebugOn(value: string | undefined): boolean {
  return (
    value !== undefined &&
    ["1", "true", "yes"].includes(value.trim().toLowerCase())
  );
}

export const WEBRTC_DEBUG_WARNING =
  "WEBRTC_DEBUG is on: debug output includes a per-session voice credential; do not share these logs.";

interface LiveVoice {
  id: string;
  pairingId: string;
  ownerId: string;
  peer: VoiceCtx | null;
  queued: QueuedItem[];
  /** Pre-join speaks dropped over `MAX_QUEUED_SPEAK`. */
  droppedSpeaks: number;
  /** Pre-join client messages dropped over `MAX_QUEUED_CLIENT_MESSAGES`. */
  droppedClientMessages: number;
  joinTimer?: ReturnType<typeof setTimeout>;
  startedAt: number;
  /** Lets this session's pod server peer through the proxy; revoked at teardown. */
  podSecret?: string;
}

export function createVoiceHost(
  ctx: McpContext,
  agentHost: AgentHost,
  store: SecretsStore,
  deps: VoiceHostDeps = {},
): VoiceHost {
  const tickets = deps.tickets ?? voiceTickets;
  const pods = deps.pods ?? podSecrets;
  const loadStack = deps.loadStack ?? ((root: string) => loadVoiceStack(root));
  let signaling: InternalSignaling | null = null;
  let pod: Pod | null = null;
  let session: LiveVoice | null = null;
  /** The running teardown; stop, stopForPairing and close await it. */
  let closing: Promise<void> | null = null;
  const log = (line: string): void => ctx.log(redactPodSecret(line));

  const resolve = (stack: VoiceStack, settings: ProjectSettings | null) => {
    if (deps.resolveOverride) return deps.resolveOverride();
    if (!settings?.voice) {
      throw new McpToolError(
        "VOICE_NOT_READY",
        "voicethere.project.json has no voice settings.",
      );
    }
    return resolveVoiceConfig(
      settings,
      store,
      resolveModelsDir(ctx.modelsDir),
      {
        models: loadManifest().models,
        validate: stack.catalog.validateVoiceCatalogChoice,
      },
    );
  };

  // Teardown checks that each lazy resource exists (`rt.teardown-requires-lazy-resource`).
  const teardown = (reason: string): Promise<void> => {
    const s = session;
    session = null;
    if (s) {
      clearTimeout(s.joinTimer);
      tickets.revokeSession(s.id);
    }
    const p = pod;
    pod = null;
    const prev = closing ?? Promise.resolve();
    const run = prev.then(async () => {
      if (p) {
        await bounded(p.close(), POD_CLOSE_TIMEOUT_MS, "pod close", log).catch(
          () => log("[mcp] voice pod close failed"),
        );
      }
      if (s?.podSecret) pods.revoke(s.podSecret);
      if (s) log(`[mcp] voice session ended reason=${reason}`);
    });
    closing = run;
    void run.then(() => {
      if (closing === run) closing = null;
    });
    return run;
  };

  /** Starts the internal signaling server: attached to a server on a pipe, never a TCP port. */
  const ensureSignaling = async (
    stack: VoiceStack,
  ): Promise<InternalSignaling> => {
    if (signaling) return signaling;
    const { path, cleanup } = pipePath();
    const server = createServer();
    // Upgrades arrive only in-process from the proxy; a real connection to the pipe is refused.
    server.on("connection", (socket) => socket.destroy());
    server.on("request", (_req, res) => res.destroy());
    const target: SignalTarget = {
      deliver(req, socket, head) {
        if (!server.listening) return void socket.destroy();
        server.emit("upgrade", req, socket, head);
      },
    };
    const listening = new Promise<void>((resolveListen, reject) => {
      server.once("error", reject);
      server.listen(path, () => {
        server.off("error", reject);
        resolveListen();
      });
    });
    try {
      await bounded(listening, POD_START_TIMEOUT_MS, "pod start", log);
      // `server` option (SignalingServerOptions): attach to an existing HTTP server.
      // It is already listening, so listen() binds nothing.
      const sig = new stack.signaling.SignalingServer({
        server,
        path: "/ws",
        pingIntervalMs: 5000,
      });
      await bounded(sig.listen(), POD_START_TIMEOUT_MS, "pod start", log);
      signaling = {
        sig,
        server,
        target,
        address: path,
        cleanup,
      };
      return signaling;
    } catch (err) {
      server.close();
      cleanup();
      throw err;
    }
  };

  const bridgeFor = (s: LiveVoice): VoiceBridge => ({
    async speak(text) {
      if (!s.peer) {
        if (s.queued.filter((q) => "speak" in q).length < MAX_QUEUED_SPEAK)
          s.queued.push({ speak: text });
        else if (s.droppedSpeaks++ === 0)
          ctx.log(
            `[mcp] voice pre-join speaks over cap=${MAX_QUEUED_SPEAK}; dropping newer ones`,
          );
        return;
      }
      await s.peer.speak(text, { nonBlocking: true });
    },
    // Held until the peer joins, in order with the speaks: the greeting's caption
    // (assistant_delta) is sent before the peer exists.
    sendToClient(payload) {
      if (!s.peer) {
        if (
          s.queued.filter((q) => "payload" in q).length <
          MAX_QUEUED_CLIENT_MESSAGES
        )
          s.queued.push({ payload });
        else if (s.droppedClientMessages++ === 0)
          ctx.log(
            `[mcp] voice pre-join client messages over cap=${MAX_QUEUED_CLIENT_MESSAGES}; dropping newer ones`,
          );
        return;
      }
      s.peer.sendToClient(payload);
    },
    sendBinaryToClient: (data, channel) =>
      s.peer?.sendBinaryToClient(
        data,
        channel as Parameters<VoiceCtx["sendBinaryToClient"]>[1],
      ),
    disconnect(reason) {
      const peer = s.peer;
      if (peer && pod)
        void pod
          .disconnectPeer(s.id, peer.peerId, reason)
          .catch(() => undefined);
    },
    // Runs inside the child-exit handler, so it is not awaited here; stop and close await `closing`.
    onEnd: (reason) => {
      if (session === s) void teardown(reason);
    },
  });

  const handler = {
    onPeerConnected(v: VoiceCtx) {
      const s = session;
      if (!s || (v.roomId ?? "") !== s.id) return;
      clearTimeout(s.joinTimer);
      ctx.log(
        `[mcp] voice signaling join waitedMs=${Date.now() - s.startedAt}`,
      );
      s.peer = v;
      if (s.droppedSpeaks > 0 || s.droppedClientMessages > 0)
        ctx.log(
          `[mcp] voice pre-join dropped speaks=${s.droppedSpeaks} clientMessages=${s.droppedClientMessages}`,
        );
      for (const q of s.queued.splice(0)) {
        if ("speak" in q)
          void v.speak(q.speak, { nonBlocking: true }).catch(() => undefined);
        else v.sendToClient(q.payload);
      }
    },
    onSpeechEvent(v: VoiceCtx, event: unknown) {
      if (!session || session.peer !== v) return;
      agentHost.forward({
        type: "speech_event",
        sessionId: agentHost.sessionId ?? "",
        event,
      } as Buffered);
    },
    onDataChannelMessage(v: VoiceCtx, payload: string) {
      if (!session || session.peer !== v) return;
      agentHost.forward({
        type: "data_channel_message",
        sessionId: agentHost.sessionId ?? "",
        payload,
      });
    },
    onDataChannelBinary(v: VoiceCtx, data: Buffer, channel: unknown) {
      if (!session || session.peer !== v) return;
      agentHost.forward({
        type: "data_channel_binary",
        sessionId: agentHost.sessionId ?? "",
        data,
        channel,
      } as Buffered);
    },
    onPeerDisconnected(v: VoiceCtx) {
      if (session?.peer === v) void agentHost.stop("client_disconnected");
    },
    onPeerSignalingLost(v: VoiceCtx) {
      if (session?.peer === v) void agentHost.stop("client_disconnected");
    },
  };

  const host: VoiceHost = {
    get live() {
      return session !== null;
    },
    get pairingId() {
      return session?.pairingId ?? null;
    },
    async config() {
      const settings = readSettings(ctx);
      const v = settings?.voice;
      const view: VoiceConfigView = {
        ready: false,
        stt: {
          provider: v?.stt.provider ?? "none",
          ...(v && "model" in v.stt && v.stt.model
            ? { model: v.stt.model }
            : {}),
        },
        tts: {
          provider: v?.tts.provider ?? "none",
          ...(v && "voice" in v.tts && v.tts.voice
            ? { voice: v.tts.voice }
            : {}),
        },
        languageId: {
          enabled: v?.languageId?.enabled ?? false,
          ...(v?.languageId?.allowlist
            ? { allowlist: v.languageId.allowlist }
            : {}),
        },
        missing: { secrets: [], models: [], packages: [] },
      };
      let stack: VoiceStack;
      try {
        stack = await loadStack(ctx.root);
      } catch (err) {
        const pk = (err as { missing?: { packages?: string[] } }).missing
          ?.packages;
        if (!pk) throw err;
        view.missing.packages = pk;
        return view;
      }
      if (!v) return view;
      const r = resolve(stack, settings);
      view.missing.models = r.missing.models;
      view.missing.secrets = r.missing.secrets;
      view.ready =
        r.missing.models.length === 0 && r.missing.secrets.length === 0;
      return view;
    },
    async start(caller, owner) {
      const callerId = caller.id;
      if (caller.transport !== "http" || !caller.pairingId) {
        throw new McpToolError(
          "VOICE_HTTP_ONLY",
          "Voice sessions need the dashboard (--http).",
        );
      }
      const stack = await loadStack(ctx.root);
      if (webrtcDebugOn((deps.env ?? process.env).WEBRTC_DEBUG)) {
        log(WEBRTC_DEBUG_WARNING);
      }
      const { config, missing } = resolve(stack, readSettings(ctx));
      if (missing.models.length > 0 || missing.secrets.length > 0) {
        const e = new McpToolError(
          "VOICE_NOT_READY",
          `Voice is not ready: ${JSON.stringify({ missing })}`,
        );
        throw Object.assign(e, { missing });
      }
      if (session)
        throw new McpToolError(
          "SESSION_ACTIVE",
          "A voice session is already running. Stop it first.",
        );
      // Claim the slot before the first await: a second start gets SESSION_ACTIVE.
      const s: LiveVoice = {
        id: "",
        pairingId: caller.pairingId,
        ownerId: callerId,
        peer: null,
        queued: [],
        droppedSpeaks: 0,
        droppedClientMessages: 0,
        startedAt: Date.now(),
      };
      session = s;
      let agentStarted = false;
      try {
        // Voice wins over chat: the chat's end reason is registered inside stop() before session_end.
        if (agentHost.live) await agentHost.stop("replaced_by_voice");
        if (session !== s) {
          throw new McpToolError(
            "SESSION_NOT_FOUND",
            "The session was closed.",
          );
        }
        const internal = await ensureSignaling(stack);
        const started = await agentHost.start(
          "voice",
          callerId,
          owner,
          bridgeFor(s),
        );
        agentStarted = true;
        s.id = started.sessionId;
        if (session !== s)
          throw new McpToolError(
            "SESSION_NOT_FOUND",
            "The session was closed.",
          );
        s.podSecret = pods.create(internal.target);
        pod = new stack.helpers.SessionPod(internal.sig, {
          // The pod's server peer joins through the authenticated endpoint with its own secret.
          signalingUrl: `ws://127.0.0.1:${signalPort}${SIGNAL_PATH}?pod=${s.podSecret}`,
          iceServers: [],
          sessionMode: "voice",
          voiceConfig: config,
          syncChannel: { enabled: true },
          answerTimeoutMs: ANSWER_TIMEOUT_MS,
          connectTimeoutMs: ICE_CONNECT_TIMEOUT_MS,
          preparedSessionJoinGraceMs: SIGNAL_JOIN_TIMEOUT_MS,
          voiceHandler:
            handler as unknown as import("@node-webrtc-rust/helpers").VoiceSessionHandler,
          log: (line: string) => log(`[nwr] ${line.slice(0, 500)}`),
        });
        await bounded(
          pod.ensureSession(s.id),
          MODEL_LOAD_TIMEOUT_MS,
          "model load",
          log,
        );
        s.joinTimer = setTimeout(() => {
          if (session === s && !s.peer) {
            log(
              `[mcp] voice signaling join timed out waitedMs=${Date.now() - s.startedAt}`,
            );
            void agentHost.stop("join_timeout");
          }
        }, SIGNAL_JOIN_TIMEOUT_MS);
        const t = tickets.issue({
          pairingId: s.pairingId,
          sessionId: s.id,
          target: internal.target,
        });
        return {
          sessionId: s.id,
          roomId: s.id,
          signalingUrl: `ws://127.0.0.1:${signalPort}${SIGNAL_PATH}`,
          joinToken: t.ticket,
          iceServers: [],
          expiresAt: new Date(t.expiresAt).toISOString(),
        };
      } catch (err) {
        // Only an agent this start spawned is stopped; another start's agent is left alone.
        if (agentStarted && agentHost.live && agentHost.kind === "voice")
          await agentHost.stop("start_failed");
        if (session === s) await teardown("start_failed");
        else await closing;
        throw err;
      }
    },
    async stop(callerId, sessionId, reason) {
      const s = session;
      if (!s || s.id !== sessionId)
        throw new McpToolError("SESSION_NOT_FOUND", "No such voice session.");
      if (s.ownerId !== callerId)
        throw new McpToolError(
          "SESSION_NOT_OWNED",
          "This voice session belongs to another MCP session.",
        );
      await host.stopForPairing(s.pairingId, reason);
      return true;
    },
    async stopForPairing(pairingId, reason) {
      const s = session;
      if (!s || s.pairingId !== pairingId) return;
      // stop() registers the reason before session_end; onEnd then tears down.
      if (agentHost.live && agentHost.kind === "voice")
        await agentHost.stop(reason);
      if (session === s) await teardown(reason);
      else await closing;
    },
    async close(reason) {
      const s = session;
      if (s) await host.stopForPairing(s.pairingId, reason);
      await teardown(reason);
      const internal = signaling;
      signaling = null;
      if (internal) {
        pods.remove(internal.target);
        await bounded(
          internal.sig.close(),
          SIGNAL_CLOSE_TIMEOUT_MS,
          "signaling close",
          log,
        ).catch(() => undefined);
        internal.server.close();
        internal.cleanup();
      }
    },
    signalingAddress: () => signaling?.address ?? null,
  };
  return host;
}

const hosts = new Map<string, VoiceHost>();

export function voiceHostFor(
  ctx: McpContext,
  agentHost: AgentHost,
  store: SecretsStore,
  deps?: VoiceHostDeps,
): VoiceHost {
  let h = hosts.get(ctx.root);
  if (!h) {
    h = createVoiceHost(ctx, agentHost, store, deps);
    hosts.set(ctx.root, h);
  }
  return h;
}

/** Revoke, expiry sweep: stops that pairing's voice session. */
export async function stopVoiceForPairing(
  pairingId: string,
  reason: string,
): Promise<void> {
  await Promise.all(
    [...hosts.values()].map((h) => h.stopForPairing(pairingId, reason)),
  );
}

export function liveVoicePairings(): string[] {
  return [...hosts.values()].flatMap((h) => (h.pairingId ? [h.pairingId] : []));
}

export async function closeAllVoiceHosts(reason = "shutdown"): Promise<void> {
  await Promise.all([...hosts.values()].map((h) => h.close(reason)));
}
