import type {
  ChildToParentMessage,
  ParentToChildMessage,
} from "../../protocol.js";
import type { SessionSpeakController } from "../../host/session-speak-controller.js";

/** Cap of a text field in an event (`rt.unbounded-message-size`). */
export const MAX_EVENT_TEXT = 4 * 1024;
/** Cap of one `send_to_client` payload as JSON. */
export const MAX_CLIENT_PAYLOAD = 64 * 1024;

export type HostEventType =
  | "start"
  | "agent_text"
  | "client_message"
  | "log"
  | "agent_error"
  | "flow_error"
  | "node_warning"
  | "end";

export interface HostEventInput {
  type: HostEventType;
  text?: string;
  payload?: unknown;
  reason?: string;
}

/** Where a voice session's child messages go (the nwr VoiceSessionContext, via the voice host). */
export interface VoiceBridge {
  speak(text: string): Promise<void>;
  sendToClient(payload: unknown): void;
  sendBinaryToClient(data: Uint8Array, channel?: string): void;
  disconnect(reason?: string): void;
  /** Called once when the child ends, with the registered end reason. */
  onEnd(reason: string): void;
}

/** What a handler may do. The host implements it. */
export interface HandlerCtx {
  /** Set for `kind: "voice"`. */
  readonly voice?: VoiceBridge;
  readonly sessionId: string;
  readonly kind: "chat" | "voice";
  readonly speak: SessionSpeakController;
  emit(event: HostEventInput): void;
  reply(message: ParentToChildMessage): void;
  stop(reason: string): void;
  markReady(): void;
}

type ByType<T extends ChildToParentMessage["type"]> = Extract<
  ChildToParentMessage,
  { type: T }
>;

export type HandlerMap = {
  [K in ChildToParentMessage["type"]]: (msg: ByType<K>, h: HandlerCtx) => void;
};

const noop = (): void => {};

/**
 * One handler per child message type. A request type is answered with its ack and the
 * protocol's own "unavailable" field; the local chat host supports none of them.
 */
export const CHILD_HANDLERS = {
  session_start_ack: (_m, h) => h.markReady(),
  realtime_session_config: noop,
  realtime_tool_result: noop,
  flow_error: (m, h) =>
    h.emit({
      type: "flow_error",
      text: `${m.code} at ${m.nodeId}${m.handled ? " (handled)" : ""}`,
      payload: { nodeId: m.nodeId, code: m.code, handled: m.handled },
    }),
  speak: (m, h) => {
    if (h.kind !== "chat") {
      const voice = h.voice;
      if (!voice) return;
      const acc = h.speak.accept(m);
      h.emit({ type: "agent_text", text: m.text });
      voice.speak(m.text).then(
        () => {
          h.speak.onPlayStart(acc.requestId);
          h.speak.onReplyEnd(acc.requestId, {
            playedMs: 0,
            interrupted: false,
          });
        },
        () => h.speak.onSpeakFailed(acc.requestId, "tts_failed"),
      );
      return;
    }
    const acc = h.speak.accept(m);
    h.emit({ type: "agent_text", text: m.text });
    h.speak.onPlayStart(acc.requestId);
    h.speak.onReplyEnd(acc.requestId, {
      playedMs: 0,
      interrupted: false,
    });
  },
  speak_cancel: (m, h) => {
    h.speak.cancel({
      ...(m.requestId ? { requestId: m.requestId } : {}),
      ...(m.turnId ? { turnId: m.turnId } : {}),
    });
  },
  barge_in_control: (m, h) =>
    h.reply({
      type: "barge_in_control_ack",
      sessionId: m.sessionId,
      requestId: m.requestId,
      enabled: m.enabled,
      ok: false,
      reason: "unsupported",
    }),
  session_time_limit_control: (m, h) =>
    h.reply({
      type: "session_time_limit_control_ack",
      sessionId: m.sessionId,
      requestId: m.requestId,
      ok: false,
      error: "unknown_session",
    }),
  agent_state: noop,
  recording_control: (m, h) =>
    h.reply({
      type: "recording_control_ack",
      sessionId: m.sessionId,
      action: m.action,
      requestId: m.requestId,
      ok: false,
      reason: "unsupported",
    }),
  telephony_control: (m, h) =>
    h.reply({
      type: "telephony_control_ack",
      sessionId: m.sessionId,
      action: m.action,
      requestId: m.requestId,
      result: "unsupported",
    }),
  conversation_history_control: (m, h) =>
    h.reply({
      type: "conversation_history_control_ack",
      sessionId: m.sessionId,
      enabled: m.enabled,
      requestId: m.requestId,
      ok: false,
      reason: "unsupported",
    }),
  user_history_request: (m, h) =>
    h.reply({
      type: "user_history_response",
      requestId: m.requestId,
      ok: false,
      reason: "disabled",
      conversations: [],
    }),
  contact_history_request: (m, h) =>
    h.reply({
      type: "contact_history_response",
      requestId: m.requestId,
      ok: false,
      reason: "disabled",
      entries: [],
    }),
  contact_link_proposal: (m, h) =>
    h.reply({
      type: "contact_link_proposal_ack",
      requestId: m.requestId,
      ok: false,
      reason: "unavailable",
    }),
  play: (m, h) =>
    h.reply({
      type: "play_ack",
      requestId: m.requestId,
      ok: false,
      reason: "unsupported",
    }),
  play_status: (m, h) =>
    h.reply({
      type: "play_status_ack",
      requestId: m.requestId,
      ok: false,
      playId: m.playId,
      reason: "unsupported",
    }),
  play_stop: (m, h) =>
    h.reply({
      type: "play_stop_ack",
      requestId: m.requestId,
      ok: false,
      playId: m.playId,
      reason: "unsupported",
    }),
  play_pose: (m, h) =>
    h.reply({
      type: "play_pose_ack",
      requestId: m.requestId,
      ok: false,
      playId: m.playId,
      reason: "unsupported",
    }),
  mix_control: (m, h) =>
    h.reply({
      type: "mix_control_ack",
      action: m.action,
      requestId: m.requestId,
      ok: false,
      reason: "unsupported",
    }),
  stt_control: (m, h) =>
    h.reply({
      type: "stt_control_ack",
      requestId: m.requestId,
      ok: false,
      reason: "unsupported",
    }),
  voice_language_control: (m, h) =>
    h.reply({
      type: "voice_language_control_ack",
      requestId: m.requestId,
      sessionId: m.sessionId,
      ok: false,
      reason: "unavailable",
    }),
  voice_language_prepare: (m, h) =>
    h.reply({
      type: "voice_language_prepare_result",
      sessionId: m.sessionId,
      requestId: m.requestId,
      ok: false,
      ready: false,
      reason: "unavailable",
    }),
  voice_replay_last: (m, h) =>
    h.reply({
      type: "voice_replay_last_result",
      sessionId: m.sessionId,
      requestId: m.requestId,
      ok: false,
      reason: "unavailable",
    }),
  setSpeakerGate: (m, h) =>
    h.reply({
      type: "setSpeakerGateResult",
      requestId: m.requestId,
      sessionId: m.sessionId,
      ok: false,
      reason: "not_available",
    }),
  setLanguageId: (m, h) =>
    h.reply({
      type: "setLanguageIdResult",
      requestId: m.requestId,
      sessionId: m.sessionId,
      ok: false,
      reason: "not_available",
    }),
  resetSpeakerEnrollment: (m, h) =>
    h.reply({
      type: "resetSpeakerEnrollmentResult",
      requestId: m.requestId,
      sessionId: m.sessionId,
      ok: false,
      reason: "not_available",
    }),
  log: (m, h) => h.emit({ type: "log", text: `[${m.level}] ${m.message}` }),
  agent_error: (m, h) => h.emit({ type: "agent_error", text: m.message }),
  node_warning: (m, h) =>
    h.emit({ type: "node_warning", text: `${m.name}: ${m.message}` }),
  send_to_client: (m, h) => {
    let size = Number.POSITIVE_INFINITY;
    try {
      size = JSON.stringify(m.payload)?.length ?? 0;
    } catch {
      // Not serializable: dropped below.
    }
    if (size > MAX_CLIENT_PAYLOAD) {
      h.emit({
        type: "log",
        text: "[warn] A message to the client was dropped: it is larger than 64 KiB.",
      });
      return;
    }
    h.voice?.sendToClient(m.payload);
    const p = m.payload as { text?: unknown } | null;
    h.emit({
      type: "client_message",
      ...(p && typeof p.text === "string" ? { text: p.text } : {}),
      payload: m.payload,
    });
  },
  record_reply: noop,
  send_binary_to_client: (m, h) => {
    h.voice?.sendBinaryToClient(m.data, m.channel);
    h.emit({
      type: "client_message",
      payload: { binary: true, bytes: m.data.length },
    });
  },
  idle_timeout_done: noop,
  session_time_limit_done: noop,
  disconnect_client: (m, h) => {
    // Registered first, then the client is told.
    h.stop("agent_disconnect");
    h.voice?.disconnect(m.reason);
  },
  webhook_handled: noop,
  // The local host has no messaging channel: sends fail with a stable code.
  messaging_send: (m, h) =>
    h.reply({
      type: "messaging_send_result",
      sessionId: m.sessionId,
      requestId: m.requestId,
      ok: false,
      code: "MSG_UNSUPPORTED_ON_CHANNEL",
    }),
  messaging_channels: noop,
  messaging_turn_done: noop,
} satisfies HandlerMap;
