import { reportableFlowErrorCode } from "./flow/core/error-codes.js";
import { randomUUID } from "node:crypto";

import type { SpeechEvent } from "@node-webrtc-rust/sdk/voice";
import { AsyncLocalStorage } from "node:async_hooks";

import type {
  AgentInterruptedMessage,
  RealtimeEventMessage,
  RealtimeToolCallMessage,
  RealtimeToolSpec,
  AgentLogLevel,
  AgentStateName,
  BargeInControlAckMessage,
  SessionTimeLimitControlAckMessage,
  SessionTimeLimitError,
  SessionTimeLimitMessage,
  SessionTimeLimitState,
  AgentLogMessage,
  DataChannelKind,
  MixControlAckMessage,
  MixControlAction,
  MixControlMessage,
  MixControlResult,
  MixPlacement,
  MixPose,
  ParentToChildMessage,
  PlayAckMessage,
  PlayPoseAckMessage,
  PlayPoseResult,
  PlayResult,
  PlayStatusAckMessage,
  PlayStopAckMessage,
  GetPlayResult,
  StopPlayResult,
  SpeakResultMessage,
  SpeakStatus,
  RecordingControlAckMessage,
  RecordingControlAction,
  RecordingControlResult,
  TelephonyControlAckMessage,
  TelephonyControlAction,
  DialClientResult,
  DialClientOutcome,
  DtmfMessage,
  ClientStateChangeMessage,
  ClientJoinMessage,
  ClientLeaveMessage,
  ClientCallState,
  SendDtmfResult,
  HoldClientResult,
  ConversationHistoryControlAckMessage,
  ConversationHistoryControlResult,
  EndUserInfo,
  CallInfo,
  CallParty,
  ClientInfo,
  ClientVoice,
  SessionChannel,
  SessionTransport,
  UserHistoryConversation,
  UserHistoryResponseMessage,
  ContactAccess,
  ContactHistoryChannel,
  ContactHistoryEntry,
  ContactHistoryResponseMessage,
  ContactLinkProposalAckMessage,
  ContactLinkProposalKind,
  ContactInfo,
  UserIdentifiedMessage,
  SttControlAckMessage,
  SttControlResult,
  VoiceControlScope,
  VoiceLanguageControlAckMessage,
  VoiceLanguagePrepareResult,
  VoiceLanguagePrepareResultMessage,
  VoiceLanguageResult,
  VoiceLanguageSwitchSettings,
  VoiceReplayLastResultMessage,
  VoiceReplayResult,
  VoiceSide,
  VoiceVendorSelection,
  WebhookMessage,
  MessagingMessage,
  MessagingSendResultMessage,
  MessagingSendMessage,
  ResetSpeakerEnrollmentResult,
  ResetSpeakerEnrollmentResultMessage,
  SetLanguageIdResult,
  SetLanguageIdResultMessage,
  LanguageIdInfo,
  LanguageIdStateMessage,
  SetSpeakerGateResult,
  SetSpeakerGateResultMessage,
  SpeakerGateBargeInPolicy,
  SpeakerGateInfo,
  SpeakerGateMode,
  SpeakerGateStateMessage,
  SpeakerVerdict,
  UserSpeechIgnoredEvent,
  UserSpeechFinalReason,
  UserUtteranceSplitEvent,
} from "./protocol.js";
import { toPublicProviderId, toWireProviderId } from "./voice-provider-id.js";
import {
  localVoiceSwitchMessage,
  validateVoiceRequest,
} from "./voice-request-validation.js";
import {
  CONTACT_LINK_PROPOSAL_KINDS,
  CONTACT_LINK_PROPOSAL_MAX_REASON,
  CONTACT_LINK_PROPOSAL_MAX_VALUE,
  MIX_REQUIRES_VOICE_PLUS_DATA,
  TTS_POSE_REQUIRES_VOICE,
} from "./protocol.js";
import { DIAL_NUMBER_RE } from "./flow/core/dial.js";
import { isMessagingChannel as isFlowMessagingChannel } from "./flow/core/channel-support.js";
import { FLOW_CHANNELS } from "./flow/core/types.js";
import { SessionSerialQueue } from "./session-serial-queue.js";
import { parseTriggerPayload } from "./flow/core/trigger-payload.js";
import {
  MessagingError,
  validateButtons,
  validateList,
  validateCallButton,
  validatePrivateReply,
  validateIgnoreComments,
  type IgnoreCommentsOptions,
  validateCallPermissionRequest,
  validateMedia,
  validateTemplate,
  validateText,
  type MessageContext,
  type MessageTrigger,
  type MessagingButton,
  type MessagingChannel,
  META_TEXT_CHANNEL_LABEL,
  isMetaTextChannel,
  type MetaTextChannel,
  type MessagingListSection,
  type MessagingReplyMode,
  type MessagingSendResult,
} from "./messaging.js";

export const SESSION_START_INIT_DELAY_ENABLED_ENV =
  "AGENT_SESSION_START_INIT_DELAY_ENABLED";
export const SESSION_START_INIT_DELAY_MS_ENV =
  "AGENT_SESSION_START_INIT_DELAY_MS";
const DEFAULT_SESSION_START_INIT_DELAY_MS = 500;

export interface SessionContext {
  sessionId: string;
  env: Record<string, string>;
  /** How the session was started, e.g. `"telegram_miniapp"`. Absent otherwise. */
  via?: string;
  /**
   * The end user of the session. Set when the project identifies users; `verified`
   * is true only when the platform verified the user. Updated by `onUserIdentified`.
   */
  user?: EndUserInfo;
  /**
   * The contact of the session's end user: one person across voice, web, WhatsApp and
   * Telegram. Absent when the project has no contact store, the contact is not
   * resolved, or access is off (project settings or the agent's `contact` config).
   */
  contact?: ContactInfo;
  /**
   * `whatsapp`, `telegram`, `instagram` or `facebook` on a messaging session, `sip` for a phone call,
   * `webrtc` otherwise (and on older runners).
   */
  channel: SessionChannel;
  /** SIP call metadata (`from`, `to`, `diversion`, allowlisted headers). Present when `channel` is `sip`. */
  call?: CallInfo;
  /**
   * Set for a WhatsApp call, on the start context only. `from` shows only the caller's last
   * 4 digits unless the project turned on "Share the caller's number with your agent"
   * (off by default). Treat it as personal data.
   */
  whatsappCall?: {
    callId: string;
    from: string;
    direction?: "user_initiated" | "business_initiated";
  };
  /**
   * The participant that joined. `kind` is set by the platform, never by the client.
   * Absent on older runners.
   */
  client?: ClientInfo;
  /** `true` when the runner advertises conversation recording for this project. */
  recordingAvailable: boolean;
  /** `true` when the runner advertises conversation history storage for this project. */
  conversationHistoryAvailable: boolean;
  /** `true` when the runner session is Voice+Data and mix group APIs are available. */
  mixAvailable: boolean;
  /** `true` when runner {@link setVoiceLanguage} IPC is available for this session. */
  voiceLanguageSwitchAvailable: boolean;
  /**
   * Language ID of the session. Present only when the runner can switch it with
   * {@link setLanguageId} (`available` is then `true`); `enabled` is whether it
   * was on at that point. Absent on older runners. Use {@link getLanguageId} for
   * the current state after a switch.
   */
  languageId?: LanguageIdInfo;
  /**
   * Caller speaker gate of the session. Present only when the runner can switch
   * it with {@link setSpeakerGate} (`available` is then `true`); `mode` is the
   * mode it started in. Absent on older runners and on nodes without the speaker model. Use {@link getSpeakerGate} for the current mode after a switch.
   */
  speakerGate?: SpeakerGateInfo;
  /** `true` when TTS pose / listener pose APIs are available (voice or Voice+Data). */
  ttsPoseAvailable: boolean;
  /** `true` when the runner reports speak results and accepts speak cancel / barge-in control. */
  speakControlAvailable: boolean;
  /** `true` when the runner accepts session time limit control and runs `onSessionTimeLimit`. */
  sessionTimeLimitAvailable: boolean;
}

export interface SpeechContext {
  sessionId: string;
  /** Participant who spoke, when the runner sends it. Absent on older runners. */
  clientId?: string;
  text: string;
  /**
   * `true` for a final the runner replayed through the new STT after a language
   * switch (see {@link replayLastUtterance}). Absent on older runners.
   */
  replay?: boolean;
  /** Utterance id of the caller's final transcript, when the runner sends one. */
  utteranceId?: string;
  /** Speaker gate verdict. Set in `manual` mode only. */
  speaker?: SpeakerVerdict;
  /** Why the verdict is `unknown` (for example `not_enrolled`, `short`, `timeout`), when the runner sends it. */
  speakerUnknownReason?: string;
  /** Number of speech windows the verdict is based on, when the runner sends it. */
  speakerCheckWindows?: number;
  /** `true` when the verdict was revised by a later check of the same utterance. */
  speakerRechecked?: boolean;
  /**
   * Set only when the runner ended this utterance at a speaker change:
   * `speaker_split`, or `speaker_split_redecode_timeout` when the re-decode of
   * the first part timed out. Other values are not passed on.
   */
  reason?: UserSpeechFinalReason;
}

/** Context of {@link AgentHandlers.onUserSpeechIgnored}. */
export interface UserSpeechIgnoredContext {
  sessionId: string;
  utteranceId: string;
  reason: UserSpeechIgnoredEvent["reason"];
}

/** Context of {@link AgentHandlers.onUserUtteranceSplit}. */
export interface UserUtteranceSplitContext {
  sessionId: string;
  /** Id of the utterance that ends at the split. */
  fromUtteranceId: string;
  /** Id of the utterance that starts at the split. */
  toUtteranceId: string;
  /** Milliseconds into the audio of `fromUtteranceId` where the speaker changed. */
  splitAtMs?: number;
  from?: SpeakerVerdict;
  to?: SpeakerVerdict;
}

/** Spoken-language identification result (`speech.type` is `user_language`). */
export interface UserLanguageContext {
  sessionId: string;
  /** Participant whose speech was identified, when the runner sends it. */
  clientId?: string;
  /** ISO 639-1 code from the parent voice pipeline (`en`, `de`, …). */
  language: string;
}

/** Runner committed a voice language switch (`speech.type` is `voice_language_changed`). */
export interface VoiceLanguageChangedContext {
  sessionId: string;
  /** Participant whose voice changed, when the runner sends it. */
  clientId?: string;
  /** ISO 639-1 code after the runner applied STT/TTS (agent or auto-switch). */
  language: string;
  /** Listening settings of that participant after the change, when the runner sends them. */
  stt?: VoiceSide;
  /** Speaking settings of that participant after the change, when the runner sends them. */
  tts?: VoiceSide;
}

/** What a realtime agent tells the runner at session start. */
export interface RealtimeSessionConfig {
  instructions: string;
  tools: RealtimeToolSpec[];
}
/** A realtime model tool call ({@link RealtimeToolCallMessage} without `type`). */
export type RealtimeToolCallContext = Omit<RealtimeToolCallMessage, "type">;
/** The answer to a realtime tool call. */
export interface RealtimeToolResult {
  output: string;
  isError: boolean;
}
/** A realtime session event ({@link RealtimeEventMessage} without `type`). */
export type RealtimeEventContext = Omit<RealtimeEventMessage, "type">;

/** Interruption report ({@link AgentInterruptedMessage} without `type`). */
export type AgentInterruptedContext = Omit<AgentInterruptedMessage, "type">;

export interface SpeechEventContext {
  sessionId: string;
  /** Participant whose audio produced the event, when the runner sends it. */
  clientId?: string;
}

export interface DataChannelContext {
  sessionId: string;
  /** Parsed JSON when the payload is valid JSON; otherwise the raw string. */
  message: unknown;
  raw: string | null;
  /** Present when the parent forwarded a binary data channel frame. */
  rawBinary: Buffer | null;
  channel: DataChannelKind;
}

export interface AgentStartContext {
  /** Snapshot of `process.env` at child start (includes `AGENT_REDIS_URL` when set). */
  env: Record<string, string>;
}

/** Context for process-wide inbound webhook IPC (`type: "webhook"`). */
export interface WebhookContext {
  eventId: string;
  projectId: string;
  method: string;
  path: string;
  headers: Record<string, string>;
  /** Exact inbound bytes — verify HMAC on this, then `JSON.parse`. */
  body: Buffer;
  contentType: string | null;
  receivedAt: string;
  /** Live session ids on this child (from runner); empty when omitted on older runners. */
  sessionIds: string[];
}

export interface AgentHandlers {
  /**
   * Declared contact access. The runtime serves only the intersection with the
   * project's settings: code narrows, never widens. Validated by {@link defineAgent}.
   */
  contact?: ContactAccess;
  /** Set by `createFlowAgent` only: the `session_start_ack` then carries `flow: true`. */
  flow?: true;
  /**
   * Set by `createRealtimeAgent` only. Called at session start; its result goes to the
   * runner as `realtime_session_config` right before the `session_start_ack`.
   */
  realtime?: (ctx: {
    sessionId: string;
    user?: EndUserInfo;
  }) => RealtimeSessionConfig;
  /** Realtime agents: the model called a tool. The runtime sends the returned result to the runner. */
  onRealtimeToolCall?: (
    ctx: RealtimeToolCallContext,
  ) => Promise<RealtimeToolResult>;
  /** Realtime agents: a session event (transcripts, interruption, error, close). */
  onRealtimeEvent?: (ctx: RealtimeEventContext) => void | Promise<void>;
  /**
   * Runs once when the child registers handlers — before any session IPC is handled.
   * Use for process-wide setup (e.g. connect `ioredis` via `process.env.AGENT_REDIS_URL`).
   * Errors are logged and reported; session IPC is still accepted afterward so the child does not hang.
   */
  onAgentStart?: (ctx: AgentStartContext) => void | Promise<void>;
  /**
   * Process-wide inbound HTTP webhook from the edge (not session-queued).
   * VoiceThere does not verify signatures — use `AGENT_WEBHOOK_SIGNING_SECRET` in
   * `process.env` and verify HMAC on {@link WebhookContext.body} before parsing JSON.
   */
  onWebhook?: (ctx: WebhookContext) => void | Promise<void>;
  /**
   * An inbound message from a messaging channel (WhatsApp) for this session.
   * Reply with the `messaging` send functions (`messaging.sendText`, `messaging.reply`, ...).
   * Messages of one session run one at a time, in order.
   */
  onMessage?: (ctx: MessageContext) => void | Promise<void>;
  /**
   * The session got a verified end user after it started (login mid-call).
   * Called once per change, after `ctx.user` is updated.
   */
  onUserIdentified?: (
    ctx: SessionContext & { user: EndUserInfo },
  ) => void | Promise<void>;
  /**
   * The session's customer context changed while the session was running.
   * `onSessionStart` does not run again. Later handlers get the new value in
   * `env.AGENT_CUSTOMER_CONTEXT`; a handler that was already running keeps its `env`.
   */
  onCustomerContextChange?: (
    ctx: CustomerContextChangeContext,
  ) => void | Promise<void>;
  /** Alias for {@link AgentHandlers.onSessionStart}. */
  onClientJoin?: (ctx: SessionContext) => void | Promise<void>;
  onSessionStart?: (ctx: SessionContext) => void | Promise<void>;
  /** Fired for every speech lifecycle event from the parent voice pipeline. */
  onSpeechEvent?: (
    ctx: SpeechEventContext,
    event: SpeechEvent,
  ) => void | Promise<void>;
  /** Convenience handler — also invoked when `speech.type` is `user_speech_final`. */
  onUserSpeechFinal?: (ctx: SpeechContext) => void | Promise<void>;
  /** Convenience handler — also invoked when `speech.type` is `user_language`. */
  onUserLanguage?: (ctx: UserLanguageContext) => void | Promise<void>;
  /**
   * The speaker gate (`auto` mode) dropped an utterance because it was not the
   * enrolled caller (`user_speech_ignored`). There is no text.
   */
  onUserSpeechIgnored?: (ctx: UserSpeechIgnoredContext) => void | Promise<void>;
  /**
   * The runner split one utterance in two because the speaker changed without a
   * pause (`user_utterance_split`). `from` and `to` can each be `caller` or
   * `other`: a caller who runs into a bystander, or a bystander who runs into
   * the caller. A change from `other` to `caller` is split only when the
   * runner scored an earlier part of the utterance as confidently not the
   * caller (below 0.20); otherwise the whole utterance counts as the caller's,
   * as before. The final of `fromUtteranceId` carries
   * `reason: "speaker_split"`; the rest of the audio becomes `toUtteranceId`.
   * There is no text.
   */
  onUserUtteranceSplit?: (
    ctx: UserUtteranceSplitContext,
  ) => void | Promise<void>;
  /**
   * Runner finished applying a language switch (`voice_language_changed`). Use with
   * project auto-switch or after your own `setVoiceLanguage` calls.
   */
  onVoiceLanguageChanged?: (
    ctx: VoiceLanguageChangedContext,
  ) => void | Promise<void>;
  /**
   * The caller cut the agent's speech. Reports what was heard and what was not,
   * delivered in session order before the next `user_speech_final`. Only runners that
   * advertise `speakControlAvailable` send it.
   */
  onAgentInterrupted?: (ctx: AgentInterruptedContext) => void | Promise<void>;
  /** Alias for {@link AgentHandlers.onSessionEnd}. */
  onClientLeave?: (ctx: {
    sessionId: string;
    /** The participant that left. Absent on older runners. */
    client?: ClientInfo;
  }) => void | Promise<void>;
  onSessionEnd?: (ctx: { sessionId: string }) => void | Promise<void>;
  /**
   * A phone participant pressed a key (RFC 4733 event, one call per key press).
   * Only runners that advertise `telephonyAvailable` send it.
   */
  onDtmf?: (ctx: {
    sessionId: string;
    clientId: string;
    digit: string;
  }) => void | Promise<void>;
  /**
   * A phone participant's call leg changed state. Additive: sessions without a
   * phone leg never get it.
   */
  onClientStateChange?: (ctx: {
    sessionId: string;
    clientId: string;
    state: ClientCallState;
  }) => void | Promise<void>;
  /** Browser data channel JSON (chat, custom app protocol). */
  onDataChannelMessage?: (ctx: DataChannelContext) => void | Promise<void>;
  /** Browser data channel binary (game state, custom framing). */
  onDataChannelBinary?: (ctx: DataChannelContext) => void | Promise<void>;
  /**
   * Idle timeout fired — run cleanup before the runner disconnects the peer.
   * Must not throw; errors are logged and reported as session errors.
   */
  onIdleTimeout?: (ctx: IdleTimeoutContext) => void | Promise<void>;
  /**
   * The session time limit was reached. Runs before the client is told and before
   * the session closes: speak a goodbye here. The runner waits up to `ctx.graceMs`
   * (10 s) for this hook. Must not throw; errors are reported to your agent logs.
   */
  onSessionTimeLimit?: (ctx: SessionTimeLimitContext) => void | Promise<void>;
  /**
   * Optional — runs when handler code throws before runner crash handling.
   * Must not throw; hook errors are logged via {@link agentLog}.
   */
  errorHook?: (ctx: AgentErrorContext) => void | Promise<void>;
}

export interface IdleTimeoutContext {
  sessionId: string;
  projectId?: string;
  buildId?: string;
  env: Record<string, string>;
  idleTimeoutSeconds: number;
}

export interface SessionTimeLimitContext {
  sessionId: string;
  projectId?: string;
  buildId?: string;
  env: Record<string, string>;
  limitMinutes: number;
  elapsedMs: number;
  /** How long the runner waits for this hook before it closes the session. */
  graceMs: number;
}

export type {
  ClientCallState,
  HoldClientResult,
  SendDtmfResult,
  DialClientResult,
  DialClientOutcome,
  CallInfo,
  CallParty,
  ClientInfo,
  EndUserInfo,
  SessionChannel,
  SessionTransport,
  UserHistoryConversation,
};

export type { SessionTimeLimitState, SessionTimeLimitError };

export type SessionTimeLimitResult =
  | { ok: true; state: SessionTimeLimitState }
  | { ok: false; error: SessionTimeLimitError | "unsupported" | "timeout" };

/** Passed to {@link AgentHandlers.onCustomerContextChange}. */
export interface CustomerContextChangeContext {
  sessionId: string;
  /** The session's env with the new `AGENT_CUSTOMER_CONTEXT`. */
  env: Record<string, string>;
  /** The new customer context. */
  customerContext: Record<string, unknown>;
}

export interface AgentErrorContext {
  sessionId: string;
  projectId?: string;
  buildId?: string;
  env: Record<string, string>;
  error: Error;
  customerContext?: Record<string, unknown>;
}

function isSpeakResultMessage(value: unknown): value is SpeakResultMessage {
  if (!value || typeof value !== "object") return false;
  const msg = value as { type?: string; requestId?: unknown };
  return msg.type === "speak_result" && typeof msg.requestId === "string";
}

function isBargeInControlAckMessage(
  value: unknown,
): value is BargeInControlAckMessage {
  if (!value || typeof value !== "object") return false;
  const msg = value as { type?: string; requestId?: unknown };
  return (
    msg.type === "barge_in_control_ack" && typeof msg.requestId === "string"
  );
}

function isSessionTimeLimitControlAckMessage(
  value: unknown,
): value is SessionTimeLimitControlAckMessage {
  if (!value || typeof value !== "object") return false;
  const msg = value as { type?: string; requestId?: unknown };
  return (
    msg.type === "session_time_limit_control_ack" &&
    typeof msg.requestId === "string"
  );
}

function isPlayAckMessage(value: unknown): value is PlayAckMessage {
  if (!value || typeof value !== "object") return false;
  const msg = value as { type?: string; requestId?: unknown };
  return msg.type === "play_ack" && typeof msg.requestId === "string";
}

function isPlayStatusAckMessage(value: unknown): value is PlayStatusAckMessage {
  if (!value || typeof value !== "object") return false;
  const msg = value as { type?: string; requestId?: unknown };
  return msg.type === "play_status_ack" && typeof msg.requestId === "string";
}

function isPlayStopAckMessage(value: unknown): value is PlayStopAckMessage {
  if (!value || typeof value !== "object") return false;
  const msg = value as { type?: string; requestId?: unknown };
  return msg.type === "play_stop_ack" && typeof msg.requestId === "string";
}

function isPlayPoseAckMessage(value: unknown): value is PlayPoseAckMessage {
  if (!value || typeof value !== "object") return false;
  const msg = value as { type?: string; requestId?: unknown };
  return msg.type === "play_pose_ack" && typeof msg.requestId === "string";
}

function isRecordingControlAckMessage(
  value: unknown,
): value is RecordingControlAckMessage {
  if (!value || typeof value !== "object") return false;
  const msg = value as { type?: string; requestId?: unknown };
  return (
    msg.type === "recording_control_ack" && typeof msg.requestId === "string"
  );
}

function isTelephonyControlAckMessage(
  value: unknown,
): value is TelephonyControlAckMessage {
  if (!value || typeof value !== "object") return false;
  const msg = value as { type?: string; requestId?: unknown };
  return (
    msg.type === "telephony_control_ack" && typeof msg.requestId === "string"
  );
}

function isConversationHistoryControlAckMessage(
  value: unknown,
): value is ConversationHistoryControlAckMessage {
  if (!value || typeof value !== "object") return false;
  const msg = value as { type?: string; requestId?: unknown };
  return (
    msg.type === "conversation_history_control_ack" &&
    typeof msg.requestId === "string"
  );
}

function isUserHistoryResponseMessage(
  value: unknown,
): value is UserHistoryResponseMessage {
  if (!value || typeof value !== "object") return false;
  const msg = value as { type?: string; requestId?: unknown };
  return (
    msg.type === "user_history_response" && typeof msg.requestId === "string"
  );
}

function isContactLinkProposalAckMessage(
  value: unknown,
): value is ContactLinkProposalAckMessage {
  if (!value || typeof value !== "object") return false;
  const msg = value as { type?: string; requestId?: unknown };
  return (
    msg.type === "contact_link_proposal_ack" &&
    typeof msg.requestId === "string"
  );
}

function isContactHistoryResponseMessage(
  value: unknown,
): value is ContactHistoryResponseMessage {
  if (!value || typeof value !== "object") return false;
  const msg = value as { type?: string; requestId?: unknown };
  return (
    msg.type === "contact_history_response" && typeof msg.requestId === "string"
  );
}

function isMixControlAckMessage(value: unknown): value is MixControlAckMessage {
  if (!value || typeof value !== "object") return false;
  const msg = value as { type?: string; requestId?: unknown };
  return msg.type === "mix_control_ack" && typeof msg.requestId === "string";
}

function isSttControlAckMessage(value: unknown): value is SttControlAckMessage {
  if (!value || typeof value !== "object") return false;
  const msg = value as { type?: string; requestId?: unknown };
  return msg.type === "stt_control_ack" && typeof msg.requestId === "string";
}

function isVoiceLanguageControlAckMessage(
  value: unknown,
): value is VoiceLanguageControlAckMessage {
  if (!value || typeof value !== "object") return false;
  const msg = value as { type?: string; requestId?: unknown };
  return (
    msg.type === "voice_language_control_ack" &&
    typeof msg.requestId === "string"
  );
}

function isVoiceLanguagePrepareResultMessage(
  value: unknown,
): value is VoiceLanguagePrepareResultMessage {
  if (!value || typeof value !== "object") return false;
  const msg = value as { type?: string; requestId?: unknown };
  return (
    msg.type === "voice_language_prepare_result" &&
    typeof msg.requestId === "string"
  );
}

function isSetSpeakerGateResultMessage(
  value: unknown,
): value is SetSpeakerGateResultMessage {
  if (!value || typeof value !== "object") return false;
  const msg = value as { type?: string; requestId?: unknown };
  return (
    msg.type === "setSpeakerGateResult" && typeof msg.requestId === "string"
  );
}

function isSpeakerGateStateMessage(
  value: unknown,
): value is SpeakerGateStateMessage {
  if (!value || typeof value !== "object") return false;
  const msg = value as {
    type?: string;
    sessionId?: unknown;
    mode?: unknown;
    bargeIn?: unknown;
  };
  return (
    msg.type === "speaker_gate_state" &&
    typeof msg.sessionId === "string" &&
    typeof msg.mode === "string" &&
    SPEAKER_GATE_MODES.includes(msg.mode) &&
    (msg.bargeIn === undefined ||
      (typeof msg.bargeIn === "string" &&
        SPEAKER_GATE_BARGE_IN.includes(msg.bargeIn)))
  );
}

function isSetLanguageIdResultMessage(
  value: unknown,
): value is SetLanguageIdResultMessage {
  if (!value || typeof value !== "object") return false;
  const msg = value as { type?: string; requestId?: unknown };
  return (
    msg.type === "setLanguageIdResult" && typeof msg.requestId === "string"
  );
}

function isLanguageIdStateMessage(
  value: unknown,
): value is LanguageIdStateMessage {
  if (!value || typeof value !== "object") return false;
  const msg = value as {
    type?: string;
    sessionId?: unknown;
    enabled?: unknown;
  };
  return (
    msg.type === "languageIdState" &&
    typeof msg.sessionId === "string" &&
    typeof msg.enabled === "boolean"
  );
}

function isResetSpeakerEnrollmentResultMessage(
  value: unknown,
): value is ResetSpeakerEnrollmentResultMessage {
  if (!value || typeof value !== "object") return false;
  const msg = value as { type?: string; requestId?: unknown };
  return (
    msg.type === "resetSpeakerEnrollmentResult" &&
    typeof msg.requestId === "string"
  );
}

function isVoiceReplayLastResultMessage(
  value: unknown,
): value is VoiceReplayLastResultMessage {
  if (!value || typeof value !== "object") return false;
  const msg = value as { type?: string; requestId?: unknown };
  return (
    msg.type === "voice_replay_last_result" && typeof msg.requestId === "string"
  );
}

function isWebhookMessage(value: unknown): value is WebhookMessage {
  if (!value || typeof value !== "object") return false;
  const msg = value as {
    type?: string;
    eventId?: unknown;
    projectId?: unknown;
  };
  return (
    msg.type === "webhook" &&
    typeof msg.eventId === "string" &&
    typeof msg.projectId === "string"
  );
}

function isMessagingSendResultMessage(
  value: unknown,
): value is MessagingSendResultMessage {
  if (!value || typeof value !== "object") return false;
  const msg = value as { type?: string; requestId?: unknown };
  return (
    msg.type === "messaging_send_result" && typeof msg.requestId === "string"
  );
}

function coerceInboundBinary(value: unknown): Buffer | null {
  if (!value) return null;
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (ArrayBuffer.isView(value)) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }
  if (typeof value === "object") {
    const maybeBufferLike = value as { type?: unknown; data?: unknown };
    if (
      maybeBufferLike.type === "Buffer" &&
      Array.isArray(maybeBufferLike.data)
    ) {
      return Buffer.from(maybeBufferLike.data);
    }
  }
  return null;
}

function normalizeWebhookHeaders(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object") return {};
  const out: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (typeof raw === "string") {
      out[key] = raw;
    }
  }
  return out;
}

function isParentMessage(value: unknown): value is ParentToChildMessage {
  if (!value || typeof value !== "object") return false;
  const msg = value as { type?: string };
  return (
    msg.type === "session_start" ||
    msg.type === "speech_event" ||
    msg.type === "session_end" ||
    msg.type === "data_channel_message" ||
    msg.type === "data_channel_binary" ||
    msg.type === "idle_timeout" ||
    msg.type === "session_time_limit" ||
    msg.type === "session_time_limit_control_ack" ||
    msg.type === "recording_control_ack" ||
    msg.type === "telephony_control_ack" ||
    msg.type === "dtmf" ||
    msg.type === "client_state_change" ||
    msg.type === "client_join" ||
    msg.type === "client_leave" ||
    msg.type === "conversation_history_control_ack" ||
    msg.type === "user_identified" ||
    msg.type === "session_update" ||
    msg.type === "user_history_response" ||
    msg.type === "contact_history_response" ||
    msg.type === "contact_link_proposal_ack" ||
    msg.type === "play_ack" ||
    msg.type === "play_status_ack" ||
    msg.type === "play_stop_ack" ||
    msg.type === "play_pose_ack" ||
    msg.type === "mix_control_ack" ||
    msg.type === "stt_control_ack" ||
    msg.type === "voice_language_control_ack" ||
    msg.type === "voice_language_prepare_result" ||
    msg.type === "voice_replay_last_result" ||
    msg.type === "setSpeakerGateResult" ||
    msg.type === "resetSpeakerEnrollmentResult" ||
    msg.type === "speaker_gate_state" ||
    msg.type === "setLanguageIdResult" ||
    msg.type === "languageIdState" ||
    msg.type === "speak_result" ||
    msg.type === "barge_in_control_ack" ||
    msg.type === "agent_interrupted" ||
    msg.type === "webhook" ||
    msg.type === "messaging_message" ||
    msg.type === "messaging_send_result" ||
    msg.type === "realtime_tool_call" ||
    msg.type === "realtime_event"
  );
}

/** Parent IPC tied to a `sessionId` (excludes process-wide `webhook` and control acks). */
type SessionScopedParentMessage = Exclude<
  ParentToChildMessage,
  | WebhookMessage
  | MessagingSendResultMessage
  | RecordingControlAckMessage
  | TelephonyControlAckMessage
  | ConversationHistoryControlAckMessage
  | UserHistoryResponseMessage
  | ContactHistoryResponseMessage
  | ContactLinkProposalAckMessage
  | PlayAckMessage
  | PlayStatusAckMessage
  | PlayStopAckMessage
  | PlayPoseAckMessage
  | MixControlAckMessage
  | SttControlAckMessage
  | VoiceLanguageControlAckMessage
  | VoiceLanguagePrepareResultMessage
  | VoiceReplayLastResultMessage
  | SetSpeakerGateResultMessage
  | ResetSpeakerEnrollmentResultMessage
  | SpeakerGateStateMessage
  | SetLanguageIdResultMessage
  | LanguageIdStateMessage
  | SpeakResultMessage
  | BargeInControlAckMessage
  | SessionTimeLimitControlAckMessage
>;

function isSessionScopedParentMessage(
  value: unknown,
): value is SessionScopedParentMessage {
  return (
    isParentMessage(value) &&
    !isWebhookMessage(value) &&
    !isMessagingSendResultMessage(value)
  );
}

function parseDataChannelPayload(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

const peerEnvBySessionId = new Map<string, Record<string, string>>();
/** Cached from `session_start.recordingAvailable` until `session_end`. */
const recordingAvailableBySessionId = new Map<string, boolean>();
/** Cached from `session_start.conversationHistoryAvailable` until `session_end`. */
const conversationHistoryAvailableBySessionId = new Map<string, boolean>();
/** Cached from `session_start.endUser` / `user_identified` / `session_update` until `session_end`. */
const endUserBySessionId = new Map<string, EndUserInfo>();
/** The session's contact after the agent's `contact` config narrowed it. */
const contactBySessionId = new Map<string, ContactInfo>();
/** Contact access declared in `defineAgent` (set once per process). */
let declaredContactAccess: ContactAccess | undefined;
/** Cached from `session_start.channel` / `call` / `client` until `session_end`. */
const callBySessionId = new Map<string, CallInfo>();

/**
 * Picks `{ callId, from, direction? }` from a session_start `whatsappCall`; absent unless
 * `callId` and `from` are non-empty strings. `direction` is kept only when it is one of the
 * two known values.
 */
function whatsappCallOf(raw: unknown):
  | {
      callId: string;
      from: string;
      direction?: "user_initiated" | "business_initiated";
    }
  | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const { callId, from, direction } = raw as Record<string, unknown>;
  if (typeof callId !== "string" || callId === "") return undefined;
  if (typeof from !== "string" || from === "") return undefined;
  return {
    callId,
    from,
    ...(direction === "user_initiated" || direction === "business_initiated"
      ? { direction }
      : {}),
  };
}
const channelBySessionId = new Map<string, SessionChannel>();
const clientBySessionId = new Map<string, ClientInfo>();
/** Cached from `session_start.telephonyAvailable` until `session_end`. */
const telephonyAvailableBySessionId = new Map<string, boolean>();
/** Every participant seen in `session_start.client`, by session then client id. */
const clientsBySessionId = new Map<string, Map<string, ClientInfo>>();
/** Cached from `session_start.mixAvailable` until `session_end`. */
const mixAvailableBySessionId = new Map<string, boolean>();
/** Cached from `session_start.voiceLanguageSwitchAvailable` until `session_end`. */
const voiceLanguageSwitchAvailableBySessionId = new Map<string, boolean>();
/** Last known ISO 639-1 per session (setVoiceLanguage ack or speech events). */
const lastVoiceLanguageBySessionId = new Map<string, string>();
/**
 * Language the voice was really switched to (ok ack, `voice_language_changed`),
 * never a detected one. `""` after an ack for one side only: the two sides may
 * differ, so nothing counts as already switched.
 */
const appliedVoiceLanguageBySessionId = new Map<string, string>();
/**
 * Whether the last change of a client (`""` = the whole session) reached one
 * side only. A `voice_language_changed` without `from` repeats the current
 * state with one language for both sides, so it cannot tell.
 */
const partialVoiceChangeBySessionId = new Map<string, Map<string, boolean>>();
/**
 * Number of `setVoiceLanguage` acks that wrote the applied language, per
 * session, counted when they arrive. Acks are handled on arrival and
 * `voice_language_changed` in the queued handler, and the runner announces an
 * apply before its ack: an event that arrived before a later ack is older than
 * what that ack wrote.
 */
const voiceAckCountBySessionId = new Map<string, number>();
/** {@link voiceAckCountBySessionId} when a `voice_language_changed` arrived. */
const voiceEventAckCount = new WeakMap<object, number>();

function setPartialVoiceChange(
  sessionId: string,
  clientId: string | undefined,
  partial: boolean,
): void {
  let m = partialVoiceChangeBySessionId.get(sessionId);
  if (!m || clientId === undefined) {
    m = new Map();
    partialVoiceChangeBySessionId.set(sessionId, m);
  }
  m.set(clientId ?? "", partial);
}

function isPartialVoiceChange(
  sessionId: string,
  clientId: string | undefined,
): boolean {
  const m = partialVoiceChangeBySessionId.get(sessionId);
  return m?.get(clientId ?? "") ?? m?.get("") ?? false;
}
/** Last known language per participant, from `user_language`, `voice_language_changed` and acks that name a `clientId`. */
const lastVoiceLanguageByClient = new Map<string, Map<string, string>>();
const clientVoiceAvailableBySessionId = new Map<string, boolean>();
const clientVoiceWarnedSessionIds = new Set<string>();

function setClientLanguage(
  sessionId: string,
  clientId: string,
  language: string,
): void {
  let m = lastVoiceLanguageByClient.get(sessionId);
  if (!m) {
    m = new Map();
    lastVoiceLanguageByClient.set(sessionId, m);
  }
  m.set(clientId, language);
}

/**
 * The session-level language follows a per-participant change only while that
 * participant is the only one connected; otherwise the change stays on its record.
 */
function updateSessionLanguage(
  sessionId: string,
  clientId: string | undefined,
  language: string,
): void {
  if (
    clientId === undefined ||
    (clientsBySessionId.get(sessionId)?.size ?? 0) <= 1
  ) {
    lastVoiceLanguageBySessionId.set(sessionId, language);
  }
}

/**
 * A session-wide change of both sides stores its language. A partial change, or
 * one that names a client while more than one client is connected, stores `""`:
 * the sides or clients may now differ, so nothing counts as already switched.
 */
function updateAppliedVoiceLanguage(
  sessionId: string,
  clientId: string | undefined,
  language: string,
  partial: boolean,
): void {
  setPartialVoiceChange(sessionId, clientId, partial);
  appliedVoiceLanguageBySessionId.set(
    sessionId,
    !partial &&
      (clientId === undefined ||
        (clientsBySessionId.get(sessionId)?.size ?? 0) <= 1)
      ? language
      : "",
  );
}

/**
 * A client that joins (or joins again) runs the language its join reports, and
 * the runner announces nothing when that does not change. Any other language
 * than the applied one, or none, leaves the applied language unknown.
 */
function noteClientJoinVoice(sessionId: string, client: ClientInfo): void {
  // The runner may have applied a switch in flight before this join.
  for (const pending of pendingVoiceLanguageAcks.values()) {
    if (pending.sessionId === sessionId) pending.clientDiverged = true;
  }
  const applied = appliedVoiceLanguageBySessionId.get(sessionId);
  if (
    applied &&
    (client.voice?.stt?.language !== applied ||
      client.voice?.tts?.language !== applied)
  ) {
    appliedVoiceLanguageBySessionId.set(sessionId, "");
  }
}

/**
 * An auto-switch handled while a switch is in flight may be newer than what the
 * runner applied for that request. One to the requested language agrees with
 * the ack in either order.
 */
function noteAutoSwitchInFlight(sessionId: string, language: string): void {
  for (const pending of pendingVoiceLanguageAcks.values()) {
    if (pending.sessionId === sessionId && pending.language !== language) {
      pending.clientDiverged = true;
    }
  }
}

function isVoiceSide(value: unknown): value is VoiceSide {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { provider?: unknown }).provider === "string" &&
    (value as { provider: string }).provider !== ""
  );
}
/** Cached when `session_start` arrives (not when its queued task runs), updated by a `speaker_gate_state` and a successful switch, until `session_end`. */
const speakerGateBySessionId = new Map<string, SpeakerGateInfo>();
/** The runner answers within a model load at most; an older one never answers. */
const SPEAKER_GATE_ACK_TIMEOUT_MS = 10_000;
const pendingSpeakerGateAcks = new Map<
  string,
  {
    sessionId: string;
    resolve: (result: SetSpeakerGateResult) => void;
    timer: ReturnType<typeof setTimeout>;
  }
>();
/**
 * A `speaker_gate_state` that arrived before `session_start` cached the session.
 * Applied once when `session_start` arrives and caches its `speakerGate`, dropped on `session_end`.
 * The SDK has no logger, so nothing is logged here; the runner's
 * `speaker_gate_state_sent` log records the hand-off.
 */
const pendingSpeakerGateStateBySessionId = new Map<
  string,
  SpeakerGateStateMessage
>();
/** Cached when `session_start` arrives (not when its queued task runs), updated by a successful session-wide switch and by `languageIdState`, until `session_end`. */
const languageIdBySessionId = new Map<string, LanguageIdInfo>();
/** Above the runner's own 20 second wait for the model; an older runner never answers. */
const LANGUAGE_ID_ACK_TIMEOUT_MS = 25_000;
const pendingLanguageIdAcks = new Map<
  string,
  {
    sessionId: string;
    /** Sent without `clientId`, so its answer changes the session state. */
    sessionWide: boolean;
    seq: number;
    resolve: (result: SetLanguageIdResult) => void;
    timer: ReturnType<typeof setTimeout>;
  }
>();
/** Number of the last session-wide switch sent. Never reset, so numbers stay ordered across a repeated `session_start`. */
let languageIdSeq = 0;
/**
 * A `languageIdState` that arrived before `session_start`. Applied once when
 * `session_start` arrives and caches its `languageId`, dropped on `session_end`.
 */
const pendingLanguageIdStateBySessionId = new Map<
  string,
  LanguageIdStateMessage
>();
/** Number of the last session-wide switch whose answer was applied, per session. */
const languageIdAppliedSeqBySessionId = new Map<string, number>();
const pendingSpeakerResets = new Map<
  string,
  {
    sessionId: string;
    resolve: (result: ResetSpeakerEnrollmentResult) => void;
    timer: ReturnType<typeof setTimeout>;
  }
>();
/** Cached from `session_start.ttsPoseAvailable` until `session_end`. */
const ttsPoseAvailableBySessionId = new Map<string, boolean>();
/** Cached from `session_start.speakControlAvailable` until `session_end`. */
const speakControlAvailableBySessionId = new Map<string, boolean>();
const chatReplyRecordAvailableBySessionId = new Map<string, boolean>();
/** Cached from `session_start.sessionTimeLimitAvailable` until `session_end`. */
const sessionTimeLimitAvailableBySessionId = new Map<string, boolean>();
/** Sessions already warned that session time limit control is unavailable. */
const sessionTimeLimitWarnedSessionIds = new Set<string>();
/** Sessions already warned that speak control is unavailable. */
const speakControlWarnedSessionIds = new Set<string>();
/** `<generation>:<message type>` already warned about in {@link warnStaleOutputDropped}. */
const staleOutputWarnedBySessionId = new Map<string, Set<string>>();
/** Sessions that received `session_end`; `speak()` becomes a no-op when no live gen. */
const endedSessionIds = new Set<string>();

const RECORDING_CONTROL_ACK_TIMEOUT_MS = 5000;
/** Fast phase of a telephony control call: the runner's ack once it accepted the request. */
const TELEPHONY_CONTROL_ACK_TIMEOUT_MS = 5000;
/** Defaults of the runner's DTMF sender (RFC 4733), used to size the ack bound. */
const DTMF_DEFAULT_DURATION_MS = 100;
const DTMF_DEFAULT_GAP_MS = 70;
const DTMF_PAUSE_MS = 500;
const DTMF_MAX_DIGITS = 32;
const DTMF_DIGITS_RE = /^[0-9*#A-D,]+$/;
/** Added to a dial's ring `timeoutMs` for the ack bound: first response, leg connect and the runner's own bound. */
const DIAL_SETUP_MARGIN_MS = 30_000;
const DIAL_MIN_TIMEOUT_MS = 5_000;
const DIAL_MAX_TIMEOUT_MS = 60_000;
const DIAL_DEFAULT_TIMEOUT_MS = 30_000;
const CONVERSATION_HISTORY_CONTROL_ACK_TIMEOUT_MS = 5000;
const USER_HISTORY_TIMEOUT_MS = 5000;
const CONTACT_HISTORY_TIMEOUT_MS = 5000;
const CONTACT_LINK_PROPOSAL_TIMEOUT_MS = 5000;
const PLAY_CONTROL_ACK_TIMEOUT_MS = 5000;
const BARGE_IN_CONTROL_ACK_TIMEOUT_MS = 5000;
const SESSION_TIME_LIMIT_ACK_TIMEOUT_MS = 5_000;
const SESSION_TIME_LIMIT_MINUTES_MAX = 1440;
const SESSION_TIME_LIMIT_REASON_MAX = 200;
const SPEAK_RESULT_SAFETY_TIMEOUT_MS = 600_000;

type PendingSpeakResult = {
  sessionId: string;
  turnId?: string;
  resolve: (result: SpeakResult) => void;
  timer: ReturnType<typeof setTimeout>;
};

const pendingSpeakResults = new Map<string, PendingSpeakResult>();

type PendingBargeInAck = {
  sessionId: string;
  resolve: (result: BargeInResult) => void;
  timer: ReturnType<typeof setTimeout>;
};

const pendingBargeInAcks = new Map<string, PendingBargeInAck>();

export interface BargeInResult {
  ok: boolean;
  reason?: "applied" | "unsupported" | "timeout" | "session_ended";
}

type PendingSessionTimeLimitAck = {
  sessionId: string;
  resolve: (result: SessionTimeLimitResult) => void;
  timer: ReturnType<typeof setTimeout>;
};

const pendingSessionTimeLimitAcks = new Map<
  string,
  PendingSessionTimeLimitAck
>();

function handleSessionTimeLimitControlAck(
  message: SessionTimeLimitControlAckMessage,
): void {
  const pending = pendingSessionTimeLimitAcks.get(message.requestId);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingSessionTimeLimitAcks.delete(message.requestId);
  if (message.ok && message.state) {
    pending.resolve({ ok: true, state: message.state });
    return;
  }
  pending.resolve({
    ok: false,
    error: message.error ?? "unknown_session",
  });
}

function handleSpeakResult(message: SpeakResultMessage): void {
  const pending = pendingSpeakResults.get(message.requestId);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingSpeakResults.delete(message.requestId);
  pending.resolve({
    requestId: message.requestId,
    ...(message.turnId !== undefined ? { turnId: message.turnId } : {}),
    status: message.status,
    playedMs: message.playedMs,
    ...(message.synthesizedMs !== undefined
      ? { synthesizedMs: message.synthesizedMs }
      : {}),
    ...(message.errorCode !== undefined
      ? { errorCode: message.errorCode }
      : {}),
  });
}

function handleBargeInControlAck(message: BargeInControlAckMessage): void {
  const pending = pendingBargeInAcks.get(message.requestId);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingBargeInAcks.delete(message.requestId);
  pending.resolve({
    ok: message.ok,
    ...(message.reason ? { reason: message.reason } : {}),
  });
}

function clearPendingSpeakForSession(
  sessionId: string,
  errorCode: string,
): void {
  for (const [requestId, pending] of pendingSpeakResults) {
    if (pending.sessionId !== sessionId) continue;
    clearTimeout(pending.timer);
    pendingSpeakResults.delete(requestId);
    pending.resolve({
      requestId,
      ...(pending.turnId !== undefined ? { turnId: pending.turnId } : {}),
      status: "cancelled",
      playedMs: 0,
      errorCode,
    });
  }
  for (const [requestId, pending] of pendingBargeInAcks) {
    if (pending.sessionId !== sessionId) continue;
    clearTimeout(pending.timer);
    pendingBargeInAcks.delete(requestId);
    pending.resolve({ ok: false, reason: "session_ended" });
  }
  for (const [requestId, pending] of pendingSessionTimeLimitAcks) {
    if (pending.sessionId !== sessionId) continue;
    clearTimeout(pending.timer);
    pendingSessionTimeLimitAcks.delete(requestId);
    pending.resolve({ ok: false, error: "session_closing" });
  }
  speakControlWarnedSessionIds.delete(sessionId);
  sessionTimeLimitWarnedSessionIds.delete(sessionId);
}

/** Max decoded bytes for optional inline `bytes` on {@link play} (base64 in IPC). */
export const PLAY_BYTES_MAX_DECODED_LENGTH = 64 * 1024;

type PendingRecordingAck = {
  sessionId: string;
  resolve: (result: RecordingControlResult) => void;
  timer: ReturnType<typeof setTimeout>;
};

const pendingRecordingAcks = new Map<string, PendingRecordingAck>();

type PendingTelephonyAck = {
  sessionId: string;
  /** Absent for a dial, which has no client yet. */
  clientId?: string;
  resolve: (
    result: string,
    extra?: { clientId?: string; reason?: string },
  ) => void;
  timer: ReturnType<typeof setTimeout>;
};

const pendingTelephonyAcks = new Map<string, PendingTelephonyAck>();

type PendingConversationHistoryAck = {
  sessionId: string;
  resolve: (result: ConversationHistoryControlResult) => void;
  timer: ReturnType<typeof setTimeout>;
};

const pendingConversationHistoryAcks = new Map<
  string,
  PendingConversationHistoryAck
>();

type PendingUserHistory = {
  sessionId: string;
  resolve: (result: UserHistoryResult) => void;
  timer: ReturnType<typeof setTimeout>;
};

const pendingUserHistory = new Map<string, PendingUserHistory>();

/** Result of {@link getUserHistory}. */
export type UserHistoryResult = {
  ok: boolean;
  reason?:
    | "unverified"
    | "disabled"
    | "unavailable"
    | "timeout"
    | "session_ended"
    | "local_mock"
    | string;
  conversations: UserHistoryConversation[];
};

type PendingContactHistory = {
  sessionId: string;
  resolve: (result: ContactHistoryResult) => void;
  timer: ReturnType<typeof setTimeout>;
};

const pendingContactHistory = new Map<string, PendingContactHistory>();

/** Result of {@link getContactHistory}. `entries` are newest first. */
export type ContactHistoryResult = {
  ok: boolean;
  reason?:
    | "no_contact"
    | "disabled"
    | "unavailable"
    | "timeout"
    | "session_ended"
    | "local_mock"
    | string;
  entries: ContactHistoryEntry[];
};

type PendingContactLinkProposal = {
  sessionId: string;
  resolve: (result: ContactLinkProposalResult) => void;
  timer: ReturnType<typeof setTimeout>;
};

const pendingContactLinkProposals = new Map<
  string,
  PendingContactLinkProposal
>();

/**
 * Result of {@link proposeContactLink}. `ok: true` means a pending suggestion was
 * stored; nothing is linked until the customer accepts it.
 */
export type ContactLinkProposalResult = {
  ok: boolean;
  reason?:
    | "no_contact"
    | "rate_limited"
    | "invalid"
    | "unavailable"
    | "timeout"
    | "session_ended"
    | "local_mock"
    | string;
};

type PendingPlayAck = {
  resolve: (result: PlayResult) => void;
  timer: ReturnType<typeof setTimeout>;
};

type PendingPlayStatusAck = {
  playId: string;
  resolve: (result: GetPlayResult) => void;
  timer: ReturnType<typeof setTimeout>;
};

type PendingPlayStopAck = {
  playId: string;
  resolve: (result: StopPlayResult) => void;
  timer: ReturnType<typeof setTimeout>;
};

type PendingPlayPoseAck = {
  playId: string;
  resolve: (result: PlayPoseResult) => void;
  timer: ReturnType<typeof setTimeout>;
};

const pendingPlayAcks = new Map<string, PendingPlayAck>();
const pendingPlayStatusAcks = new Map<string, PendingPlayStatusAck>();
const pendingPlayStopAcks = new Map<string, PendingPlayStopAck>();
const pendingPlayPoseAcks = new Map<string, PendingPlayPoseAck>();

const MIX_CONTROL_ACK_TIMEOUT_MS = 5000;
const STT_CONTROL_ACK_TIMEOUT_MS = 5000;

type PendingMixAck = {
  resolve: (result: MixControlResult) => void;
  timer: ReturnType<typeof setTimeout>;
};

type PendingSttAck = {
  resolve: (result: SttControlResult) => void;
  timer: ReturnType<typeof setTimeout>;
};

const pendingMixAcks = new Map<string, PendingMixAck>();
const pendingSttAcks = new Map<string, PendingSttAck>();

/** Pool create can take several minutes on a cold language. */
const VOICE_LANGUAGE_CONTROL_ACK_TIMEOUT_MS = 660_000;

type PendingVoiceLanguageAck = {
  sessionId?: string;
  clientId?: string;
  /** Scope the runner applies: its deferred ack carries none. */
  scope: VoiceControlScope;
  /** Language the request asked for; unset for a voice-only request. */
  language?: string;
  /**
   * A client joined or auto-switched to another language after the request was
   * sent. It may not run the language the ack names: a join can name the project
   * language while its unit booted with another one, and the ack of a
   * session-wide switch comes only when the last client has finished.
   */
  clientDiverged?: boolean;
  resolve: (result: VoiceLanguageResult) => void;
  timer: ReturnType<typeof setTimeout>;
};

const pendingVoiceLanguageAcks = new Map<string, PendingVoiceLanguageAck>();

/** Older runners never answer prepare / replay, so these stay short. */
const VOICE_LANGUAGE_PREPARE_TIMEOUT_MS = 50_000;
const VOICE_REPLAY_TIMEOUT_MS = 10_000;

const pendingVoiceLanguagePrepares = new Map<
  string,
  {
    resolve: (result: VoiceLanguagePrepareResult) => void;
    timer: ReturnType<typeof setTimeout>;
  }
>();
const pendingVoiceReplays = new Map<
  string,
  {
    resolve: (result: VoiceReplayResult) => void;
    timer: ReturnType<typeof setTimeout>;
  }
>();

/** Cached from `session_start.voiceLanguageSwitch` until `session_end`. */
const voiceLanguageSwitchSettingsBySessionId = new Map<
  string,
  VoiceLanguageSwitchSettings
>();

function handleRecordingControlAck(message: RecordingControlAckMessage): void {
  const pending = pendingRecordingAcks.get(message.requestId);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingRecordingAcks.delete(message.requestId);
  pending.resolve({
    ok: message.ok,
    reason: message.reason,
    requestId: message.requestId,
  });
}

function handleTelephonyControlAck(message: TelephonyControlAckMessage): void {
  const pending = pendingTelephonyAcks.get(message.requestId);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingTelephonyAcks.delete(message.requestId);
  pending.resolve(message.result, {
    ...(typeof message.clientId === "string"
      ? { clientId: message.clientId }
      : {}),
    ...(typeof message.reason === "string" ? { reason: message.reason } : {}),
  });
}

function handleConversationHistoryControlAck(
  message: ConversationHistoryControlAckMessage,
): void {
  const pending = pendingConversationHistoryAcks.get(message.requestId);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingConversationHistoryAcks.delete(message.requestId);
  pending.resolve({
    ok: message.ok,
    reason: message.reason,
    requestId: message.requestId,
  });
}

function handleUserHistoryResponse(message: UserHistoryResponseMessage): void {
  const pending = pendingUserHistory.get(message.requestId);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingUserHistory.delete(message.requestId);
  pending.resolve({
    ok: message.ok,
    ...(message.reason ? { reason: message.reason } : {}),
    conversations: Array.isArray(message.conversations)
      ? message.conversations
      : [],
  });
}

function clearPendingUserHistoryForSession(
  sessionId: string,
  reason: string,
): void {
  for (const [requestId, pending] of pendingUserHistory) {
    if (pending.sessionId !== sessionId) continue;
    clearTimeout(pending.timer);
    pendingUserHistory.delete(requestId);
    pending.resolve({ ok: false, reason, conversations: [] });
  }
}

function handleContactHistoryResponse(
  message: ContactHistoryResponseMessage,
): void {
  const pending = pendingContactHistory.get(message.requestId);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingContactHistory.delete(message.requestId);
  pending.resolve({
    ok: message.ok,
    ...(message.reason ? { reason: message.reason } : {}),
    entries: Array.isArray(message.entries) ? message.entries : [],
  });
}

function handleContactLinkProposalAck(
  message: ContactLinkProposalAckMessage,
): void {
  const pending = pendingContactLinkProposals.get(message.requestId);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingContactLinkProposals.delete(message.requestId);
  pending.resolve({
    ok: message.ok === true,
    ...(typeof message.reason === "string" ? { reason: message.reason } : {}),
  });
}

function clearPendingContactLinkProposalsForSession(
  sessionId: string,
  reason: string,
): void {
  for (const [requestId, pending] of pendingContactLinkProposals) {
    if (pending.sessionId !== sessionId) continue;
    clearTimeout(pending.timer);
    pendingContactLinkProposals.delete(requestId);
    pending.resolve({ ok: false, reason });
  }
}

function clearPendingContactHistoryForSession(
  sessionId: string,
  reason: string,
): void {
  for (const [requestId, pending] of pendingContactHistory) {
    if (pending.sessionId !== sessionId) continue;
    clearTimeout(pending.timer);
    pendingContactHistory.delete(requestId);
    pending.resolve({ ok: false, reason, entries: [] });
  }
}

function handlePlayAck(message: PlayAckMessage): void {
  const pending = pendingPlayAcks.get(message.requestId);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingPlayAcks.delete(message.requestId);
  pending.resolve({
    ok: message.ok,
    ...(message.playId ? { playId: message.playId } : {}),
    reason: message.reason,
    requestId: message.requestId,
  });
}

function handlePlayStatusAck(message: PlayStatusAckMessage): void {
  const pending = pendingPlayStatusAcks.get(message.requestId);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingPlayStatusAcks.delete(message.requestId);
  pending.resolve({
    ok: message.ok,
    playId: message.playId,
    ...(message.status ? { status: message.status } : {}),
    reason: message.reason,
    requestId: message.requestId,
  });
}

function handlePlayStopAck(message: PlayStopAckMessage): void {
  const pending = pendingPlayStopAcks.get(message.requestId);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingPlayStopAcks.delete(message.requestId);
  pending.resolve({
    ok: message.ok,
    playId: message.playId,
    reason: message.reason,
    requestId: message.requestId,
  });
}

function handlePlayPoseAck(message: PlayPoseAckMessage): void {
  const pending = pendingPlayPoseAcks.get(message.requestId);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingPlayPoseAcks.delete(message.requestId);
  pending.resolve({
    ok: message.ok,
    playId: message.playId,
    reason: message.reason,
    requestId: message.requestId,
  });
}

function clearPendingPlayAcks(reason: string): void {
  for (const [requestId, pending] of pendingPlayAcks) {
    clearTimeout(pending.timer);
    pendingPlayAcks.delete(requestId);
    pending.resolve({ ok: false, reason, requestId });
  }
  for (const [requestId, pending] of pendingPlayStatusAcks) {
    clearTimeout(pending.timer);
    pendingPlayStatusAcks.delete(requestId);
    pending.resolve({
      ok: false,
      playId: pending.playId,
      reason,
      requestId,
    });
  }
  for (const [requestId, pending] of pendingPlayStopAcks) {
    clearTimeout(pending.timer);
    pendingPlayStopAcks.delete(requestId);
    pending.resolve({
      ok: false,
      playId: pending.playId,
      reason,
      requestId,
    });
  }
  for (const [requestId, pending] of pendingPlayPoseAcks) {
    clearTimeout(pending.timer);
    pendingPlayPoseAcks.delete(requestId);
    pending.resolve({
      ok: false,
      playId: pending.playId,
      reason,
      requestId,
    });
  }
}

function handleMixControlAck(message: MixControlAckMessage): void {
  const pending = pendingMixAcks.get(message.requestId);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingMixAcks.delete(message.requestId);
  pending.resolve({
    ok: message.ok,
    reason: message.reason,
    requestId: message.requestId,
    ...(message.statuses ? { statuses: message.statuses } : {}),
  });
}

function handleSttControlAck(message: SttControlAckMessage): void {
  const pending = pendingSttAcks.get(message.requestId);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingSttAcks.delete(message.requestId);
  pending.resolve({
    ok: message.ok,
    reason: message.reason,
    requestId: message.requestId,
  });
}

function clearPendingMixAcks(reason: string): void {
  for (const [requestId, pending] of pendingMixAcks) {
    clearTimeout(pending.timer);
    pendingMixAcks.delete(requestId);
    pending.resolve({ ok: false, reason, requestId });
  }
}

function clearPendingSttAcks(reason: string): void {
  for (const [requestId, pending] of pendingSttAcks) {
    clearTimeout(pending.timer);
    pendingSttAcks.delete(requestId);
    pending.resolve({ ok: false, reason, requestId });
  }
}

function handleVoiceLanguageControlAck(
  message: VoiceLanguageControlAckMessage,
): void {
  const pending = pendingVoiceLanguageAcks.get(message.requestId);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingVoiceLanguageAcks.delete(message.requestId);
  if (message.ok && message.language?.trim()) {
    const clientId = pending.clientId ?? message.clientId;
    if (clientId) {
      setClientLanguage(message.sessionId, clientId, message.language.trim());
    }
    updateSessionLanguage(message.sessionId, clientId, message.language.trim());
    voiceAckCountBySessionId.set(
      message.sessionId,
      (voiceAckCountBySessionId.get(message.sessionId) ?? 0) + 1,
    );
    updateAppliedVoiceLanguage(
      message.sessionId,
      clientId,
      message.language.trim(),
      (message.scope ?? pending.scope) !== "both",
    );
    if (pending.clientDiverged) {
      appliedVoiceLanguageBySessionId.set(message.sessionId, "");
    }
  }
  const text =
    message.message ??
    (message.ok ? undefined : localVoiceSwitchMessage(message.reason));
  pending.resolve({
    ok: message.ok,
    reason: message.reason,
    ...(text ? { message: text } : {}),
    requestId: message.requestId,
    ...(message.language ? { language: message.language } : {}),
    ...(message.voice ? { voice: message.voice } : {}),
    ...(message.stt ? { stt: message.stt } : {}),
    ...(message.scope ? { scope: message.scope } : {}),
    ...(message.sttProvider
      ? { sttProvider: toPublicProviderId(message.sttProvider) }
      : {}),
    ...(message.ttsProvider
      ? { ttsProvider: toPublicProviderId(message.ttsProvider) }
      : {}),
  });
}

function handleVoiceLanguagePrepareResult(
  message: VoiceLanguagePrepareResultMessage,
): void {
  const pending = pendingVoiceLanguagePrepares.get(message.requestId);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingVoiceLanguagePrepares.delete(message.requestId);
  const text =
    message.message ??
    (message.ok && message.ready
      ? undefined
      : localVoiceSwitchMessage(message.reason));
  pending.resolve({
    ok: message.ok,
    ready: message.ready,
    reason: message.reason,
    ...(text ? { message: text } : {}),
    ...(message.language ? { language: message.language } : {}),
  });
}

function handleSetSpeakerGateResult(
  message: SetSpeakerGateResultMessage,
): void {
  const pending = pendingSpeakerGateAcks.get(message.requestId);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingSpeakerGateAcks.delete(message.requestId);
  if (message.ok) {
    speakerGateBySessionId.set(pending.sessionId, {
      available: true,
      mode: message.mode,
      bargeIn: message.bargeIn,
    });
    pending.resolve({
      ok: true,
      mode: message.mode,
      bargeIn: message.bargeIn,
    });
    return;
  }
  pending.resolve({ ok: false, reason: message.reason });
}

function handleSetLanguageIdResult(message: SetLanguageIdResultMessage): void {
  const pending = pendingLanguageIdAcks.get(message.requestId);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingLanguageIdAcks.delete(message.requestId);
  if (!message.ok) {
    pending.resolve({ ok: false, reason: message.reason });
    return;
  }
  if (pending.sessionWide) {
    // Answers can arrive in any order: the request sent last decides.
    const applied = languageIdAppliedSeqBySessionId.get(pending.sessionId) ?? 0;
    if (pending.seq > applied) {
      languageIdAppliedSeqBySessionId.set(pending.sessionId, pending.seq);
      languageIdBySessionId.set(pending.sessionId, {
        available: true,
        enabled: message.enabled,
      });
    }
  }
  pending.resolve({
    ok: true,
    enabled: message.enabled,
    loadMs: message.loadMs,
  });
}

function handleLanguageIdState(message: LanguageIdStateMessage): void {
  if (endedSessionIds.has(message.sessionId)) return;
  const prev = languageIdBySessionId.get(message.sessionId);
  if (!prev) {
    pendingLanguageIdStateBySessionId.set(message.sessionId, message);
    return;
  }
  if (!prev.available) return;
  languageIdBySessionId.set(message.sessionId, {
    available: true,
    enabled: message.enabled,
  });
}

function clearPendingLanguageIdAcks(
  reason: "not_available" | "session_ended",
  sessionId?: string,
): void {
  for (const [requestId, pending] of pendingLanguageIdAcks) {
    if (sessionId !== undefined && pending.sessionId !== sessionId) continue;
    clearTimeout(pending.timer);
    pendingLanguageIdAcks.delete(requestId);
    pending.resolve({ ok: false, reason });
  }
}

function handleResetSpeakerEnrollmentResult(
  message: ResetSpeakerEnrollmentResultMessage,
): void {
  const pending = pendingSpeakerResets.get(message.requestId);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingSpeakerResets.delete(message.requestId);
  pending.resolve(
    message.ok ? { ok: true } : { ok: false, reason: message.reason },
  );
}

function applySpeakerGateState(
  prev: SpeakerGateInfo,
  message: SpeakerGateStateMessage,
): SpeakerGateInfo {
  return {
    available: true,
    mode: message.mode,
    bargeIn: message.bargeIn ?? prev.bargeIn,
  };
}

function handleSpeakerGateState(message: SpeakerGateStateMessage): void {
  if (endedSessionIds.has(message.sessionId)) return;
  const prev = speakerGateBySessionId.get(message.sessionId);
  if (prev) {
    if (prev.available) {
      speakerGateBySessionId.set(
        message.sessionId,
        applySpeakerGateState(prev, message),
      );
    }
    return;
  }
  pendingSpeakerGateStateBySessionId.set(message.sessionId, message);
}

function clearPendingSpeakerRequestsForSession(
  sessionId: string,
  reason: "session_ended",
): void {
  for (const [requestId, pending] of pendingSpeakerGateAcks) {
    if (pending.sessionId !== sessionId) continue;
    clearTimeout(pending.timer);
    pendingSpeakerGateAcks.delete(requestId);
    pending.resolve({ ok: false, reason });
  }
  for (const [requestId, pending] of pendingSpeakerResets) {
    if (pending.sessionId !== sessionId) continue;
    clearTimeout(pending.timer);
    pendingSpeakerResets.delete(requestId);
    pending.resolve({ ok: false, reason });
  }
}

function clearPendingSpeakerGateAcks(reason: "not_available"): void {
  for (const [requestId, pending] of pendingSpeakerGateAcks) {
    clearTimeout(pending.timer);
    pendingSpeakerGateAcks.delete(requestId);
    pending.resolve({ ok: false, reason });
  }
  for (const [requestId, pending] of pendingSpeakerResets) {
    clearTimeout(pending.timer);
    pendingSpeakerResets.delete(requestId);
    pending.resolve({ ok: false, reason });
  }
}

function handleVoiceReplayLastResult(
  message: VoiceReplayLastResultMessage,
): void {
  const pending = pendingVoiceReplays.get(message.requestId);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingVoiceReplays.delete(message.requestId);
  pending.resolve({ ok: message.ok, reason: message.reason });
}

function clearPendingVoiceLanguageAcks(reason: string): void {
  for (const [requestId, pending] of pendingVoiceLanguageAcks) {
    clearTimeout(pending.timer);
    pendingVoiceLanguageAcks.delete(requestId);
    pending.resolve({ ok: false, reason, requestId });
  }
  for (const [requestId, pending] of pendingVoiceLanguagePrepares) {
    clearTimeout(pending.timer);
    pendingVoiceLanguagePrepares.delete(requestId);
    pending.resolve({ ok: false, ready: false, reason });
  }
  for (const [requestId, pending] of pendingVoiceReplays) {
    clearTimeout(pending.timer);
    pendingVoiceReplays.delete(requestId);
    pending.resolve({ ok: false, reason });
  }
}

function isMixAvailableInProcess(): boolean {
  for (const available of mixAvailableBySessionId.values()) {
    if (available) return true;
  }
  return false;
}

function assertMixAvailable(): void {
  if (!isMixAvailableInProcess()) {
    throw new Error(MIX_REQUIRES_VOICE_PLUS_DATA);
  }
}

function isTtsPoseAvailableInProcess(): boolean {
  for (const available of ttsPoseAvailableBySessionId.values()) {
    if (available) return true;
  }
  return false;
}

function assertTtsPoseAvailable(): void {
  if (!isTtsPoseAvailableInProcess()) {
    throw new Error(TTS_POSE_REQUIRES_VOICE);
  }
}

function clearPendingRecordingAcksForSession(
  sessionId: string,
  reason: string,
): void {
  for (const [requestId, pending] of pendingRecordingAcks) {
    if (pending.sessionId !== sessionId) continue;
    clearTimeout(pending.timer);
    pendingRecordingAcks.delete(requestId);
    pending.resolve({ ok: false, reason, requestId });
  }
}

function clearPendingTelephonyAcksForSession(
  sessionId: string,
  result: string,
): void {
  for (const [requestId, pending] of pendingTelephonyAcks) {
    if (pending.sessionId !== sessionId) continue;
    clearTimeout(pending.timer);
    pendingTelephonyAcks.delete(requestId);
    pending.resolve(result);
  }
}

function clearPendingTelephonyAcksForClient(
  sessionId: string,
  clientId: string,
  result: string,
): void {
  for (const [requestId, pending] of pendingTelephonyAcks) {
    if (pending.sessionId !== sessionId || pending.clientId !== clientId) {
      continue;
    }
    clearTimeout(pending.timer);
    pendingTelephonyAcks.delete(requestId);
    pending.resolve(result);
  }
}

const DTMF_DIGIT_RE = /^[0-9*#A-D]$/;
const CLIENT_CALL_STATES: ReadonlySet<string> = new Set([
  "ringing",
  "answered",
  "busy",
  "no_answer",
  "failed",
  "ended",
]);

function clearPendingConversationHistoryAcksForSession(
  sessionId: string,
  reason: string,
): void {
  for (const [requestId, pending] of pendingConversationHistoryAcks) {
    if (pending.sessionId !== sessionId) continue;
    clearTimeout(pending.timer);
    pendingConversationHistoryAcks.delete(requestId);
    pending.resolve({ ok: false, reason, requestId });
  }
}

function isVoicethereAgentChild(): boolean {
  return (
    typeof process.send === "function" &&
    process.connected !== false &&
    typeof process.env.__CHILD_BUNDLE_PATH__ === "string" &&
    process.env.__CHILD_BUNDLE_PATH__.trim().length > 0
  );
}

export type SessionExecutionStore = {
  sessionId: string;
  generation: number;
};

/**
 * Generation-aware execution context for inbound handlers. Outbound helpers
 * (`speak`, `sendToClient`, …) consult this so a late old-generation callback
 * cannot emit after `clear` / session-id reuse.
 */
const sessionExecutionContext = new AsyncLocalStorage<SessionExecutionStore>();

/** @deprecated Prefer {@link sessionExecutionContext}; kept for log session id. */
const agentLogSessionContext = new AsyncLocalStorage<string>();

/**
 * Cross-version contract: the agent runtime sets
 * `globalThis[Symbol.for("voicethere.agent.currentSessionId")]` to a function that
 * returns the orchestrator session id of the handler currently running, or undefined.
 * The loader (shipped with the runner) calls it for each `console.*` line. Do not
 * rename the symbol: the loader and the bundled runtime can be different versions.
 */
export const CURRENT_SESSION_ID_GETTER_KEY = Symbol.for(
  "voicethere.agent.currentSessionId",
);

function currentHandlerSessionId(): string | undefined {
  const id =
    sessionExecutionContext.getStore()?.sessionId ??
    agentLogSessionContext.getStore();
  return id ? id : undefined;
}

let previousSessionIdGetter: (() => unknown) | undefined;

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

/** Chains to a getter installed by another runtime copy; a throwing one yields undefined. */
function currentSessionIdGetter(): string | undefined {
  const own = currentHandlerSessionId();
  if (own) return own;
  try {
    return stringOrUndefined(previousSessionIdGetter?.());
  } catch {
    return undefined;
  }
}

function installCurrentSessionIdGetter(): void {
  const g = globalThis as unknown as Record<symbol, unknown>;
  const previous = g[CURRENT_SESSION_ID_GETTER_KEY];
  if (previous === currentSessionIdGetter) return;
  g[CURRENT_SESSION_ID_GETTER_KEY] = currentSessionIdGetter;
  previousSessionIdGetter =
    typeof previous === "function" ? (previous as () => unknown) : undefined;
}

installCurrentSessionIdGetter();

/** Live inbound queue for the child process (set by {@link defineAgent}). */
let inboundQueueAuthority: SessionSerialQueue | null = null;

/** Idempotent: at most one child-process `unhandledRejection` listener. */
let childUnhandledRejectionGuardInstalled = false;

function normalizeRejectionReason(reason: unknown): Error {
  return reason instanceof Error ? reason : new Error(String(reason));
}

/**
 * Once-per-process safety net for detached customer promises (fire-and-forget
 * work outside awaited handlers). Awaited handler failures stay reported only by
 * the try/catch in {@link defineAgent} — this listener must not double-report those.
 *
 * Does not install `uncaughtException` (a corrupted child must still exit).
 */
function installChildUnhandledRejectionGuard(): void {
  if (childUnhandledRejectionGuardInstalled) {
    return;
  }
  childUnhandledRejectionGuardInstalled = true;

  process.on("unhandledRejection", (reason: unknown) => {
    const err = normalizeRejectionReason(reason);
    const store = sessionExecutionContext.getStore();
    const sessionId =
      store?.sessionId ?? agentLogSessionContext.getStore() ?? "";
    if (!allowSend(sessionId || undefined, "agent_error")) {
      return;
    }
    agentLog(
      "error",
      `unhandledRejection: ${err.message}`,
      sessionId || undefined,
    );
    sendParentMessage({
      type: "agent_error",
      sessionId,
      message: err.message,
      stack: err.stack,
    });
  });
}

/**
 * True when outbound IPC/logs for `sessionId` are allowed under the current
 * generation-aware ALS + live session registration.
 *
 * Detached sends (timers, Redis fan-out) run outside handler ALS. The inbound
 * queue keeps a session row until `session_end` clears it — `isLive` means
 * "still connected/registered", not "a handler is currently running".
 */
export function allowOutboundForSession(sessionId?: string): boolean {
  if (!sessionId) {
    // Process-wide logs without a session are always allowed.
    return true;
  }
  const store = sessionExecutionContext.getStore();
  const queue = inboundQueueAuthority;
  if (store && store.sessionId === sessionId) {
    if (!queue) return !endedSessionIds.has(sessionId);
    return queue.isCurrentGeneration(sessionId, store.generation);
  }
  // No ALS (or cross-session target): require a registered session that has
  // not been marked ended. Stale same-id handlers are blocked via ALS above.
  if (endedSessionIds.has(sessionId)) return false;
  if (!queue) return true;
  return queue.isLive(sessionId);
}

/** {@link allowOutboundForSession} for a send of `messageType`: a refusal of a stale handler leaves a log line. */
function allowSend(
  sessionId: string | undefined,
  messageType: string,
): boolean {
  if (allowOutboundForSession(sessionId)) return true;
  if (sessionId) warnStaleOutputDropped(sessionId, messageType);
  return false;
}

/**
 * One warning per session, generation and message type when a handler of an older
 * generation sends into a session that is still live. Never any content.
 */
function warnStaleOutputDropped(sessionId: string, messageType: string): void {
  const store = sessionExecutionContext.getStore();
  if (!store || store.sessionId !== sessionId) return;
  if (endedSessionIds.has(sessionId)) return;
  if (!inboundQueueAuthority?.isLive(sessionId)) return;
  let warned = staleOutputWarnedBySessionId.get(sessionId);
  if (!warned) {
    warned = new Set();
    staleOutputWarnedBySessionId.set(sessionId, warned);
  }
  const key = `${store.generation}:${messageType}`;
  if (warned.has(key)) return;
  warned.add(key);
  // Outside the stale handler's context, or the gate would refuse this line too.
  sessionExecutionContext.exit(() =>
    agentLog(
      "warn",
      `output dropped: sent by a handler from before the session was started again (type=${messageType})`,
      sessionId,
    ),
  );
}

/** Sent by the runtime itself, not by a customer handler: a refusal leaves no log line. */
const RUNTIME_OWN_MESSAGE_TYPES: ReadonlySet<string> = new Set([
  "session_start_ack",
  "realtime_session_config",
  "idle_timeout_done",
  "session_time_limit_done",
]);

function sendParentMessage(message: unknown): void {
  const msgType =
    message && typeof message === "object" && "type" in message
      ? (message as { type?: string }).type
      : undefined;
  if (
    msgType === "mix_control" ||
    msgType === "stt_control" ||
    msgType === "voice_language_control" ||
    msgType === "voice_language_prepare" ||
    msgType === "voice_replay_last" ||
    msgType === "setSpeakerGate" ||
    msgType === "setLanguageId" ||
    msgType === "resetSpeakerEnrollment"
  ) {
    process.send?.(message as never);
    return;
  }
  if (
    msgType === "play" ||
    msgType === "play_status" ||
    msgType === "play_stop" ||
    msgType === "play_pose"
  ) {
    process.send?.(message as never);
    return;
  }
  if (msgType === "messaging_turn_done") {
    // Exactly one per messaging_message, also when the session ended during the
    // turn: the parent ignores it for a session it no longer has.
    process.send?.(message as never);
    return;
  }

  const sessionId =
    message &&
    typeof message === "object" &&
    "sessionId" in message &&
    typeof (message as { sessionId?: unknown }).sessionId === "string"
      ? (message as { sessionId: string }).sessionId
      : undefined;
  const allowed =
    msgType !== undefined && RUNTIME_OWN_MESSAGE_TYPES.has(msgType)
      ? allowOutboundForSession(sessionId)
      : allowSend(sessionId, msgType ?? "unknown");
  if (!allowed) return;
  process.send?.(message as never);
}

function parseBooleanEnv(
  value: string | undefined,
  defaultValue: boolean,
): boolean {
  if (value === undefined) return defaultValue;
  const normalized = value.trim().toLowerCase();
  if (normalized === "") return defaultValue;
  if (["0", "false", "off", "no"].includes(normalized)) return false;
  if (["1", "true", "on", "yes"].includes(normalized)) return true;
  return defaultValue;
}

function parseNonNegativeIntegerEnv(
  value: string | undefined,
  defaultValue: number,
): number {
  if (value === undefined) return defaultValue;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return defaultValue;
  return Math.floor(parsed);
}

function resolveSessionStartInitDelayMs(): number {
  const enabled = parseBooleanEnv(
    process.env[SESSION_START_INIT_DELAY_ENABLED_ENV],
    true,
  );
  if (!enabled) return 0;
  return parseNonNegativeIntegerEnv(
    process.env[SESSION_START_INIT_DELAY_MS_ENV],
    DEFAULT_SESSION_START_INIT_DELAY_MS,
  );
}

// ---------------------------------------------------------------------------
// Messaging channels (WhatsApp): inbound `onMessage` turns and outbound sends.
// ---------------------------------------------------------------------------

/** Upper bound for one runner answer to a `messaging_send`. */
const MESSAGING_SEND_TIMEOUT_MS = 30_000;

type MessagingStateProvider = (
  sessionId: string,
) => unknown | null | Promise<unknown | null>;

interface PendingMessagingSend {
  sessionId: string;
  resolve: (result: MessagingSendResult) => void;
  reject: (error: MessagingError) => void;
  timer: ReturnType<typeof setTimeout>;
}

const pendingMessagingSends = new Map<string, PendingMessagingSend>();
/** Sends started during the running turn of a session; the turn ends after they settle. */
const messagingTurnSends = new Map<string, Set<Promise<unknown>>>();
const messagingChannelBySessionId = new Map<string, MessagingChannel>();
const messagingLastKindBySessionId = new Map<
  string,
  MessagingMessage["kind"]
>();
let messagingStateProvider: MessagingStateProvider | null = null;
/** `flowState` the parent sent with a session's first message (kept for the session). */
const messagingInboundFlowState = new Map<string, unknown>();

/**
 * @internal Not exported from the package entry. True for a peerless
 * messaging session (session_start carried a channel, or a message arrived).
 */
export function isMessagingSession(sessionId: string): boolean {
  return messagingChannelBySessionId.has(sessionId);
}

/**
 * @internal Not exported from the package entry. The stored state the parent
 * sent with the session's first `messaging_message` (undefined: none).
 */
export function getMessagingInboundFlowState(sessionId: string): unknown {
  return messagingInboundFlowState.get(sessionId);
}

/**
 * @internal Not exported from the package entry. The flow runtime registers a
 * provider that returns the snapshot reported in `messaging_turn_done.flowState`
 * (`null` or no provider: no state).
 */
export function setMessagingStateProvider(
  provider: MessagingStateProvider | null,
): void {
  messagingStateProvider = provider;
}

function messagingSessionIds(): string[] {
  const ids = new Set<string>();
  for (const pending of pendingMessagingSends.values()) {
    ids.add(pending.sessionId);
  }
  for (const id of messagingChannelBySessionId.keys()) ids.add(id);
  for (const id of messagingLastKindBySessionId.keys()) ids.add(id);
  return [...ids];
}

function clearMessagingForSession(sessionId: string): void {
  for (const [requestId, pending] of pendingMessagingSends) {
    if (pending.sessionId !== sessionId) continue;
    clearTimeout(pending.timer);
    pendingMessagingSends.delete(requestId);
    pending.reject(new MessagingError("MSG_SESSION_ENDED"));
  }
  messagingChannelBySessionId.delete(sessionId);
  messagingLastKindBySessionId.delete(sessionId);
  messagingInboundFlowState.delete(sessionId);
}

function handleMessagingSendResult(message: MessagingSendResultMessage): void {
  const pending = pendingMessagingSends.get(message.requestId);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingMessagingSends.delete(message.requestId);
  if (message.ok) {
    pending.resolve({ messageId: message.messageId });
  } else {
    pending.reject(new MessagingError(message.code));
  }
}

/** The session's channel when it is Instagram or Facebook (text only), else undefined. */
function metaTextChannelOf(sessionId: string): MetaTextChannel | undefined {
  const channel = messagingChannelBySessionId.get(sessionId);
  return isMetaTextChannel(channel) ? channel : undefined;
}

/** Announced on every `session_start_ack`: the messaging channels of the shared channel list. */
const SERVED_MESSAGING_CHANNELS = FLOW_CHANNELS.filter(
  isFlowMessagingChannel,
) as MessagingChannel[];

/** True when a session_start `channel` is a messaging channel (not a voice transport). */
function isMessagingSessionChannel(
  channel: unknown,
): channel is MessagingChannel {
  return (
    channel === "whatsapp" ||
    channel === "telegram" ||
    isMetaTextChannel(channel)
  );
}

function messagingChannelOf(sessionId: string): MessagingChannel {
  return messagingChannelBySessionId.get(sessionId) ?? "whatsapp";
}

async function drainMessagingTurnSends(sessionId: string): Promise<void> {
  const set = messagingTurnSends.get(sessionId);
  while (set && set.size > 0) {
    await Promise.allSettled([...set]);
  }
  messagingTurnSends.delete(sessionId);
}

async function handleMessagingMessage(
  message: MessagingMessage,
  handlers: AgentHandlers,
): Promise<void> {
  const sessionId = message.sessionId;
  messagingChannelBySessionId.set(sessionId, message.channel);
  messagingLastKindBySessionId.set(sessionId, message.kind);
  const turnContact = narrowContact(
    parseContactInfo(message.contact),
    declaredContactAccess,
  );
  if (turnContact) contactBySessionId.set(sessionId, turnContact);
  else contactBySessionId.delete(sessionId);
  if (message.flowState !== undefined && message.flowState !== null) {
    messagingInboundFlowState.set(sessionId, message.flowState);
  }
  const turnTrigger = parseMessageTrigger(message.trigger, sessionId);

  let error: string | undefined;
  try {
    if (!handlers.onMessage) {
      // A code agent without onMessage does not serve messaging channels.
      throw new Error("FLOW_CHANNEL_UNSERVED");
    }
    await handlers.onMessage({
      sessionId,
      conversationId: message.conversationId,
      channel: message.channel,
      messageId: message.messageId,
      type: message.kind,
      ...(message.text !== undefined ? { text: message.text } : {}),
      ...(message.transcript !== undefined
        ? { transcript: message.transcript }
        : {}),
      ...(message.interactiveReplyId !== undefined
        ? { interactiveReplyId: message.interactiveReplyId }
        : {}),
      ...(message.media !== undefined
        ? {
            media: {
              mimeType: message.media.mimeType,
              bytes: message.media.bytes,
              ...(message.media.data instanceof Uint8Array
                ? { data: message.media.data }
                : {}),
            },
          }
        : {}),
      receivedAt: message.receivedAt,
      user: message.user,
      ...(turnContact ? { contact: turnContact } : {}),
      ...(turnTrigger ? { trigger: turnTrigger } : {}),
    });
  } catch (cause) {
    const err = cause instanceof Error ? cause : new Error(String(cause));
    error = err.message;
    agentLog("error", `onMessage failed: ${err.message}`, sessionId);
  }

  await drainMessagingTurnSends(sessionId);

  let flowState: unknown | null = null;
  try {
    flowState = (await messagingStateProvider?.(sessionId)) ?? null;
  } catch (cause) {
    const err = cause instanceof Error ? cause : new Error(String(cause));
    error ??= err.message;
  }

  sendParentMessage({
    type: "messaging_turn_done",
    sessionId,
    messageId: message.messageId,
    flowState,
    ...(error !== undefined ? { error } : {}),
  });
}

function sendMessagingRequest(
  sessionId: string,
  kind: MessagingSendMessage["kind"],
  payload: Record<string, unknown>,
): Promise<MessagingSendResult> {
  if (!isVoicethereAgentChild()) {
    return Promise.resolve({ messageId: `local-${randomUUID()}` });
  }
  if (!allowSend(sessionId, "messaging_send")) {
    return Promise.reject(new MessagingError("MSG_SESSION_ENDED"));
  }
  const requestId = randomUUID();
  const promise = new Promise<MessagingSendResult>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingMessagingSends.delete(requestId);
      reject(new MessagingError("MSG_SEND_TIMEOUT"));
    }, MESSAGING_SEND_TIMEOUT_MS);
    pendingMessagingSends.set(requestId, {
      sessionId,
      resolve,
      reject,
      timer,
    });
    sendParentMessage({
      type: "messaging_send",
      sessionId,
      requestId,
      kind,
      payload,
    });
  });
  let tracked = messagingTurnSends.get(sessionId);
  if (!tracked) {
    tracked = new Set();
    messagingTurnSends.set(sessionId, tracked);
  }
  const settled = promise.then(
    () => undefined,
    () => undefined,
  );
  tracked.add(settled);
  void settled.then(() => tracked.delete(settled));
  return promise;
}

/** Send a text message to the conversation of `sessionId`. */
export async function sendText(
  sessionId: string,
  text: string,
): Promise<MessagingSendResult> {
  validateText(text);
  return sendMessagingRequest(sessionId, "text", { text });
}

/**
 * Send `text` as a private reply to the comment that started this turn
 * (Instagram and Facebook only; `MSG_UNSUPPORTED_ON_CHANNEL` on any other channel).
 *
 * It works only in a turn that a comment started (`ctx.trigger.activityId` is
 * set). The call takes no comment id: the platform knows which comment the turn
 * belongs to, and it refuses the send in any other turn. The promise then
 * rejects with a {@link MessagingError}.
 *
 * `text` is limited to 1000 bytes (UTF-8) and is not split; longer text rejects
 * with `MSG_INVALID_MESSAGE`.
 */
export async function sendPrivateReply(
  sessionId: string,
  text: string,
): Promise<MessagingSendResult> {
  validatePrivateReply(messagingChannelOf(sessionId), text);
  return sendMessagingRequest(sessionId, "private_reply", { text });
}

/**
 * Ignore the further comments of the person whose comment started this turn
 * (Instagram only; `MSG_UNSUPPORTED_ON_CHANNEL` on any other channel). Direct
 * messages are never ignored. It sends no message and charges nothing.
 *
 * `scope` is `"post"` (default: the post of that comment) or `"account"` (every
 * post of the Instagram account). `days` is an integer from 1 to 365; absent
 * means forever. Setting a rule again never shortens it.
 *
 * Rejects with a {@link MessagingError}: `MSG_NO_COMMENT` when no comment is
 * known for `scope: "post"`. With `scope: "account"` it is also returned when
 * no comment run is found and the conversation is still keyed to a comment
 * (not yet to a person), and with either scope when the comment was erased.
 * `MSG_INVALID_MESSAGE` for a bad option.
 */
export async function ignoreComments(
  sessionId: string,
  options: IgnoreCommentsOptions = {},
): Promise<void> {
  const payload = validateIgnoreComments(
    messagingChannelOf(sessionId),
    options,
  );
  await sendMessagingRequest(sessionId, "ignore_comments", payload);
}

/** Send `text` as a voice message (the runner synthesizes it). */
export async function sendVoice(
  sessionId: string,
  text: string,
  options: { voice?: string } = {},
): Promise<MessagingSendResult> {
  const textOnly = metaTextChannelOf(sessionId);
  if (textOnly) {
    throw new MessagingError(
      "MSG_UNSUPPORTED_ON_CHANNEL",
      `voice messages are not available on ${META_TEXT_CHANNEL_LABEL[textOnly]}`,
    );
  }
  validateText(text);
  return sendMessagingRequest(sessionId, "audio", {
    text,
    ...(options.voice !== undefined ? { voice: options.voice } : {}),
  });
}

/** Send an approved template (WhatsApp only). */
export async function sendTemplate(
  sessionId: string,
  template: {
    name: string;
    language: string;
    parameters?: string[] | Record<string, string>;
  },
): Promise<MessagingSendResult> {
  validateTemplate(messagingChannelOf(sessionId), template);
  return sendMessagingRequest(sessionId, "template", {
    name: template.name,
    language: template.language,
    parameters: template.parameters ?? [],
  });
}

/** Send a message with up to 3 reply buttons. */
export async function sendButtons(
  sessionId: string,
  options: { body: string; buttons: MessagingButton[] },
): Promise<MessagingSendResult> {
  validateButtons(messagingChannelOf(sessionId), options.body, options.buttons);
  return sendMessagingRequest(sessionId, "interactive_buttons", {
    body: options.body,
    buttons: options.buttons,
  });
}

/** Send a list message. */
export async function sendList(
  sessionId: string,
  options: {
    body: string;
    buttonText: string;
    sections: MessagingListSection[];
  },
): Promise<MessagingSendResult> {
  validateList(messagingChannelOf(sessionId), options);
  return sendMessagingRequest(sessionId, "interactive_list", {
    body: options.body,
    buttonText: options.buttonText,
    sections: options.sections,
  });
}

/**
 * Send a Telegram message with a button that opens the call page.
 * Throws `MSG_UNSUPPORTED_ON_CHANNEL` on any other channel.
 */
export async function sendCallButton(
  sessionId: string,
  options: { text: string; label: string },
): Promise<MessagingSendResult> {
  validateCallButton(messagingChannelOf(sessionId), options);
  return sendMessagingRequest(sessionId, "call_button", {
    text: options.text,
    label: options.label,
  });
}

/**
 * Ask the WhatsApp user for permission to call them (WhatsApp only). The reply arrives
 * later as an interactive reply on `onMessage`.
 */
export async function requestCallPermission(
  sessionId: string,
  options: { body?: string } = {},
): Promise<MessagingSendResult> {
  validateCallPermissionRequest(messagingChannelOf(sessionId), options);
  return sendMessagingRequest(sessionId, "call_permission_request", {
    ...(options.body !== undefined ? { body: options.body } : {}),
  });
}

/** Send a media message by URL. */
export async function sendMedia(
  sessionId: string,
  options: {
    mediaType: "image" | "document";
    url: string;
    caption?: string;
    filename?: string;
  },
): Promise<MessagingSendResult> {
  const textOnly = metaTextChannelOf(sessionId);
  if (textOnly) {
    throw new MessagingError(
      "MSG_UNSUPPORTED_ON_CHANNEL",
      `media messages are not available on ${META_TEXT_CHANNEL_LABEL[textOnly]}`,
    );
  }
  validateMedia(options);
  return sendMessagingRequest(sessionId, "media", { ...options });
}

/**
 * Reply to the user. `mode: "match"` (default) answers a voice message with a
 * voice message and anything else with text.
 */
export async function reply(
  sessionId: string,
  text: string,
  options: { mode?: MessagingReplyMode } = {},
): Promise<MessagingSendResult> {
  const mode = options.mode ?? "match";
  // Instagram and Facebook have no voice messages: every reply there is text.
  const voice =
    !metaTextChannelOf(sessionId) &&
    (mode === "voice" ||
      (mode === "match" &&
        messagingLastKindBySessionId.get(sessionId) === "audio"));
  return voice ? sendVoice(sessionId, text) : sendText(sessionId, text);
}

/** The messaging runtime API as one object. */
export const messaging = {
  sendText,
  sendPrivateReply,
  ignoreComments,
  sendVoice,
  sendTemplate,
  sendButtons,
  sendList,
  sendMedia,
  sendCallButton,
  requestCallPermission,
  reply,
};

async function handleWebhookMessage(
  message: WebhookMessage,
  handlers: AgentHandlers,
): Promise<void> {
  if (!handlers.onWebhook) return;

  const body = coerceInboundBinary(message.body);
  if (!body) {
    agentLog("warn", "webhook ipc dropped: body is not binary");
    return;
  }

  const ctx: WebhookContext = {
    eventId: message.eventId,
    projectId: message.projectId,
    method: typeof message.method === "string" ? message.method : "POST",
    path: typeof message.path === "string" ? message.path : "",
    headers: normalizeWebhookHeaders(message.headers),
    body,
    contentType:
      typeof message.contentType === "string" ? message.contentType : null,
    receivedAt:
      typeof message.receivedAt === "string" ? message.receivedAt : "",
    sessionIds: Array.isArray(message.sessionIds)
      ? message.sessionIds.filter(
          (id): id is string => typeof id === "string" && id.length > 0,
        )
      : [],
  };

  try {
    const started = Date.now();
    await handlers.onWebhook(ctx);
    sendParentMessage({
      type: "webhook_handled",
      projectId: message.projectId,
      eventId: message.eventId,
      durationMs: Date.now() - started,
    });
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    await runErrorHook(handlers, {
      sessionId: "",
      projectId: message.projectId,
      env: process.env as Record<string, string>,
      error: err,
    });
    sendParentMessage({
      type: "agent_error",
      sessionId: "",
      message: err.message,
      stack: err.stack,
    });
  }
}

/** `{ languageId }` for a session context, or nothing when language ID is not available. */
function languageIdOf(sessionId: string): { languageId?: LanguageIdInfo } {
  const info = languageIdBySessionId.get(sessionId);
  return info?.available ? { languageId: info } : {};
}

/** `{ speakerGate }` for a session context, or nothing when the gate is not available. */
function speakerGateOf(sessionId: string): { speakerGate?: SpeakerGateInfo } {
  const gate = speakerGateBySessionId.get(sessionId);
  return gate?.available ? { speakerGate: gate } : {};
}

const SPEAKER_VERDICTS: readonly string[] = ["caller", "other", "unknown"];

/** Speaker gate fields of a `user_speech_final`; only well-typed values are copied. */
function speakerFieldsOf(
  event: SpeechEvent,
): Pick<
  SpeechContext,
  | "speaker"
  | "speakerUnknownReason"
  | "speakerCheckWindows"
  | "speakerRechecked"
  | "reason"
> {
  const e = event as unknown as Record<string, unknown>;
  return {
    ...(typeof e.speaker === "string" && SPEAKER_VERDICTS.includes(e.speaker)
      ? { speaker: e.speaker as SpeakerVerdict }
      : {}),
    ...(typeof e.speakerUnknownReason === "string"
      ? { speakerUnknownReason: e.speakerUnknownReason }
      : {}),
    ...(typeof e.speakerCheckWindows === "number"
      ? { speakerCheckWindows: e.speakerCheckWindows }
      : {}),
    ...(typeof e.speakerRechecked === "boolean"
      ? { speakerRechecked: e.speakerRechecked }
      : {}),
    ...(e.reason === "speaker_split" ||
    e.reason === "speaker_split_redecode_timeout"
      ? { reason: e.reason }
      : {}),
  };
}

function resolveUserLanguageCode(event: SpeechEvent): string | undefined {
  const withLanguage = event as SpeechEvent & { language?: unknown };
  const candidates = [withLanguage.language, event.text];
  for (const value of candidates) {
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return undefined;
}

function logEarlySessionUpdate(sessionId: string): void {
  agentLog("debug", "dropped session_update before session_start", {
    sessionId,
  });
}

async function handleParentMessage(
  message: SessionScopedParentMessage,
  handlers: AgentHandlers,
): Promise<void> {
  switch (message.type) {
    case "session_start":
      endedSessionIds.delete(message.sessionId);
      // Messaging is detected on `channel` only; the transport never makes a
      // session a messaging one.
      if (isMessagingSessionChannel(message.channel)) {
        messagingChannelBySessionId.set(message.sessionId, message.channel);
        // Before any start handler: the ack below comes only after they returned.
        sendParentMessage({
          type: "messaging_channels",
          sessionId: message.sessionId,
          messagingChannels: SERVED_MESSAGING_CHANNELS,
        });
      }
      peerEnvBySessionId.set(message.sessionId, message.env);
      recordingAvailableBySessionId.set(
        message.sessionId,
        message.recordingAvailable ?? false,
      );
      conversationHistoryAvailableBySessionId.set(
        message.sessionId,
        message.conversationHistoryAvailable ?? false,
      );
      const startUser =
        parseEndUserInfo(message.endUser) ??
        parseEndUserEnv(message.env?.AGENT_END_USER);
      if (startUser) endUserBySessionId.set(message.sessionId, startUser);
      else endUserBySessionId.delete(message.sessionId);
      const startContact = narrowContact(
        parseContactInfo(message.contact),
        declaredContactAccess,
      );
      if (startContact) contactBySessionId.set(message.sessionId, startContact);
      else contactBySessionId.delete(message.sessionId);
      // `transport` first, then legacy 0.50.0 `channel: "sip"`, else webrtc.
      channelBySessionId.set(
        message.sessionId,
        isMessagingSessionChannel(message.channel)
          ? message.channel
          : message.transport === "sip" || message.channel === "sip"
            ? "sip"
            : "webrtc",
      );
      if (message.call) callBySessionId.set(message.sessionId, message.call);
      else callBySessionId.delete(message.sessionId);
      if (message.client) {
        clientBySessionId.set(message.sessionId, message.client);
        let known = clientsBySessionId.get(message.sessionId);
        if (!known) {
          known = new Map();
          clientsBySessionId.set(message.sessionId, known);
        }
        known.set(message.client.clientId, message.client);
        noteClientJoinVoice(message.sessionId, message.client);
      } else {
        clientBySessionId.delete(message.sessionId);
      }
      telephonyAvailableBySessionId.set(
        message.sessionId,
        message.telephonyAvailable ?? false,
      );
      mixAvailableBySessionId.set(
        message.sessionId,
        message.mixAvailable ?? false,
      );
      voiceLanguageSwitchAvailableBySessionId.set(
        message.sessionId,
        message.voiceLanguageSwitchAvailable ?? false,
      );
      clientVoiceAvailableBySessionId.set(
        message.sessionId,
        message.clientVoiceAvailable === true,
      );
      ttsPoseAvailableBySessionId.set(
        message.sessionId,
        message.ttsPoseAvailable ?? false,
      );
      speakControlAvailableBySessionId.set(
        message.sessionId,
        message.speakControlAvailable ?? false,
      );
      chatReplyRecordAvailableBySessionId.set(
        message.sessionId,
        message.chatReplyRecordAvailable ?? false,
      );
      sessionTimeLimitAvailableBySessionId.set(
        message.sessionId,
        message.sessionTimeLimitAvailable ?? false,
      );
      if (message.voiceLanguageSwitch) {
        voiceLanguageSwitchSettingsBySessionId.set(
          message.sessionId,
          message.voiceLanguageSwitch,
        );
      } else {
        voiceLanguageSwitchSettingsBySessionId.delete(message.sessionId);
      }
      const sessionStartInitDelayMs = resolveSessionStartInitDelayMs();
      if (sessionStartInitDelayMs > 0) {
        await new Promise((resolve) =>
          setTimeout(resolve, sessionStartInitDelayMs),
        );
      }
      await (handlers.onClientJoin ?? handlers.onSessionStart)?.({
        sessionId: message.sessionId,
        env: message.env,
        ...(message.via !== undefined ? { via: message.via } : {}),
        ...(startUser ? { user: startUser } : {}),
        ...(startContact ? { contact: startContact } : {}),
        channel: channelBySessionId.get(message.sessionId) ?? "webrtc",
        ...(message.call ? { call: message.call } : {}),
        ...(whatsappCallOf(message.whatsappCall)
          ? { whatsappCall: whatsappCallOf(message.whatsappCall)! }
          : {}),
        ...(message.client ? { client: message.client } : {}),
        recordingAvailable: message.recordingAvailable ?? false,
        conversationHistoryAvailable:
          message.conversationHistoryAvailable ?? false,
        mixAvailable: message.mixAvailable ?? false,
        voiceLanguageSwitchAvailable:
          message.voiceLanguageSwitchAvailable ?? false,
        ...speakerGateOf(message.sessionId),
        ...languageIdOf(message.sessionId),
        ttsPoseAvailable: message.ttsPoseAvailable ?? false,
        speakControlAvailable: message.speakControlAvailable ?? false,
        sessionTimeLimitAvailable: message.sessionTimeLimitAvailable ?? false,
      });
      if (handlers.realtime) {
        const user = getSessionUser(message.sessionId);
        const config = handlers.realtime({
          sessionId: message.sessionId,
          ...(user ? { user } : {}),
        });
        sendParentMessage({
          type: "realtime_session_config",
          sessionId: message.sessionId,
          instructions: config.instructions,
          tools: config.tools,
        });
      }
      sendParentMessage({
        type: "session_start_ack",
        sessionId: message.sessionId,
        ...(handlers.flow ? { flow: true as const } : {}),
        ...(declaredContactAccess
          ? { contactAccess: declaredContactAccess }
          : {}),
        sessionUpdate: true,
        messagingChannels: SERVED_MESSAGING_CHANNELS,
      });
      break;
    case "user_identified": {
      if (endedSessionIds.has(message.sessionId)) break;
      const user = parseEndUserInfo(message.endUser);
      if (!user) break;
      endUserBySessionId.set(message.sessionId, user);
      if (message.contact === null) {
        contactBySessionId.delete(message.sessionId);
      } else if (message.contact !== undefined) {
        const identified = narrowContact(
          parseContactInfo(message.contact),
          declaredContactAccess,
        );
        if (identified) contactBySessionId.set(message.sessionId, identified);
      }
      await handlers.onUserIdentified?.({
        sessionId: message.sessionId,
        env: peerEnvBySessionId.get(message.sessionId) ?? {},
        channel: channelBySessionId.get(message.sessionId) ?? "webrtc",
        ...(callBySessionId.has(message.sessionId)
          ? { call: callBySessionId.get(message.sessionId)! }
          : {}),
        ...(clientBySessionId.has(message.sessionId)
          ? { client: clientBySessionId.get(message.sessionId)! }
          : {}),
        recordingAvailable:
          recordingAvailableBySessionId.get(message.sessionId) ?? false,
        conversationHistoryAvailable:
          conversationHistoryAvailableBySessionId.get(message.sessionId) ??
          false,
        mixAvailable: mixAvailableBySessionId.get(message.sessionId) ?? false,
        voiceLanguageSwitchAvailable:
          voiceLanguageSwitchAvailableBySessionId.get(message.sessionId) ??
          false,
        ...speakerGateOf(message.sessionId),
        ...languageIdOf(message.sessionId),
        ttsPoseAvailable:
          ttsPoseAvailableBySessionId.get(message.sessionId) ?? false,
        speakControlAvailable:
          speakControlAvailableBySessionId.get(message.sessionId) ?? false,
        sessionTimeLimitAvailable:
          sessionTimeLimitAvailableBySessionId.get(message.sessionId) ?? false,
        user,
        ...(contactBySessionId.has(message.sessionId)
          ? { contact: contactBySessionId.get(message.sessionId)! }
          : {}),
      });
      break;
    }
    case "session_update": {
      const { sessionId, customerContext } = message;
      if (endedSessionIds.has(sessionId)) break;
      const env = peerEnvBySessionId.get(sessionId);
      if (!env) {
        logEarlySessionUpdate(sessionId);
        break;
      }
      let userAccepted = true;
      if (message.endUser !== undefined) {
        const user = parseEndUserInfo(message.endUser);
        userAccepted =
          user !== undefined &&
          (user.verified || !endUserBySessionId.get(sessionId)?.verified);
        if (user && userAccepted) endUserBySessionId.set(sessionId, user);
      }
      // The contact of a refused user belongs to that user, not to the session's.
      if (userAccepted) {
        if (message.contact === null) {
          contactBySessionId.delete(sessionId);
        } else if (message.contact !== undefined) {
          const contact = narrowContact(
            parseContactInfo(message.contact),
            declaredContactAccess,
          );
          if (contact) contactBySessionId.set(sessionId, contact);
        }
      }
      if (!isPlainObject(customerContext)) break;
      // A new object: handlers that already hold the old env keep it unchanged.
      const nextEnv = {
        ...env,
        AGENT_CUSTOMER_CONTEXT: JSON.stringify(customerContext),
      };
      peerEnvBySessionId.set(sessionId, nextEnv);
      await handlers.onCustomerContextChange?.({
        sessionId,
        env: nextEnv,
        customerContext,
      });
      break;
    }
    case "speech_event": {
      const speechClientId =
        typeof message.clientId === "string" && message.clientId
          ? { clientId: message.clientId }
          : {};
      await handlers.onSpeechEvent?.(
        { sessionId: message.sessionId, ...speechClientId },
        message.event,
      );
      if (
        message.event.type === "user_speech_final" &&
        typeof message.event.text === "string" &&
        message.event.text.trim()
      ) {
        const rawUtteranceId = (message.event as { utteranceId?: unknown })
          .utteranceId;
        const utteranceId =
          typeof rawUtteranceId === "string" ? rawUtteranceId.trim() : "";
        await handlers.onUserSpeechFinal?.({
          sessionId: message.sessionId,
          ...speechClientId,
          text: message.event.text.trim(),
          ...((message.event as { replay?: unknown }).replay === true
            ? { replay: true }
            : {}),
          ...(utteranceId ? { utteranceId } : {}),
          ...speakerFieldsOf(message.event),
        });
      }
      if ((message.event.type as string) === "user_speech_ignored") {
        const ignored =
          message.event as unknown as Partial<UserSpeechIgnoredEvent>;
        if (
          typeof ignored.utteranceId === "string" &&
          ignored.reason === "speaker_mismatch"
        ) {
          await handlers.onUserSpeechIgnored?.({
            sessionId: message.sessionId,
            utteranceId: ignored.utteranceId,
            reason: ignored.reason,
          });
        }
      }
      if ((message.event.type as string) === "user_utterance_split") {
        const split =
          message.event as unknown as Partial<UserUtteranceSplitEvent>;
        if (
          typeof split.fromUtteranceId === "string" &&
          split.fromUtteranceId &&
          typeof split.toUtteranceId === "string" &&
          split.toUtteranceId
        ) {
          await handlers.onUserUtteranceSplit?.({
            sessionId: message.sessionId,
            fromUtteranceId: split.fromUtteranceId,
            toUtteranceId: split.toUtteranceId,
            ...(typeof split.splitAtMs === "number"
              ? { splitAtMs: split.splitAtMs }
              : {}),
            ...(typeof split.from === "string" &&
            SPEAKER_VERDICTS.includes(split.from)
              ? { from: split.from }
              : {}),
            ...(typeof split.to === "string" &&
            SPEAKER_VERDICTS.includes(split.to)
              ? { to: split.to }
              : {}),
          });
        }
      }
      if ((message.event.type as string) === "user_language") {
        const language = resolveUserLanguageCode(message.event);
        if (language) {
          if (message.clientId)
            setClientLanguage(message.sessionId, message.clientId, language);
          updateSessionLanguage(
            message.sessionId,
            message.clientId || undefined,
            language,
          );
          await handlers.onUserLanguage?.({
            sessionId: message.sessionId,
            ...speechClientId,
            language,
          });
        }
      }
      if ((message.event.type as string) === "voice_language_changed") {
        const language = resolveUserLanguageCode(message.event);
        if (language) {
          const changedClientId =
            typeof message.clientId === "string" && message.clientId
              ? message.clientId
              : undefined;
          const rawEvent = message.event as {
            from?: unknown;
            stt?: unknown;
            tts?: unknown;
            scope?: unknown;
          };
          // Only a finished auto-switch names the language it came from.
          const isSwitch = typeof rawEvent.from === "string";
          // A runner that sends `scope` names the sides it switched; an older
          // runner and a speaker handover report do not.
          const scope =
            rawEvent.scope === "stt" ||
            rawEvent.scope === "tts" ||
            rawEvent.scope === "both"
              ? rawEvent.scope
              : undefined;
          const arrivedAckCount = voiceEventAckCount.get(message);
          const supersededByAck =
            arrivedAckCount !== undefined &&
            (voiceAckCountBySessionId.get(message.sessionId) ?? 0) >
              arrivedAckCount;
          const stt = isVoiceSide(rawEvent.stt) ? rawEvent.stt : undefined;
          const tts = isVoiceSide(rawEvent.tts) ? rawEvent.tts : undefined;
          // Recognition-only auto-switch: the event names the new language on
          // both sides, but the TTS voice stays.
          const recordTts = (
            changedClientId
              ? clientsBySessionId.get(message.sessionId)?.get(changedClientId)
              : clientBySessionId.get(message.sessionId)
          )?.voice?.tts;
          const sameVoiceNewLanguage =
            tts !== undefined &&
            recordTts !== undefined &&
            tts.provider === recordTts.provider &&
            tts.model === recordTts.model &&
            tts.voice === recordTts.voice &&
            recordTts.language !== undefined &&
            recordTts.language !== language;
          if (changedClientId) {
            setClientLanguage(message.sessionId, changedClientId, language);
            const record = clientsBySessionId
              .get(message.sessionId)
              ?.get(changedClientId);
            if (record && (stt || tts)) {
              const next: ClientInfo = {
                ...record,
                voice: {
                  stt: stt ?? record.voice?.stt ?? { provider: "voicethere" },
                  tts: tts ?? record.voice?.tts ?? { provider: "voicethere" },
                },
              };
              clientsBySessionId
                .get(message.sessionId)
                ?.set(changedClientId, next);
              if (
                clientBySessionId.get(message.sessionId)?.clientId ===
                changedClientId
              ) {
                clientBySessionId.set(message.sessionId, next);
              }
            }
          }
          updateSessionLanguage(message.sessionId, changedClientId, language);
          if (isSwitch) noteAutoSwitchInFlight(message.sessionId, language);
          const partial =
            scope !== undefined
              ? scope !== "both"
              : sameVoiceNewLanguage ||
                (!isSwitch &&
                  isPartialVoiceChange(message.sessionId, changedClientId));
          if (!supersededByAck) {
            updateAppliedVoiceLanguage(
              message.sessionId,
              changedClientId,
              language,
              partial,
            );
          } else if (
            partial ||
            language !== appliedVoiceLanguageBySessionId.get(message.sessionId)
          ) {
            // An ack that arrived after this event wrote a newer state. An
            // event that agrees with it adds nothing; one that does not (a
            // client switched again before a session-wide ack) leaves the
            // applied state unknown.
            updateAppliedVoiceLanguage(
              message.sessionId,
              changedClientId,
              language,
              true,
            );
          }
          await handlers.onVoiceLanguageChanged?.({
            sessionId: message.sessionId,
            ...(changedClientId ? { clientId: changedClientId } : {}),
            language,
            ...(stt ? { stt } : {}),
            ...(tts ? { tts } : {}),
          });
        }
      }
      break;
    }
    case "realtime_tool_call": {
      // Not awaited: a slow tool must not hold back the events queued behind it.
      const { type: _type, ...call } = message;
      void (async () => {
        let result: RealtimeToolResult;
        try {
          result = handlers.onRealtimeToolCall
            ? await handlers.onRealtimeToolCall(call)
            : { output: "tools are not available", isError: true };
        } catch (err) {
          result = {
            output: err instanceof Error ? err.message : "tool failed",
            isError: true,
          };
        }
        sendParentMessage({
          type: "realtime_tool_result",
          sessionId: call.sessionId,
          callId: call.callId,
          output: result.output,
          isError: result.isError,
        });
      })();
      break;
    }
    case "realtime_event": {
      const { type: _type, ...event } = message;
      await handlers.onRealtimeEvent?.(event);
      break;
    }
    case "agent_interrupted": {
      const { type: _type, ...interrupted } = message;
      await handlers.onAgentInterrupted?.(interrupted);
      break;
    }
    case "data_channel_message":
      await handlers.onDataChannelMessage?.({
        sessionId: message.sessionId,
        message: parseDataChannelPayload(message.payload),
        raw: message.payload,
        rawBinary: null,
        channel: "control",
      });
      break;
    case "messaging_message":
      await handleMessagingMessage(message, handlers);
      break;
    case "data_channel_binary":
      await handlers.onDataChannelBinary?.({
        sessionId: message.sessionId,
        message: null,
        raw: null,
        rawBinary: message.data,
        channel: message.channel ?? "sync",
      });
      break;
    case "session_end":
      clearPendingRecordingAcksForSession(message.sessionId, "session_ended");
      clearPendingTelephonyAcksForSession(message.sessionId, "session_ended");
      telephonyAvailableBySessionId.delete(message.sessionId);
      clientsBySessionId.delete(message.sessionId);
      clearPendingConversationHistoryAcksForSession(
        message.sessionId,
        "session_ended",
      );
      peerEnvBySessionId.delete(message.sessionId);
      recordingAvailableBySessionId.delete(message.sessionId);
      conversationHistoryAvailableBySessionId.delete(message.sessionId);
      endUserBySessionId.delete(message.sessionId);
      contactBySessionId.delete(message.sessionId);
      mixAvailableBySessionId.delete(message.sessionId);
      voiceLanguageSwitchAvailableBySessionId.delete(message.sessionId);
      clientVoiceAvailableBySessionId.delete(message.sessionId);
      clientVoiceWarnedSessionIds.delete(message.sessionId);
      lastVoiceLanguageByClient.delete(message.sessionId);
      pendingSpeakerGateStateBySessionId.delete(message.sessionId);
      clearPendingSpeakerRequestsForSession(message.sessionId, "session_ended");
      voiceLanguageSwitchSettingsBySessionId.delete(message.sessionId);
      lastVoiceLanguageBySessionId.delete(message.sessionId);
      appliedVoiceLanguageBySessionId.delete(message.sessionId);
      partialVoiceChangeBySessionId.delete(message.sessionId);
      voiceAckCountBySessionId.delete(message.sessionId);
      ttsPoseAvailableBySessionId.delete(message.sessionId);
      speakControlAvailableBySessionId.delete(message.sessionId);
      chatReplyRecordAvailableBySessionId.delete(message.sessionId);
      sessionTimeLimitAvailableBySessionId.delete(message.sessionId);
      clearPendingSpeakForSession(message.sessionId, "session_ended");
      const leftClient =
        message.client ?? clientBySessionId.get(message.sessionId);
      channelBySessionId.delete(message.sessionId);
      callBySessionId.delete(message.sessionId);
      clientBySessionId.delete(message.sessionId);
      await (handlers.onClientLeave ?? handlers.onSessionEnd)?.({
        sessionId: message.sessionId,
        ...(leftClient ? { client: leftClient } : {}),
      });
      // Opt-in by the local MCP host, which runs one session per child. A cloud
      // runner reuses the child across sessions, so it never sets this.
      if (
        process.env[EXIT_AFTER_SESSION_END_ENV] === "1" &&
        process.connected
      ) {
        process.disconnect();
      }
      break;
    case "client_join": {
      if (endedSessionIds.has(message.sessionId)) break;
      const joined = message.client;
      if (!joined || typeof joined.clientId !== "string") break;
      if (!peerEnvBySessionId.has(message.sessionId)) {
        agentLog("debug", "dropped client_join before session_start", {
          sessionId: message.sessionId,
        });
        break;
      }
      let known = clientsBySessionId.get(message.sessionId);
      if (!known) {
        known = new Map();
        clientsBySessionId.set(message.sessionId, known);
      }
      const alreadyKnown = known.has(joined.clientId);
      known.set(joined.clientId, joined);
      if (
        clientBySessionId.get(message.sessionId)?.clientId === joined.clientId
      ) {
        clientBySessionId.set(message.sessionId, joined);
      }
      noteClientJoinVoice(message.sessionId, joined);
      // A repeated join of a known client refreshes the registry only.
      if (alreadyKnown) break;
      // Session-level call context and the first client stay as session_start set them.
      // Only onClientJoin fires: an agent with only onSessionStart is not told of extra clients.
      await handlers.onClientJoin?.({
        sessionId: message.sessionId,
        env: peerEnvBySessionId.get(message.sessionId) ?? {},
        channel: channelBySessionId.get(message.sessionId) ?? "webrtc",
        ...(callBySessionId.has(message.sessionId)
          ? { call: callBySessionId.get(message.sessionId)! }
          : {}),
        client: joined,
        recordingAvailable:
          recordingAvailableBySessionId.get(message.sessionId) ?? false,
        conversationHistoryAvailable:
          conversationHistoryAvailableBySessionId.get(message.sessionId) ??
          false,
        mixAvailable: mixAvailableBySessionId.get(message.sessionId) ?? false,
        voiceLanguageSwitchAvailable:
          voiceLanguageSwitchAvailableBySessionId.get(message.sessionId) ??
          false,
        ...speakerGateOf(message.sessionId),
        ...languageIdOf(message.sessionId),
        ttsPoseAvailable:
          ttsPoseAvailableBySessionId.get(message.sessionId) ?? false,
        speakControlAvailable:
          speakControlAvailableBySessionId.get(message.sessionId) ?? false,
        sessionTimeLimitAvailable:
          sessionTimeLimitAvailableBySessionId.get(message.sessionId) ?? false,
        ...(endUserBySessionId.has(message.sessionId)
          ? { user: endUserBySessionId.get(message.sessionId)! }
          : {}),
        ...(contactBySessionId.has(message.sessionId)
          ? { contact: contactBySessionId.get(message.sessionId)! }
          : {}),
      });
      break;
    }
    case "client_leave": {
      if (endedSessionIds.has(message.sessionId)) break;
      const known = clientsBySessionId.get(message.sessionId);
      const left = known?.get(message.clientId);
      // Pending acks of this client were resolved on arrival (see defineAgent).
      if (!left) break;
      known?.delete(message.clientId);
      lastVoiceLanguageByClient
        .get(message.sessionId)
        ?.delete(message.clientId);
      partialVoiceChangeBySessionId
        .get(message.sessionId)
        ?.delete(message.clientId);
      if (
        clientBySessionId.get(message.sessionId)?.clientId === message.clientId
      ) {
        const remaining = known?.values().next().value;
        if (remaining) clientBySessionId.set(message.sessionId, remaining);
        else clientBySessionId.delete(message.sessionId);
      }
      await handlers.onClientLeave?.({
        sessionId: message.sessionId,
        ...(left ? { client: left } : {}),
      });
      break;
    }
    case "dtmf":
      if (endedSessionIds.has(message.sessionId)) break;
      if (
        typeof message.digit !== "string" ||
        !DTMF_DIGIT_RE.test(message.digit)
      ) {
        agentLog("debug", "dropped dtmf event with an invalid digit", {
          sessionId: message.sessionId,
        });
        break;
      }
      await handlers.onDtmf?.({
        sessionId: message.sessionId,
        clientId: message.clientId,
        digit: message.digit,
      });
      break;
    case "client_state_change":
      if (endedSessionIds.has(message.sessionId)) break;
      if (!CLIENT_CALL_STATES.has(message.state)) {
        agentLog("debug", "dropped client_state_change with an invalid state", {
          sessionId: message.sessionId,
        });
        break;
      }
      await handlers.onClientStateChange?.({
        sessionId: message.sessionId,
        clientId: message.clientId,
        state: message.state,
      });
      break;
    case "idle_timeout":
      await runIdleTimeoutHook(handlers, message);
      break;
    case "session_time_limit":
      await runSessionTimeLimitHook(handlers, message);
      break;
  }
}

/**
 * Set to "1" in the child's env (by the local MCP host) to close the IPC channel once
 * `session_end` has been handled, so the process exits on its own when nothing else
 * keeps it alive. Unset in the cloud runner, whose child serves several sessions.
 */
export const EXIT_AFTER_SESSION_END_ENV = "VOICETHERE_EXIT_AFTER_SESSION_END";

/**
 * Register IPC handlers for a customer agent child process.
 * Call once at bundle entry; runner parent sends {@link ParentToChildMessage} events.
 *
 * Parent messages for the same `sessionId` are handled strictly in arrival order;
 * different sessions run independently (shared-child / load-safe).
 *
 * Optional {@link AgentHandlers.onAgentStart} runs once before any session message
 * is processed (session IPC waits on that gate).
 */
export function defineAgent(handlers: AgentHandlers): void {
  declaredContactAccess =
    handlers.contact === undefined
      ? undefined
      : validateContactAccess(handlers.contact);
  installChildUnhandledRejectionGuard();
  const inboundBySession = new SessionSerialQueue();
  inboundQueueAuthority = inboundBySession;
  const agentStartReady = runAgentStartHook(handlers);

  process.on("message", (message: unknown) => {
    if (isRecordingControlAckMessage(message)) {
      handleRecordingControlAck(message);
      return;
    }
    if (isTelephonyControlAckMessage(message)) {
      handleTelephonyControlAck(message);
      return;
    }
    if (isConversationHistoryControlAckMessage(message)) {
      handleConversationHistoryControlAck(message);
      return;
    }
    if (isUserHistoryResponseMessage(message)) {
      handleUserHistoryResponse(message);
      return;
    }
    if (isContactLinkProposalAckMessage(message)) {
      handleContactLinkProposalAck(message);
      return;
    }
    if (isContactHistoryResponseMessage(message)) {
      handleContactHistoryResponse(message);
      return;
    }
    if (isSpeakResultMessage(message)) {
      handleSpeakResult(message);
      return;
    }
    if (isBargeInControlAckMessage(message)) {
      handleBargeInControlAck(message);
      return;
    }
    if (isSessionTimeLimitControlAckMessage(message)) {
      handleSessionTimeLimitControlAck(message);
      return;
    }
    if (isPlayAckMessage(message)) {
      handlePlayAck(message);
      return;
    }
    if (isPlayStatusAckMessage(message)) {
      handlePlayStatusAck(message);
      return;
    }
    if (isPlayStopAckMessage(message)) {
      handlePlayStopAck(message);
      return;
    }
    if (isPlayPoseAckMessage(message)) {
      handlePlayPoseAck(message);
      return;
    }
    if (isMixControlAckMessage(message)) {
      handleMixControlAck(message);
      return;
    }
    if (isSttControlAckMessage(message)) {
      handleSttControlAck(message);
      return;
    }
    if (isVoiceLanguageControlAckMessage(message)) {
      handleVoiceLanguageControlAck(message);
      return;
    }
    if (isVoiceLanguagePrepareResultMessage(message)) {
      handleVoiceLanguagePrepareResult(message);
      return;
    }
    if (isVoiceReplayLastResultMessage(message)) {
      handleVoiceReplayLastResult(message);
      return;
    }
    if (isSetSpeakerGateResultMessage(message)) {
      handleSetSpeakerGateResult(message);
      return;
    }
    if (isSetLanguageIdResultMessage(message)) {
      handleSetLanguageIdResult(message);
      return;
    }
    if (isLanguageIdStateMessage(message)) {
      handleLanguageIdState(message);
      return;
    }
    if (isResetSpeakerEnrollmentResultMessage(message)) {
      handleResetSpeakerEnrollmentResult(message);
      return;
    }
    if (isSpeakerGateStateMessage(message)) {
      handleSpeakerGateState(message);
      return;
    }
    if (isMessagingSendResultMessage(message)) {
      handleMessagingSendResult(message);
      return;
    }
    if (isWebhookMessage(message)) {
      void agentStartReady.then(() => handleWebhookMessage(message, handlers));
      return;
    }
    if (!isSessionScopedParentMessage(message)) return;
    // Enqueueing would register a session that never started or has ended.
    if (message.type === "session_update") {
      if (endedSessionIds.has(message.sessionId)) return;
      if (!inboundBySession.isLive(message.sessionId)) {
        logEarlySessionUpdate(message.sessionId);
        return;
      }
    }

    // Invalidate immediately on arrival — do not wait behind queued work that
    // must be cancelled. session_end then enqueues on a fresh generation for
    // the leave hook only.
    if (message.type === "session_end") {
      endedSessionIds.add(message.sessionId);
      speakerGateBySessionId.delete(message.sessionId);
      pendingSpeakerGateStateBySessionId.delete(message.sessionId);
      clearPendingSpeakerRequestsForSession(message.sessionId, "session_ended");
      languageIdBySessionId.delete(message.sessionId);
      pendingLanguageIdStateBySessionId.delete(message.sessionId);
      languageIdAppliedSeqBySessionId.delete(message.sessionId);
      clearPendingLanguageIdAcks("session_ended", message.sessionId);
      clearPendingSpeakForSession(message.sessionId, "session_ended");
      clearPendingRecordingAcksForSession(message.sessionId, "session_ended");
      clearPendingTelephonyAcksForSession(message.sessionId, "session_ended");
      clearPendingConversationHistoryAcksForSession(
        message.sessionId,
        "session_ended",
      );
      clearPendingUserHistoryForSession(message.sessionId, "session_ended");
      clearPendingContactHistoryForSession(message.sessionId, "session_ended");
      clearPendingContactLinkProposalsForSession(
        message.sessionId,
        "session_ended",
      );
      clearMessagingForSession(message.sessionId);
      staleOutputWarnedBySessionId.delete(message.sessionId);
      inboundBySession.clear(message.sessionId);
    }
    // A leaving client's pending telephony acks resolve on arrival, not behind queued work.
    if (
      message.type === "client_leave" &&
      !endedSessionIds.has(message.sessionId)
    ) {
      clearPendingTelephonyAcksForClient(
        message.sessionId,
        message.clientId,
        "client_left",
      );
    }
    // session_start must not chain onto a dying session_end generation — clear
    // first so enqueue always gets a new live row for the new connection.
    if (message.type === "session_start") {
      endedSessionIds.delete(message.sessionId);
      inboundBySession.clear(message.sessionId);
      {
        const earlyLanguageId = pendingLanguageIdStateBySessionId.get(
          message.sessionId,
        );
        pendingLanguageIdStateBySessionId.delete(message.sessionId);
        languageIdBySessionId.set(
          message.sessionId,
          message.languageId?.available === true
            ? earlyLanguageId
              ? { available: true, enabled: earlyLanguageId.enabled }
              : message.languageId
            : { available: false },
        );
      }
      {
        const initial: SpeakerGateInfo =
          message.speakerGate?.available === true
            ? message.speakerGate
            : { available: false };
        const early = pendingSpeakerGateStateBySessionId.get(message.sessionId);
        pendingSpeakerGateStateBySessionId.delete(message.sessionId);
        speakerGateBySessionId.set(
          message.sessionId,
          early && initial.available
            ? applySpeakerGateState(initial, early)
            : initial,
        );
      }
    }

    if (
      message.type === "speech_event" &&
      (message.event.type as string) === "voice_language_changed"
    ) {
      voiceEventAckCount.set(
        message,
        voiceAckCountBySessionId.get(message.sessionId) ?? 0,
      );
    }
    inboundBySession.enqueue(message.sessionId, async (_signal, context) => {
      await agentStartReady;
      try {
        await sessionExecutionContext.run(
          {
            sessionId: message.sessionId,
            generation: context.generation,
          },
          async () =>
            agentLogSessionContext.run(message.sessionId, async () => {
              try {
                await handleParentMessage(message, handlers);
              } catch (error) {
                const err =
                  error instanceof Error ? error : new Error(String(error));
                const env =
                  peerEnvBySessionId.get(message.sessionId) ??
                  buildIdleEnv(message.sessionId);
                await runErrorHook(handlers, {
                  sessionId: message.sessionId,
                  projectId: env.PROJECT_ID,
                  buildId: env.BUILD_ID,
                  env,
                  error: err,
                  customerContext: parseCustomerContext(
                    env.AGENT_CUSTOMER_CONTEXT,
                  ),
                });
                sendParentMessage({
                  type: "agent_error",
                  sessionId: message.sessionId,
                  message: err.message,
                  stack: err.stack,
                });
              }
            }),
        );
      } finally {
        // Leave-hook row is temporary. Drop it only if this generation is
        // still current (a racing session_start already cleared + replaced).
        if (
          message.type === "session_end" &&
          inboundBySession.isCurrentGeneration(
            message.sessionId,
            context.generation,
          )
        ) {
          inboundBySession.clear(message.sessionId);
        }
      }
    });
  });
}

async function runAgentStartHook(handlers: AgentHandlers): Promise<void> {
  if (!handlers.onAgentStart) return;
  try {
    await handlers.onAgentStart({
      env: process.env as Record<string, string>,
    });
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    agentLog("error", `onAgentStart failed: ${err.message}`);
    sendParentMessage({
      type: "agent_error",
      sessionId: "",
      message: err.message,
      stack: err.stack,
    });
  }
}

function parseCustomerContext(
  raw: string | undefined,
): Record<string, unknown> | undefined {
  if (!raw?.trim()) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // ignore malformed context
  }
  return undefined;
}

function parseEndUserInfo(value: unknown): EndUserInfo | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const v = value as Record<string, unknown>;
  if (typeof v.id !== "string" || v.id.length === 0) return undefined;
  const isObj = (x: unknown): x is Record<string, unknown> =>
    !!x && typeof x === "object" && !Array.isArray(x);
  return {
    id: v.id,
    verified: v.verified === true,
    ...(isObj(v.attributes) ? { attributes: v.attributes } : {}),
    ...(isObj(v.sessionContext) ? { sessionContext: v.sessionContext } : {}),
  };
}

/**
 * Validate the `contact` access config of {@link defineAgent}: an object with optional
 * boolean `profile` / `history` and an optional string array `attributes`. Throws a
 * `TypeError` for anything else; unknown keys are rejected too.
 */
export function validateContactAccess(value: unknown): ContactAccess {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("contact must be an object");
  }
  const v = value as Record<string, unknown>;
  for (const key of Object.keys(v)) {
    if (key !== "profile" && key !== "history" && key !== "attributes") {
      throw new TypeError(`contact.${key} is not a known option`);
    }
  }
  const out: ContactAccess = {};
  for (const key of ["profile", "history"] as const) {
    if (v[key] === undefined) continue;
    if (typeof v[key] !== "boolean") {
      throw new TypeError(`contact.${key} must be a boolean`);
    }
    out[key] = v[key] as boolean;
  }
  if (v.attributes !== undefined) {
    if (
      !Array.isArray(v.attributes) ||
      !v.attributes.every((a) => typeof a === "string")
    ) {
      throw new TypeError("contact.attributes must be an array of strings");
    }
    out.attributes = [...(v.attributes as string[])];
  }
  return out;
}

const MESSAGE_TRIGGER_MAX = {
  entry: 64,
  type: 128,
  provider: 128,
  automationId: 128,
  text: 4096,
} as const;

/** Optional trigger ids and their longest length. */
const MESSAGE_TRIGGER_OPTIONAL_MAX = {
  activityId: 128,
  objectId: 128,
} as const;

/**
 * Reads the trigger of an inbound message. Anything but an object with the
 * five string fields within their lengths, the optional ids (when present) as
 * strings within theirs, and a `payload` (when present) that is a plain JSON
 * object up to 16 KiB, drops the trigger (the turn is then a plain message);
 * the warning names the reason, never the content.
 */
function parseMessageTrigger(
  value: unknown,
  sessionId: string,
): MessageTrigger | undefined {
  if (value === undefined || value === null) return undefined;
  const drop = (reason: string): undefined => {
    agentLog("warn", `messaging trigger dropped: ${reason}`, sessionId);
    return undefined;
  };
  if (typeof value !== "object" || Array.isArray(value))
    return drop("not an object");
  const v = value as Record<string, unknown>;
  const out = {} as Record<string, string>;
  for (const [k, max] of Object.entries(MESSAGE_TRIGGER_MAX)) {
    const f = v[k];
    if (typeof f !== "string") return drop(`${k} is not a string`);
    if (f.length > max) return drop(`${k} is too long`);
    if (k === "entry" && f === "") return drop("entry is empty");
    out[k] = f;
  }
  for (const [k, max] of Object.entries(MESSAGE_TRIGGER_OPTIONAL_MAX)) {
    const f = v[k];
    if (f === undefined || f === null) continue;
    if (typeof f !== "string") return drop(`${k} is not a string`);
    if (f.length > max) return drop(`${k} is too long`);
    out[k] = f;
  }
  const trigger = out as unknown as MessageTrigger;
  if (v.payload === undefined || v.payload === null) return trigger;
  const p = parseTriggerPayload(v.payload);
  if (!p.ok) return drop(p.reason);
  return { ...trigger, payload: p.payload };
}

function parseContactInfo(value: unknown): ContactInfo | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const v = value as Record<string, unknown>;
  if (typeof v.id !== "string" || v.id.length === 0) return undefined;
  const attributes =
    v.attributes &&
    typeof v.attributes === "object" &&
    !Array.isArray(v.attributes)
      ? (v.attributes as Record<string, unknown>)
      : {};
  const identities: ContactInfo["identities"] = [];
  if (Array.isArray(v.identities)) {
    for (const raw of v.identities) {
      if (!raw || typeof raw !== "object") continue;
      const i = raw as Record<string, unknown>;
      if (typeof i.kind !== "string" || typeof i.value !== "string") continue;
      identities.push({
        kind: i.kind,
        value: i.value,
        verified: i.verified === true,
      });
    }
  }
  return {
    id: v.id,
    ...(typeof v.displayName === "string"
      ? { displayName: v.displayName }
      : {}),
    attributes,
    identities,
  };
}

/** Apply the agent's declared access: `profile: false` hides the contact, `attributes` filters keys. */
function narrowContact(
  contact: ContactInfo | undefined,
  access: ContactAccess | undefined,
): ContactInfo | undefined {
  if (!contact) return undefined;
  if (access?.profile === false) return undefined;
  if (!access?.attributes) return contact;
  const allowed = new Set(access.attributes);
  return {
    ...contact,
    attributes: Object.fromEntries(
      Object.entries(contact.attributes).filter(([k]) => allowed.has(k)),
    ),
  };
}

function parseEndUserEnv(raw: string | undefined): EndUserInfo | undefined {
  if (!raw?.trim()) return undefined;
  try {
    return parseEndUserInfo(JSON.parse(raw) as unknown);
  } catch {
    return undefined;
  }
}

async function runErrorHook(
  handlers: AgentHandlers,
  ctx: AgentErrorContext,
): Promise<void> {
  if (!handlers.errorHook) return;
  try {
    await handlers.errorHook(ctx);
  } catch (hookError) {
    const message =
      hookError instanceof Error ? hookError.message : String(hookError);
    agentLog("error", `errorHook failed: ${message}`, ctx.sessionId);
  }
}

async function runIdleTimeoutHook(
  handlers: AgentHandlers,
  message: { sessionId: string; maxGraceMs: number },
): Promise<void> {
  const onIdleTimeout = handlers.onIdleTimeout;
  agentLog(
    "info",
    `idle_timeout ipc received (maxGraceMs=${message.maxGraceMs}, onIdleTimeout=${typeof onIdleTimeout === "function"})`,
    message.sessionId,
  );

  if (!onIdleTimeout) {
    sendParentMessage({
      type: "idle_timeout_done",
      sessionId: message.sessionId,
    });
    agentLog(
      "info",
      "idle_timeout_done ipc sent (no onIdleTimeout handler)",
      message.sessionId,
    );
    return;
  }

  const env =
    peerEnvBySessionId.get(message.sessionId) ??
    buildIdleEnv(message.sessionId);
  const idleTimeoutSeconds = Number(env.IDLE_TIMEOUT_SEC) || 0;
  const ctx: IdleTimeoutContext = {
    sessionId: message.sessionId,
    projectId: env.PROJECT_ID,
    buildId: env.BUILD_ID,
    env,
    idleTimeoutSeconds,
  };

  let error: string | undefined;
  try {
    await onIdleTimeout(ctx);
  } catch (hookError) {
    error = hookError instanceof Error ? hookError.message : String(hookError);
    agentLog("error", `onIdleTimeout failed: ${error}`, message.sessionId);
  }

  sendParentMessage({
    type: "idle_timeout_done",
    sessionId: message.sessionId,
    error,
  });
  agentLog(
    "info",
    error
      ? `idle_timeout_done ipc sent (onIdleTimeout error: ${error})`
      : "idle_timeout_done ipc sent (onIdleTimeout completed)",
    message.sessionId,
  );
}

async function runSessionTimeLimitHook(
  handlers: AgentHandlers,
  message: SessionTimeLimitMessage,
): Promise<void> {
  const onSessionTimeLimit = handlers.onSessionTimeLimit;
  agentLog(
    "info",
    `session_time_limit ipc received (maxGraceMs=${message.maxGraceMs}, onSessionTimeLimit=${typeof onSessionTimeLimit === "function"})`,
    message.sessionId,
  );

  if (!onSessionTimeLimit) {
    sendParentMessage({
      type: "session_time_limit_done",
      sessionId: message.sessionId,
    });
    return;
  }

  const env = peerEnvBySessionId.get(message.sessionId) ?? {
    SESSION_ID: message.sessionId,
    ...(process.env.PROJECT_ID ? { PROJECT_ID: process.env.PROJECT_ID } : {}),
    ...(process.env.BUILD_ID ? { BUILD_ID: process.env.BUILD_ID } : {}),
  };
  const ctx: SessionTimeLimitContext = {
    sessionId: message.sessionId,
    projectId: env.PROJECT_ID,
    buildId: env.BUILD_ID,
    env,
    limitMinutes: message.limitMinutes,
    elapsedMs: message.elapsedMs,
    graceMs: message.maxGraceMs,
  };

  let error: string | undefined;
  try {
    await onSessionTimeLimit(ctx);
  } catch (hookError) {
    error = hookError instanceof Error ? hookError.message : String(hookError);
    agentLog("error", `onSessionTimeLimit failed: ${error}`, message.sessionId);
  }

  sendParentMessage({
    type: "session_time_limit_done",
    sessionId: message.sessionId,
    ...(error !== undefined ? { error } : {}),
  });
}

function buildIdleEnv(sessionId: string): Record<string, string> {
  return {
    SESSION_ID: sessionId,
    ...(process.env.PROJECT_ID ? { PROJECT_ID: process.env.PROJECT_ID } : {}),
    ...(process.env.BUILD_ID ? { BUILD_ID: process.env.BUILD_ID } : {}),
    ...(process.env.IDLE_TIMEOUT_SEC
      ? { IDLE_TIMEOUT_SEC: process.env.IDLE_TIMEOUT_SEC }
      : {}),
  };
}

/** @internal Vitest helper — clears module-level session lifecycle between tests. */
export function resetAgentIpcStateForTests(): void {
  endedSessionIds.clear();
  messagingInboundFlowState.clear();
  peerEnvBySessionId.clear();
  recordingAvailableBySessionId.clear();
  telephonyAvailableBySessionId.clear();
  clientsBySessionId.clear();
  for (const pending of pendingTelephonyAcks.values()) {
    clearTimeout(pending.timer);
  }
  pendingTelephonyAcks.clear();
  conversationHistoryAvailableBySessionId.clear();
  endUserBySessionId.clear();
  contactBySessionId.clear();
  declaredContactAccess = undefined;
  mixAvailableBySessionId.clear();
  voiceLanguageSwitchAvailableBySessionId.clear();
  speakerGateBySessionId.clear();
  pendingSpeakerGateStateBySessionId.clear();
  languageIdBySessionId.clear();
  pendingLanguageIdStateBySessionId.clear();
  languageIdSeq = 0;
  languageIdAppliedSeqBySessionId.clear();
  voiceLanguageSwitchSettingsBySessionId.clear();
  lastVoiceLanguageBySessionId.clear();
  appliedVoiceLanguageBySessionId.clear();
  partialVoiceChangeBySessionId.clear();
  voiceAckCountBySessionId.clear();
  lastVoiceLanguageByClient.clear();
  clientVoiceAvailableBySessionId.clear();
  clientVoiceWarnedSessionIds.clear();
  ttsPoseAvailableBySessionId.clear();
  speakControlAvailableBySessionId.clear();
  chatReplyRecordAvailableBySessionId.clear();
  speakControlWarnedSessionIds.clear();
  staleOutputWarnedBySessionId.clear();
  sessionTimeLimitAvailableBySessionId.clear();
  sessionTimeLimitWarnedSessionIds.clear();
  for (const [requestId, pending] of pendingSessionTimeLimitAcks) {
    clearTimeout(pending.timer);
    pendingSessionTimeLimitAcks.delete(requestId);
    pending.resolve({ ok: false, error: "session_closing" });
  }
  for (const [requestId, pending] of pendingSpeakResults) {
    clearTimeout(pending.timer);
    pendingSpeakResults.delete(requestId);
    pending.resolve({
      requestId,
      ...(pending.turnId !== undefined ? { turnId: pending.turnId } : {}),
      status: "cancelled",
      playedMs: 0,
      errorCode: "reset",
    });
  }
  for (const [requestId, pending] of pendingBargeInAcks) {
    clearTimeout(pending.timer);
    pendingBargeInAcks.delete(requestId);
    pending.resolve({ ok: false, reason: "session_ended" });
  }
  inboundQueueAuthority = null;
  for (const [requestId, pending] of pendingRecordingAcks) {
    clearTimeout(pending.timer);
    pendingRecordingAcks.delete(requestId);
  }
  for (const [requestId, pending] of pendingConversationHistoryAcks) {
    clearTimeout(pending.timer);
    pendingConversationHistoryAcks.delete(requestId);
  }
  for (const [requestId, pending] of pendingUserHistory) {
    clearTimeout(pending.timer);
    pendingUserHistory.delete(requestId);
  }
  for (const [requestId, pending] of pendingContactHistory) {
    clearTimeout(pending.timer);
    pendingContactHistory.delete(requestId);
  }
  for (const [requestId, pending] of pendingContactLinkProposals) {
    clearTimeout(pending.timer);
    pendingContactLinkProposals.delete(requestId);
  }
  clearPendingPlayAcks("reset");
  clearPendingMixAcks("reset");
  clearPendingSttAcks("reset");
  clearPendingVoiceLanguageAcks("reset");
  clearPendingSpeakerGateAcks("not_available");
  clearPendingLanguageIdAcks("not_available");
  for (const sessionId of messagingSessionIds()) {
    clearMessagingForSession(sessionId);
  }
  messagingStateProvider = null;
}

export interface SpeakOptions {
  /** Default true. false: the caller's speech (barge-in) does not cut this utterance, and it is never dropped from the queue. */
  interruptible?: boolean;
  /** Groups several speaks into one reply (one transcript row, one interruption report). */
  turnId?: string;
  /** Utterance id of the caller turn this reply answers. */
  inReplyTo?: string;
  /** `"filler"` marks a filler phrase; absent means a reply. Runners that predate it ignore it. */
  kind?: "filler";
  /** Which filler situation this is. Only with `kind: "filler"`. */
  fillerKind?: "thinking" | "toolCall" | "toolWait";
  /**
   * Participant whose voice settings (vendor, voice, language) synthesize the
   * text. Without it the runner picks the participant the reply answers
   * (`inReplyTo`), else the one whose last final reached the agent, else the
   * current speaker. A single-client session is unchanged. Runners that predate
   * per-participant voice ignore it (the SDK drops it and logs once).
   */
  clientId?: string;
  /**
   * `"all"` (default): everyone hears the speech, in `clientId`'s voice. `"target"`:
   * only `clientId` hears it. On a runner that predates per-participant voice a
   * `"target"` speak is not sent and resolves `unsupported` with `errorCode:
   * "client_voice_unavailable"`, so private text never reaches the others.
   */
  audience?: "all" | "target";
}

export type SpeakResultStatus = SpeakStatus | "unsupported";

export interface SpeakResult {
  requestId: string;
  turnId?: string;
  status: SpeakResultStatus;
  playedMs: number;
  synthesizedMs?: number;
  errorCode?: string;
}

export interface SpeakHandle {
  readonly requestId: string;
  /** Settles once with the final state. Never rejects. */
  readonly done: Promise<SpeakResult>;
  /** Cancel this utterance (no-op on runners without speak control). */
  cancel(): void;
}

function speakKindFields(
  options?: SpeakOptions,
): Pick<SpeakOptions, "kind" | "fillerKind"> {
  if (options?.kind !== "filler") return {};
  return {
    kind: "filler",
    ...(options.fillerKind ? { fillerKind: options.fillerKind } : {}),
  };
}

function speakControlAvailableFor(sessionId: string): boolean {
  return speakControlAvailableBySessionId.get(sessionId) ?? false;
}

function clientVoiceAvailableFor(sessionId: string): boolean {
  return clientVoiceAvailableBySessionId.get(sessionId) ?? false;
}

/** True when the runner of the session gives each participant its own STT and TTS settings. */
export function isClientVoiceAvailable(sessionId: string): boolean {
  return clientVoiceAvailableFor(sessionId);
}

function warnClientVoiceUnavailable(sessionId: string): void {
  if (clientVoiceWarnedSessionIds.has(sessionId)) return;
  clientVoiceWarnedSessionIds.add(sessionId);
  agentLog(
    "warn",
    "per-client voice not available on this runner; clientId on speak is ignored",
    sessionId,
  );
}

type SpeakClientFields =
  | { ok: true; fields: { clientId?: string; audience?: "all" | "target" } }
  | { ok: false; status: "failed" | "unsupported"; errorCode: string };

/**
 * Decide which per-participant fields of a speak go on the wire. Fails closed:
 * a `"target"` speak never goes to a runner that cannot route it.
 */
function resolveSpeakClientFields(
  sessionId: string,
  options: SpeakOptions | undefined,
): SpeakClientFields {
  const clientId = options?.clientId;
  const audience = options?.audience;
  if (
    (clientId !== undefined &&
      (typeof clientId !== "string" || clientId.trim() === "")) ||
    (audience !== undefined && audience !== "all" && audience !== "target")
  ) {
    return { ok: false, status: "failed", errorCode: "invalid_options" };
  }
  if (!clientVoiceAvailableFor(sessionId)) {
    if (audience === "target") {
      warnClientVoiceUnavailable(sessionId);
      return {
        ok: false,
        status: "unsupported",
        errorCode: "client_voice_unavailable",
      };
    }
    if (clientId !== undefined || audience !== undefined) {
      warnClientVoiceUnavailable(sessionId);
    }
    return { ok: true, fields: {} };
  }
  return {
    ok: true,
    fields: {
      ...(clientId !== undefined ? { clientId: clientId.trim() } : {}),
      ...(audience !== undefined ? { audience } : {}),
    },
  };
}

/** True when {@link SessionStartMessage.speakControlAvailable} was set for the session. */
export function isSpeakControlAvailable(ctx: SessionContext): boolean {
  return ctx.speakControlAvailable;
}

function warnSpeakControlUnavailable(sessionId: string): void {
  if (speakControlWarnedSessionIds.has(sessionId)) return;
  speakControlWarnedSessionIds.add(sessionId);
  agentLog(
    "warn",
    "speak control not available on this runner; speak results, cancel and barge-in control are disabled",
    sessionId,
  );
}

/**
 * Ask the runner parent to synthesize speech for the session.
 *
 * Returns a handle whose `done` promise reports how the utterance ended. On runners
 * without speak control it resolves `unsupported` and the utterance plays as before.
 */
export function speak(
  sessionId: string,
  text: string,
  options?: SpeakOptions,
): SpeakHandle {
  const requestId = randomUUID();
  const handle = (done: SpeakResult): SpeakHandle => ({
    requestId,
    done: Promise.resolve(done),
    cancel: () => cancelSpeech(sessionId, { requestId }),
  });

  if (!isVoicethereAgentChild()) {
    return handle({
      requestId,
      status: "unsupported",
      playedMs: 0,
      errorCode: "no_parent",
    });
  }
  if (!allowSend(sessionId, "speak")) {
    return handle({
      requestId,
      status: "cancelled",
      playedMs: 0,
      errorCode: "session_ended",
    });
  }
  const clientFields = resolveSpeakClientFields(sessionId, options);
  if (!clientFields.ok) {
    return handle({
      requestId,
      status: clientFields.status,
      playedMs: 0,
      errorCode: clientFields.errorCode,
    });
  }
  if (!speakControlAvailableFor(sessionId)) {
    sendParentMessage({
      type: "speak",
      sessionId,
      text,
      ...(options?.interruptible === false ? { interruptible: false } : {}),
      ...speakKindFields(options),
      ...clientFields.fields,
    });
    warnSpeakControlUnavailable(sessionId);
    return handle({ requestId, status: "unsupported", playedMs: 0 });
  }

  const turnId = options?.turnId;
  const inReplyTo = options?.inReplyTo;
  const done = new Promise<SpeakResult>((resolve) => {
    const timer = setTimeout(() => {
      pendingSpeakResults.delete(requestId);
      resolve({
        requestId,
        ...(turnId ? { turnId } : {}),
        status: "failed",
        playedMs: 0,
        errorCode: "timeout",
      });
    }, SPEAK_RESULT_SAFETY_TIMEOUT_MS);
    pendingSpeakResults.set(requestId, {
      sessionId,
      ...(turnId ? { turnId } : {}),
      resolve,
      timer,
    });
  });
  sendParentMessage({
    type: "speak",
    sessionId,
    text,
    requestId,
    ...(options?.interruptible === false ? { interruptible: false } : {}),
    ...(turnId ? { turnId } : {}),
    ...(inReplyTo ? { inReplyTo } : {}),
    ...speakKindFields(options),
    ...clientFields.fields,
  });
  return {
    requestId,
    done,
    cancel: () => cancelSpeech(sessionId, { requestId }),
  };
}

/** Speak text that the caller's speech must not cut. Same as `speak` with `interruptible: false`. */
export function announce(
  sessionId: string,
  text: string,
  options?: Omit<SpeakOptions, "interruptible">,
): SpeakHandle {
  return speak(sessionId, text, { ...options, interruptible: false });
}

/**
 * Cancel pending or playing speech. Without a target, everything pending for the
 * session. No-op on runners without speak control.
 */
export function cancelSpeech(
  sessionId: string,
  target?: { requestId?: string; turnId?: string },
): void {
  if (!isVoicethereAgentChild() || !allowSend(sessionId, "speak_cancel"))
    return;
  if (!speakControlAvailableFor(sessionId)) {
    warnSpeakControlUnavailable(sessionId);
    return;
  }
  sendParentMessage({
    type: "speak_cancel",
    sessionId,
    ...(target?.requestId ? { requestId: target.requestId } : {}),
    ...(target?.turnId ? { turnId: target.turnId } : {}),
  });
}

/**
 * Turn caller barge-in on or off for the session. Resolves `unsupported` on runners
 * without speak control.
 */
export function setBargeIn(
  sessionId: string,
  enabled: boolean,
): Promise<BargeInResult> {
  if (
    !isVoicethereAgentChild() ||
    !allowSend(sessionId, "barge_in_control") ||
    !speakControlAvailableFor(sessionId)
  ) {
    if (isVoicethereAgentChild() && allowOutboundForSession(sessionId)) {
      warnSpeakControlUnavailable(sessionId);
    }
    return Promise.resolve({ ok: false, reason: "unsupported" });
  }
  const requestId = randomUUID();
  return new Promise<BargeInResult>((resolve) => {
    const timer = setTimeout(() => {
      pendingBargeInAcks.delete(requestId);
      resolve({ ok: false, reason: "timeout" });
    }, BARGE_IN_CONTROL_ACK_TIMEOUT_MS);
    pendingBargeInAcks.set(requestId, { sessionId, resolve, timer });
    sendParentMessage({
      type: "barge_in_control",
      sessionId,
      requestId,
      enabled,
    });
  });
}

function validateSessionTimeLimitInput(options: {
  enabled: boolean;
  minutes?: number;
  reason?: string | null;
}):
  | { ok: true; reason: string | null | undefined }
  | { ok: false; error: SessionTimeLimitError } {
  const { minutes, reason } = options;
  if (
    minutes !== undefined &&
    (typeof minutes !== "number" ||
      !Number.isInteger(minutes) ||
      minutes < 1 ||
      minutes > SESSION_TIME_LIMIT_MINUTES_MAX)
  ) {
    return { ok: false, error: "invalid_minutes" };
  }
  if (reason === undefined || reason === null) {
    return { ok: true, reason };
  }
  if (typeof reason !== "string") return { ok: false, error: "invalid_reason" };
  const trimmed = reason.trim();
  if (trimmed.length > SESSION_TIME_LIMIT_REASON_MAX) {
    return { ok: false, error: "invalid_reason" };
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) {
    return { ok: false, error: "invalid_reason" };
  }
  return { ok: true, reason: trimmed === "" ? null : trimmed };
}

function sendSessionTimeLimitControl(
  sessionId: string,
  body: Pick<
    Extract<
      import("./protocol.js").ChildToParentMessage,
      { type: "session_time_limit_control" }
    >,
    "action" | "enabled" | "minutes" | "reason"
  >,
): Promise<SessionTimeLimitResult> {
  if (
    !isVoicethereAgentChild() ||
    !allowSend(sessionId, "session_time_limit_control") ||
    !(sessionTimeLimitAvailableBySessionId.get(sessionId) ?? false)
  ) {
    if (isVoicethereAgentChild() && allowOutboundForSession(sessionId)) {
      if (!sessionTimeLimitWarnedSessionIds.has(sessionId)) {
        sessionTimeLimitWarnedSessionIds.add(sessionId);
        agentLog(
          "warn",
          "session time limit control not available on this runner",
          sessionId,
        );
      }
    }
    return Promise.resolve({ ok: false, error: "unsupported" });
  }
  const requestId = randomUUID();
  return new Promise<SessionTimeLimitResult>((resolve) => {
    const timer = setTimeout(() => {
      pendingSessionTimeLimitAcks.delete(requestId);
      resolve({ ok: false, error: "timeout" });
    }, SESSION_TIME_LIMIT_ACK_TIMEOUT_MS);
    pendingSessionTimeLimitAcks.set(requestId, { sessionId, resolve, timer });
    sendParentMessage({
      type: "session_time_limit_control",
      sessionId,
      requestId,
      ...body,
    });
  });
}

/** Read the session time limit (elapsed counts from session start). */
export function getSessionTimeLimit(
  sessionId: string,
): Promise<SessionTimeLimitResult> {
  return sendSessionTimeLimitControl(sessionId, { action: "get" });
}

/**
 * Disable or enable the time limit for this session. `minutes` is an integer
 * 1..1440; enabling past the elapsed time closes the session at once. `reason`
 * is the text the client sees (`null` resets to the project/default reason).
 */
export function setSessionTimeLimit(
  sessionId: string,
  options: { enabled: boolean; minutes?: number; reason?: string | null },
): Promise<SessionTimeLimitResult> {
  const checked = validateSessionTimeLimitInput(options);
  if (!checked.ok) return Promise.resolve({ ok: false, error: checked.error });
  return sendSessionTimeLimitControl(sessionId, {
    action: "set",
    enabled: options.enabled,
    ...(options.minutes !== undefined ? { minutes: options.minutes } : {}),
    ...(checked.reason !== undefined ? { reason: checked.reason } : {}),
  });
}

/** Same as `setSessionTimeLimit(sessionId, { enabled: false })`. */
export function disableSessionTimeLimit(
  sessionId: string,
): Promise<SessionTimeLimitResult> {
  return setSessionTimeLimit(sessionId, { enabled: false });
}

/** Same as `setSessionTimeLimit(sessionId, { enabled: true, ... })`. */
export function enableSessionTimeLimit(
  sessionId: string,
  options: { minutes?: number; reason?: string | null } = {},
): Promise<SessionTimeLimitResult> {
  return setSessionTimeLimit(sessionId, { enabled: true, ...options });
}

/** Run `fn` with caller barge-in switched off, then switch it back on (also when `fn` throws). */
export async function withoutBargeIn<T>(
  sessionId: string,
  fn: () => Promise<T> | T,
): Promise<T> {
  await setBargeIn(sessionId, false);
  try {
    return await fn();
  } finally {
    await setBargeIn(sessionId, true);
  }
}

/** Report coarse agent activity to the host. `detail` is cut to 64 characters; keep customer content out of it. */
export function setAgentState(
  sessionId: string,
  state: AgentStateName,
  options?: { detail?: string },
): void {
  if (
    !isVoicethereAgentChild() ||
    !allowSend(sessionId, "agent_state") ||
    !speakControlAvailableFor(sessionId)
  ) {
    return;
  }
  const detail = options?.detail;
  sendParentMessage({
    type: "agent_state",
    sessionId,
    state,
    ...(detail ? { detail: detail.slice(0, 64) } : {}),
  });
}

export interface SpeakAndChatOptions {
  /** When true, include `stream` and `utteranceId` on the chat_reply for client typewriters. */
  stream?: boolean;
  utteranceId?: string;
  /** Participant whose voice settings speak the text. See {@link SpeakOptions.clientId}. */
  clientId?: string;
  /**
   * See {@link SpeakOptions.audience}. With `"target"` no `chat_reply` is sent:
   * it would reach every participant, so only the spoken part is private.
   */
  audience?: "all" | "target";
}

/**
 * Send a `chat_reply` to the client, then ask the runner to speak the same text.
 * Preserves send-then-play order for spoken captions. Returns the speak handle, or
 * `undefined` when the text is empty.
 */
export function speakAndChat(
  sessionId: string,
  text: string,
  options?: SpeakAndChatOptions,
): SpeakHandle | undefined {
  const trimmed = text.trim();
  if (!trimmed) {
    return undefined;
  }
  const clientOptions: Pick<SpeakOptions, "clientId" | "audience"> = {
    ...(options?.clientId !== undefined ? { clientId: options.clientId } : {}),
    ...(options?.audience !== undefined ? { audience: options.audience } : {}),
  };
  if (options?.audience === "target") {
    return speak(sessionId, trimmed, clientOptions);
  }
  const payload: {
    type: "chat_reply";
    text: string;
    stream?: boolean;
    utteranceId?: string;
  } = { type: "chat_reply", text: trimmed };
  if (options?.stream) {
    payload.stream = true;
    payload.utteranceId = options.utteranceId ?? randomUUID();
  }
  sendToClient(sessionId, payload);
  return speak(sessionId, trimmed, clientOptions);
}

/** True when {@link SessionStartMessage.recordingAvailable} was set for the session. */
export function isRecordingAvailable(ctx: SessionContext): boolean {
  return ctx.recordingAvailable;
}

/** True when {@link SessionStartMessage.conversationHistoryAvailable} was set for the session. */
export function isConversationHistoryAvailable(ctx: SessionContext): boolean {
  return ctx.conversationHistoryAvailable;
}

/** True when {@link SessionStartMessage.mixAvailable} was set for the session. */
export function isMixAvailable(ctx: SessionContext): boolean {
  return ctx.mixAvailable;
}

/** True when {@link SessionStartMessage.voiceLanguageSwitchAvailable} was set for the session. */
export function isVoiceLanguageSwitchAvailable(ctx: SessionContext): boolean {
  return ctx.voiceLanguageSwitchAvailable;
}

/**
 * Language the voice really runs in: set by an ok switch ack and
 * `voice_language_changed`, never by a detected `user_language`. `""` = the
 * sides or clients may differ; `undefined` = nothing applied yet.
 *
 * @internal
 */
export function getAppliedVoiceLanguage(sessionId: string): string | undefined {
  return appliedVoiceLanguageBySessionId.get(sessionId);
}

/**
 * TTS language of the session's first client at session start (the project's
 * voice), when the runner reports client voices.
 *
 * @internal
 */
export function getProjectVoiceLanguage(sessionId: string): string | undefined {
  return clientBySessionId.get(sessionId)?.voice?.tts?.language;
}

/**
 * Last known ISO 639-1 for the session: successful {@link setVoiceLanguage} ack,
 * then `user_language` / `voice_language_changed` speech events.
 */
export function getVoiceLanguage(
  sessionId: string,
  clientId?: string,
): string | undefined {
  if (clientId !== undefined) {
    const own = lastVoiceLanguageByClient.get(sessionId)?.get(clientId);
    if (own) return own;
    const side = clientsBySessionId.get(sessionId)?.get(clientId)?.voice;
    const fromVoice = side?.tts?.language ?? side?.stt?.language;
    if (fromVoice) return fromVoice;
  }
  return lastVoiceLanguageBySessionId.get(sessionId);
}

/**
 * Current STT and TTS settings of one participant, as the runner last reported
 * them (`client_join`, `session_start` and `voice_language_changed`). `undefined`
 * for an unknown participant and on runners that predate per-participant voice.
 */
export function getClientVoice(
  sessionId: string,
  clientId: string,
): ClientVoice | undefined {
  return clientsBySessionId.get(sessionId)?.get(clientId)?.voice;
}

/** True when {@link SessionStartMessage.ttsPoseAvailable} was set for the session. */
export function isTtsPoseAvailable(ctx: SessionContext): boolean {
  return ctx.ttsPoseAvailable;
}

/** True when `session_start.env` advertises runner LID auto-switch (if forwarded). */
export function isRunnerLidAutoSwitchEnabled(
  env: Record<string, string>,
): boolean {
  const raw = env.SHERPA_LID_AUTO_SWITCH?.trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

async function sendMixControl(
  action: MixControlAction,
  payload: Omit<MixControlMessage, "type" | "action" | "requestId">,
): Promise<MixControlResult> {
  assertMixAvailable();

  const requestId = randomUUID();

  if (!isVoicethereAgentChild()) {
    return { ok: true, reason: "local_mock", requestId };
  }

  return new Promise<MixControlResult>((resolve) => {
    const timer = setTimeout(() => {
      pendingMixAcks.delete(requestId);
      resolve({ ok: false, reason: "timeout", requestId });
    }, MIX_CONTROL_ACK_TIMEOUT_MS);

    pendingMixAcks.set(requestId, { resolve, timer });

    sendParentMessage({
      type: "mix_control",
      action,
      requestId,
      ...payload,
    });
  });
}

async function sendTtsPoseControl(
  action: MixControlAction,
  payload: Omit<MixControlMessage, "type" | "action" | "requestId">,
): Promise<MixControlResult> {
  assertTtsPoseAvailable();

  const requestId = randomUUID();

  if (!isVoicethereAgentChild()) {
    return { ok: true, reason: "local_mock", requestId };
  }

  return new Promise<MixControlResult>((resolve) => {
    const timer = setTimeout(() => {
      pendingMixAcks.delete(requestId);
      resolve({ ok: false, reason: "timeout", requestId });
    }, MIX_CONTROL_ACK_TIMEOUT_MS);

    pendingMixAcks.set(requestId, { resolve, timer });

    sendParentMessage({
      type: "mix_control",
      action,
      requestId,
      ...payload,
    });
  });
}

async function sendSttControl(options: {
  enabled: boolean;
  clientId?: string;
  sessionId?: string;
}): Promise<SttControlResult> {
  const requestId = randomUUID();

  if (!isVoicethereAgentChild()) {
    return { ok: true, reason: "local_mock", requestId };
  }

  return new Promise<SttControlResult>((resolve) => {
    const timer = setTimeout(() => {
      pendingSttAcks.delete(requestId);
      resolve({ ok: false, reason: "timeout", requestId });
    }, STT_CONTROL_ACK_TIMEOUT_MS);

    pendingSttAcks.set(requestId, { resolve, timer });

    sendParentMessage({
      type: "stt_control",
      requestId,
      enabled: options.enabled,
      ...(options.clientId ? { clientId: options.clientId } : {}),
      ...(options.sessionId ? { sessionId: options.sessionId } : {}),
    });
  });
}

/** Create a mix group with initial members (Voice+Data only). */
export function createMixGroup(options: {
  id: string;
  clientIds: string[];
}): Promise<MixControlResult> {
  return sendMixControl("create_group", {
    groupId: options.id,
    clientIds: [...options.clientIds],
  });
}

/**
 * Move a client into a mix group (exclusive — removed from any previous group).
 * `clientId` is the orchestrator/browser peer id ({@link SessionContext.sessionId}).
 */
export function addClientToMix(
  groupId: string,
  clientId: string,
): Promise<MixControlResult> {
  return sendMixControl("add_client", { groupId, clientId });
}

/** Remove a client from a mix group (ungrouped — hears nobody). */
export function removeClientFromMix(
  groupId: string,
  clientId: string,
): Promise<MixControlResult> {
  return sendMixControl("remove_client", { groupId, clientId });
}

/** Update a client's 6DOF pose for positional mixing. */
export function setClientPose(
  clientId: string,
  pose: MixPose,
): Promise<MixControlResult> {
  return sendTtsPoseControl("set_pose", { clientId, pose });
}

/** Enable or disable live pose-based panning (voice or Voice+Data). */
export function setPositionalMixing(
  enabled: boolean,
): Promise<MixControlResult> {
  return sendTtsPoseControl("set_positional", { enabled });
}

/** Set named placement for client sources when positional mixing is off. */
export function setDefaultMixPlacement(
  placement: MixPlacement,
): Promise<MixControlResult> {
  return sendMixControl("set_default_placement", { placement });
}

/** Set named placement for agent TTS in the mix output. */
export function setTtsMixPlacement(
  placement: MixPlacement,
): Promise<MixControlResult> {
  return sendTtsPoseControl("set_tts_placement", { placement });
}

/** Set a live world-space pose for the TTS speaker (positional mixing on). */
export function setTtsPose(
  sessionId: string,
  pose: MixPose,
): Promise<MixControlResult> {
  return sendTtsPoseControl("set_tts_pose", { clientId: sessionId, pose });
}

export type AudioPosition =
  | { placement: MixPlacement; pose?: never }
  | { pose: MixPose; placement?: never };

/** Unified TTS panning: named placement or per-client world pose. */
export function setTtsPosition(
  position: AudioPosition,
  options?: { clientId?: string },
): Promise<MixControlResult> {
  if (position.placement != null && position.pose != null) {
    return Promise.resolve({
      ok: false,
      reason: "invalid_payload",
      requestId: randomUUID(),
    });
  }
  if (position.placement != null) {
    return setTtsMixPlacement(position.placement);
  }
  const clientId = options?.clientId?.trim();
  if (!clientId) {
    return Promise.resolve({
      ok: false,
      reason: "invalid_payload",
      requestId: randomUUID(),
    });
  }
  return setTtsPose(clientId, position.pose);
}

/** Clear the live TTS pose for one client; named placement applies again. */
export function clearTtsPose(sessionId: string): Promise<MixControlResult> {
  return sendTtsPoseControl("clear_tts_pose", { clientId: sessionId });
}

/** Mute or unmute a client globally in the mix (Voice+Data). */
export function setGlobalMute(options: {
  clientId: string;
  muted: boolean;
  sttEnabled?: boolean;
}): Promise<MixControlResult> {
  return sendMixControl("set_global_mute", {
    clientId: options.clientId,
    muted: options.muted,
    ...(options.sttEnabled !== undefined
      ? { sttEnabled: options.sttEnabled }
      : {}),
  });
}

/** Mute or unmute one listener's hear of a target client. */
export function setListenerMute(options: {
  listenerId: string;
  targetId: string;
  muted: boolean;
}): Promise<MixControlResult> {
  return sendMixControl("set_listener_mute", {
    clientId: options.targetId,
    listenerId: options.listenerId,
    muted: options.muted,
  });
}

/**
 * Read mix mute/pose/group status for one client or all clients.
 *
 * Omit `clientId` to list every connected client.
 */
export function getClientMixStatus(
  clientId?: string,
): Promise<MixControlResult> {
  return sendMixControl("get_status", {
    ...(clientId ? { clientId } : {}),
  });
}

/**
 * Enable or disable STT for one client or all connected clients.
 *
 * When `clientId` is omitted, the runner applies the change to every client.
 * `clientId` matches {@link SessionContext.sessionId}. Optional `sessionId` is
 * forwarded to the runner when provided (same peer id for single-client scope).
 */
export function setSttEnabled(options: {
  enabled: boolean;
  clientId?: string;
  sessionId?: string;
}): Promise<SttControlResult> {
  return sendSttControl(options);
}

export interface SetVoiceLanguageOptions {
  /**
   * ISO 639-1 code, for example `"de"`. Omit when you only change a cloud vendor.
   * Alone, with no `scope`, this switches both Sherpa sides.
   */
  language?: string;
  /**
   * `stt` changes listening and leaves the speaking voice. `tts` changes the
   * voice and leaves listening. `both` changes both. Omit to infer from which
   * of `voice` / `stt` / `sttVendor` / `ttsVendor` you set.
   */
  scope?: VoiceControlScope;
  /**
   * @deprecated Use `ttsVendor.voice`. Still works when `ttsVendor` is not
   * set; combined with it the call fails with `conflicting_fields`.
   * VoiceThere voice catalog id (`de`, `en-lessac`, `de-thorsten-high`).
   */
  voice?: string;
  /**
   * @deprecated Use `sttVendor.model`. Still works when `sttVendor` is not
   * set; combined with it the call fails with `conflicting_fields`.
   * VoiceThere STT catalog id (`de`, `en-small`).
   */
  stt?: string;
  /**
   * Replace the STT vendor for this session. Keys stay in project secrets.
   * `provider`: `voicethere`, `openai`, `deepgram`, `assemblyai`, `google`,
   * `elevenlabs`, `fishaudio`, `groq`, `azure`, or `aws`.
   */
  sttVendor?: VoiceVendorSelection;
  /**
   * Replace the TTS vendor for this session. Keys stay in project secrets.
   * `provider`: `voicethere`, `openai`, `elevenlabs`, `cartesia`, `fishaudio`,
   * `google`, `deepgram`, `groq`, `azure`, or `aws`.
   */
  ttsVendor?: VoiceVendorSelection;
  /**
   * Change this participant only. Without it every current participant changes
   * and the values become the session default that later joiners inherit. Pass
   * `ctx.clientId` from `onUserLanguage`. On a runner that predates
   * per-participant voice the call resolves `{ ok: false, reason: "unsupported" }`
   * without sending, because that runner would change the wrong participant.
   */
  clientId?: string;
  /**
   * Max wait for runner `voice_language_control_ack` (default 11 minutes for cold Sherpa pools).
   */
  timeoutMs?: number;
}

function cleanVendor(
  selection: VoiceVendorSelection | undefined,
): VoiceVendorSelection | undefined {
  const provider = selection?.provider?.trim();
  if (!provider) return undefined;
  return {
    provider: toWireProviderId(provider),
    ...(selection?.model?.trim() ? { model: selection.model.trim() } : {}),
    ...(selection?.voice?.trim() ? { voice: selection.voice.trim() } : {}),
    ...(selection?.language?.trim()
      ? { language: selection.language.trim() }
      : {}),
  };
}

/** Scope of a request that names none, by the runner's rule. */
function inferVoiceScope(options: SetVoiceLanguageOptions): VoiceControlScope {
  const stt = Boolean(
    options.stt?.trim() || options.sttVendor?.provider?.trim(),
  );
  const tts = Boolean(
    options.voice?.trim() || options.ttsVendor?.provider?.trim(),
  );
  if (stt === tts) return "both";
  return stt ? "stt" : "tts";
}

/**
 * Change STT, TTS, or the vendor for one live session. Detection
 * (`onUserLanguage`) does not change either side until agent code calls this.
 * The promise resolves when the runner has applied the requested side (a cold
 * Sherpa pool can take minutes). Cloud vendors use project secrets already on
 * the running deploy — this call does not send API keys.
 */
export function setVoiceLanguage(
  sessionId: string,
  options: SetVoiceLanguageOptions,
): Promise<VoiceLanguageResult> {
  const requestId = randomUUID();
  const invalid = validateVoiceRequest(options);
  if (!invalid.ok) {
    return Promise.resolve({
      ok: false,
      reason: invalid.reason,
      message: invalid.message,
      requestId,
    });
  }
  const language = options.language?.trim() ?? "";
  const scope = options.scope?.trim() as VoiceControlScope | undefined;
  const sttVendor = cleanVendor(options.sttVendor);
  const ttsVendor = cleanVendor(options.ttsVendor);
  const rawClientId = (options as { clientId?: unknown }).clientId;
  if (
    rawClientId !== undefined &&
    (typeof rawClientId !== "string" || rawClientId.trim() === "")
  ) {
    return Promise.resolve({
      ok: false,
      reason: "invalid_request",
      message: "clientId must be a non-empty string.",
      requestId,
    });
  }
  const clientId = rawClientId?.trim();
  if (!isVoicethereAgentChild()) {
    return Promise.resolve({ ok: true, reason: "local_mock", requestId });
  }
  if (clientId !== undefined && !clientVoiceAvailableFor(sessionId)) {
    warnClientVoiceUnavailable(sessionId);
    return Promise.resolve({
      ok: false,
      reason: "unsupported",
      message:
        "This runner has one voice per session; clientId is not supported. Omit clientId to change the whole session.",
      requestId,
    });
  }

  const ackTimeoutMs =
    options.timeoutMs ?? VOICE_LANGUAGE_CONTROL_ACK_TIMEOUT_MS;

  return new Promise<VoiceLanguageResult>((resolve) => {
    const timer = setTimeout(() => {
      pendingVoiceLanguageAcks.delete(requestId);
      resolve({
        ok: false,
        reason: "timeout",
        message: localVoiceSwitchMessage("timeout"),
        requestId,
      });
    }, ackTimeoutMs);

    pendingVoiceLanguageAcks.set(requestId, {
      sessionId,
      ...(clientId !== undefined ? { clientId } : {}),
      ...(language ? { language } : {}),
      scope: scope || inferVoiceScope(options),
      resolve,
      timer,
    });
    sendParentMessage({
      type: "voice_language_control",
      requestId,
      sessionId,
      ...(clientId !== undefined ? { clientId } : {}),
      ...(language ? { language } : {}),
      ...(scope ? { scope } : {}),
      ...(options.voice?.trim() ? { voice: options.voice.trim() } : {}),
      ...(options.stt?.trim() ? { stt: options.stt.trim() } : {}),
      ...(sttVendor ? { sttVendor } : {}),
      ...(ttsVendor ? { ttsVendor } : {}),
    });
  });
}

const SPEAKER_GATE_MODES: readonly string[] = ["disabled", "auto", "manual"];
const SPEAKER_GATE_BARGE_IN: readonly string[] = ["caller_only", "anyone"];

/**
 * Speaker gate state of the session: `available` and the current mode. After a
 * successful {@link setSpeakerGate} it holds the mode the runner confirmed.
 * `{ available: false }` on older runners, on nodes without a speaker model and
 * for unknown sessions.
 */
export function getSpeakerGate(sessionId: string): SpeakerGateInfo {
  return speakerGateBySessionId.get(sessionId) ?? { available: false };
}

/**
 * Change the caller speaker gate of one live session. Omitted fields keep their
 * value. The change applies from the next utterance and the enrolled caller
 * is kept across mode changes. Resolves `{ ok: false, reason: "not_available" }`
 * when the runner has no speaker gate for the session (see
 * {@link SessionContext.speakerGate}), `"invalid"` for an unknown mode or policy
 * and `"timeout"` when the runner does not answer within 10 seconds.
 */
export function setSpeakerGate(
  sessionId: string,
  update: { mode?: SpeakerGateMode; bargeIn?: SpeakerGateBargeInPolicy },
): Promise<SetSpeakerGateResult> {
  const { mode, bargeIn } = update ?? {};
  if (
    (mode !== undefined && !SPEAKER_GATE_MODES.includes(mode)) ||
    (bargeIn !== undefined && !SPEAKER_GATE_BARGE_IN.includes(bargeIn))
  ) {
    return Promise.resolve({ ok: false, reason: "invalid" });
  }
  if (!isVoicethereAgentChild() || !getSpeakerGate(sessionId).available) {
    return Promise.resolve({ ok: false, reason: "not_available" });
  }
  const requestId = randomUUID();
  return new Promise<SetSpeakerGateResult>((resolve) => {
    const timer = setTimeout(() => {
      pendingSpeakerGateAcks.delete(requestId);
      resolve({ ok: false, reason: "timeout" });
    }, SPEAKER_GATE_ACK_TIMEOUT_MS);
    pendingSpeakerGateAcks.set(requestId, { sessionId, resolve, timer });
    sendParentMessage({
      type: "setSpeakerGate",
      requestId,
      sessionId,
      ...(mode !== undefined ? { mode } : {}),
      ...(bargeIn !== undefined ? { bargeIn } : {}),
    });
  });
}

/**
 * Language ID state of the session: `available` and whether it is `enabled`.
 * After a successful session-wide {@link setLanguageId} it holds the state the
 * runner confirmed. A {@link setLanguageId} with a `clientId` leaves it as it
 * was, unless that client is the first client of the session: the runner
 * reports that one. The runner can also switch it on itself when
 * speech-to-text is switched on later, but only if `languageId.enabled` is on
 * in the project settings. `{ available: false }` on older runners and for
 * unknown sessions.
 */
export function getLanguageId(sessionId: string): LanguageIdInfo {
  return languageIdBySessionId.get(sessionId) ?? { available: false };
}

/**
 * Switch language ID on or off for one live session, or for one client of it
 * with `clientId`. It applies from the next utterance and needs speech-to-text
 * on to produce a language. Switching on waits for the model to load, which is
 * why the answer can take a while: `loadMs` says how long. Resolves
 * `{ ok: false, reason }` with `"not_available"` (an older runner or a session
 * without language ID means nothing was sent; it also comes for speech-to-text
 * from a cloud vendor, for a `clientId` that is not in the session, and when
 * the native switch fails), `"load_failed"`, `"timeout"` (the runner answers
 * `timeout` itself after 20 seconds; 25 seconds is the agent's own limit),
 * `"invalid"` (`enabled` is not a boolean) or `"session_ended"`. The session
 * state follows the request sent last, not the answer that arrives last; a
 * switch for one client leaves it unchanged, unless that client is the first
 * client of the session.
 *
 * Switching language ID on does not start automatic language switching, which
 * is fixed when the runner boots. Handle `onUserLanguage` and call
 * {@link setVoiceLanguage}.
 */
export function setLanguageId(
  sessionId: string,
  update: { enabled: boolean; clientId?: string },
): Promise<SetLanguageIdResult> {
  const { enabled, clientId } = update ?? {};
  if (typeof enabled !== "boolean") {
    return Promise.resolve({ ok: false, reason: "invalid" });
  }
  if (!isVoicethereAgentChild() || !getLanguageId(sessionId).available) {
    return Promise.resolve({ ok: false, reason: "not_available" });
  }
  const requestId = randomUUID();
  const sessionWide = clientId === undefined;
  let seq = 0;
  if (sessionWide) {
    seq = ++languageIdSeq;
  }
  return new Promise<SetLanguageIdResult>((resolve) => {
    const timer = setTimeout(() => {
      pendingLanguageIdAcks.delete(requestId);
      resolve({ ok: false, reason: "timeout" });
    }, LANGUAGE_ID_ACK_TIMEOUT_MS);
    pendingLanguageIdAcks.set(requestId, {
      sessionId,
      sessionWide,
      seq,
      resolve,
      timer,
    });
    sendParentMessage({
      type: "setLanguageId",
      requestId,
      sessionId,
      enabled,
      ...(clientId !== undefined ? { clientId } : {}),
    });
  });
}

/**
 * Forget the enrolled caller of one live session. The next utterance enrolls
 * again. Resolves `{ ok: false, reason: "not_available" }` when the session has
 * no speaker gate.
 */
export function resetSpeakerEnrollment(
  sessionId: string,
): Promise<ResetSpeakerEnrollmentResult> {
  if (!isVoicethereAgentChild() || !getSpeakerGate(sessionId).available) {
    return Promise.resolve({ ok: false, reason: "not_available" });
  }
  const requestId = randomUUID();
  return new Promise<ResetSpeakerEnrollmentResult>((resolve) => {
    const timer = setTimeout(() => {
      pendingSpeakerResets.delete(requestId);
      resolve({ ok: false, reason: "timeout" });
    }, SPEAKER_GATE_ACK_TIMEOUT_MS);
    pendingSpeakerResets.set(requestId, { sessionId, resolve, timer });
    sendParentMessage({
      type: "resetSpeakerEnrollment",
      requestId,
      sessionId,
    });
  });
}

/**
 * Ask the runner to warm up the STT and TTS pools for a switch without
 * changing anything. Takes the same options as {@link setVoiceLanguage} and
 * resolves when the pools are ready, not ready yet, or the runner failed.
 * Older runners never answer, so this resolves `{ ok: false, ready: false,
 * reason: "timeout" }` after 50 seconds.
 */
export function prepareVoiceLanguage(
  sessionId: string,
  options: SetVoiceLanguageOptions,
): Promise<VoiceLanguagePrepareResult> {
  const invalid = validateVoiceRequest(options);
  if (!invalid.ok) {
    return Promise.resolve({
      ok: false,
      ready: false,
      reason: invalid.reason,
      message: invalid.message,
    });
  }
  const scope = options.scope?.trim() as VoiceControlScope | undefined;
  const language = options.language?.trim() ?? "";
  const sttVendor = cleanVendor(options.sttVendor);
  const ttsVendor = cleanVendor(options.ttsVendor);
  if (!isVoicethereAgentChild()) {
    return Promise.resolve({ ok: true, ready: true, reason: "local_mock" });
  }
  const requestId = randomUUID();
  return new Promise<VoiceLanguagePrepareResult>((resolve) => {
    const timer = setTimeout(() => {
      pendingVoiceLanguagePrepares.delete(requestId);
      resolve({
        ok: false,
        ready: false,
        reason: "timeout",
        message: localVoiceSwitchMessage("timeout"),
      });
    }, VOICE_LANGUAGE_PREPARE_TIMEOUT_MS);
    pendingVoiceLanguagePrepares.set(requestId, { resolve, timer });
    sendParentMessage({
      type: "voice_language_prepare",
      sessionId,
      requestId,
      options: {
        ...(language ? { language } : {}),
        ...(scope ? { scope } : {}),
        ...(options.voice?.trim() ? { voice: options.voice.trim() } : {}),
        ...(options.stt?.trim() ? { stt: options.stt.trim() } : {}),
        ...(sttVendor ? { sttVendor } : {}),
        ...(ttsVendor ? { ttsVendor } : {}),
      },
    });
  });
}

/**
 * Ask the runner to run the caller's last utterance through the current STT
 * again, typically right after {@link setVoiceLanguage} changed the listening
 * language. The replayed final arrives as a normal `onUserSpeechFinal` with
 * `replay: true`. Older runners never answer, so this resolves
 * `{ ok: false, reason: "timeout" }` after 10 seconds.
 */
export function replayLastUtterance(
  sessionId: string,
): Promise<VoiceReplayResult> {
  if (!isVoicethereAgentChild()) {
    return Promise.resolve({ ok: true, reason: "local_mock" });
  }
  const requestId = randomUUID();
  return new Promise<VoiceReplayResult>((resolve) => {
    const timer = setTimeout(() => {
      pendingVoiceReplays.delete(requestId);
      resolve({ ok: false, reason: "timeout" });
    }, VOICE_REPLAY_TIMEOUT_MS);
    pendingVoiceReplays.set(requestId, { resolve, timer });
    sendParentMessage({ type: "voice_replay_last", sessionId, requestId });
  });
}

/**
 * Language-switch settings of the project for this session (wait and ready
 * messages, timing), or `undefined` on runners that do not send them.
 */
export function getVoiceLanguageSwitchSettings(
  sessionId: string,
): VoiceLanguageSwitchSettings | undefined {
  return voiceLanguageSwitchSettingsBySessionId.get(sessionId);
}

async function sendRecordingControl(
  sessionId: string,
  action: RecordingControlAction,
): Promise<RecordingControlResult> {
  const requestId = randomUUID();

  if (!allowSend(sessionId, "recording_control")) {
    return { ok: false, reason: "session_ended", requestId };
  }

  if (
    recordingAvailableBySessionId.has(sessionId) &&
    recordingAvailableBySessionId.get(sessionId) === false &&
    (action === "start" || action === "resume")
  ) {
    agentLog(
      "warn",
      "Project conversation recording is disabled; the agent cannot turn recording on",
      sessionId,
    );
    return { ok: false, reason: "disabled", requestId };
  }

  if (!isVoicethereAgentChild()) {
    return { ok: true, reason: "local_mock", requestId };
  }

  return new Promise<RecordingControlResult>((resolve) => {
    const timer = setTimeout(() => {
      pendingRecordingAcks.delete(requestId);
      resolve({ ok: false, reason: "timeout", requestId });
    }, RECORDING_CONTROL_ACK_TIMEOUT_MS);

    pendingRecordingAcks.set(requestId, { sessionId, resolve, timer });

    sendParentMessage({
      type: "recording_control",
      sessionId,
      action,
      requestId,
    });
  });
}

/** Ask the runner parent to start conversation recording for the session. */
export function startRecording(
  sessionId: string,
): Promise<RecordingControlResult> {
  return sendRecordingControl(sessionId, "start");
}

/** Ask the runner parent to pause an in-progress recording for the session. */
export function pauseRecording(
  sessionId: string,
): Promise<RecordingControlResult> {
  return sendRecordingControl(sessionId, "pause");
}

/** Ask the runner parent to resume a paused recording for the session. */
export function resumeRecording(
  sessionId: string,
): Promise<RecordingControlResult> {
  return sendRecordingControl(sessionId, "resume");
}

/** Ask the runner parent to stop conversation recording for the session. */
export function stopRecording(
  sessionId: string,
): Promise<RecordingControlResult> {
  return sendRecordingControl(sessionId, "stop");
}

async function sendConversationHistoryControl(
  sessionId: string,
  enabled: boolean,
): Promise<ConversationHistoryControlResult> {
  const requestId = randomUUID();

  if (!allowSend(sessionId, "conversation_history_control")) {
    return { ok: false, reason: "session_ended", requestId };
  }

  if (
    enabled &&
    conversationHistoryAvailableBySessionId.has(sessionId) &&
    conversationHistoryAvailableBySessionId.get(sessionId) === false
  ) {
    agentLog(
      "warn",
      "Project conversation history is disabled; the agent cannot turn history storage on",
      sessionId,
    );
    return { ok: false, reason: "disabled", requestId };
  }

  if (!isVoicethereAgentChild()) {
    return { ok: true, reason: "local_mock", requestId };
  }

  return new Promise<ConversationHistoryControlResult>((resolve) => {
    const timer = setTimeout(() => {
      pendingConversationHistoryAcks.delete(requestId);
      resolve({ ok: false, reason: "timeout", requestId });
    }, CONVERSATION_HISTORY_CONTROL_ACK_TIMEOUT_MS);

    pendingConversationHistoryAcks.set(requestId, {
      sessionId,
      resolve,
      timer,
    });

    sendParentMessage({
      type: "conversation_history_control",
      sessionId,
      enabled,
      requestId,
    });
  });
}

/** Enable or disable conversation history storage for the session. */
export function setConversationHistoryEnabled(
  sessionId: string,
  enabled: boolean,
): Promise<ConversationHistoryControlResult> {
  return sendConversationHistoryControl(sessionId, enabled);
}

/** Ask the runner parent to resume storing conversation history for the session. */
export function enableConversationHistory(
  sessionId: string,
): Promise<ConversationHistoryControlResult> {
  return sendConversationHistoryControl(sessionId, true);
}

/** Ask the runner parent to stop storing conversation history for the session. */
export function disableConversationHistory(
  sessionId: string,
): Promise<ConversationHistoryControlResult> {
  return sendConversationHistoryControl(sessionId, false);
}

/** The end user the runner reported for the session, if any. */
export function getSessionUser(sessionId: string): EndUserInfo | undefined {
  return endUserBySessionId.get(sessionId);
}

export interface GetUserHistoryOptions {
  /** Earlier conversations to return. The runner clamps it to 1-20. Default 5. */
  limit?: number;
  /** Turns per conversation (the last ones). The runner clamps it to 1-200. Default 50. */
  maxTurnsPerConversation?: number;
}

/**
 * Earlier conversations of the session's verified end user. The runner picks the
 * user from its own session state: this call has no user id parameter. Returns
 * `{ ok: true, reason: "unverified", conversations: [] }` for an unverified user.
 */
export async function getUserHistory(
  sessionId: string,
  opts: GetUserHistoryOptions = {},
): Promise<UserHistoryResult> {
  if (!allowSend(sessionId, "user_history_request")) {
    return { ok: false, reason: "session_ended", conversations: [] };
  }
  if (!isVoicethereAgentChild()) {
    return { ok: true, reason: "local_mock", conversations: [] };
  }
  const requestId = randomUUID();
  return new Promise<UserHistoryResult>((resolve) => {
    const timer = setTimeout(() => {
      pendingUserHistory.delete(requestId);
      resolve({ ok: false, reason: "timeout", conversations: [] });
    }, USER_HISTORY_TIMEOUT_MS);
    pendingUserHistory.set(requestId, { sessionId, resolve, timer });
    sendParentMessage({
      type: "user_history_request",
      requestId,
      sessionId,
      limit: opts.limit ?? 5,
      maxTurnsPerConversation: opts.maxTurnsPerConversation ?? 50,
    });
  });
}

/** The contact the runner reported for the session (after the agent's `contact` config narrowed it). */
export function getSessionContact(sessionId: string): ContactInfo | undefined {
  return contactBySessionId.get(sessionId);
}

export interface GetContactHistoryOptions {
  /** Timeline entries to return. The runner clamps it to 1-20. Default 5. */
  limit?: number;
  /** Turns per entry (the last ones). The runner clamps it to 1-200. Default 50. */
  maxTurns?: number;
  /** Only these channels. Default: all. */
  channels?: ContactHistoryChannel[];
}

/**
 * Earlier voice sessions and conversations of the session's contact across every
 * project of the contact store, newest first, excluding the current session. The
 * runner picks the contact from its own session state: this call has no contact id
 * or store id parameter. Resolves `reason: "no_contact"` when the session has no
 * contact, `"disabled"` when history access is off (project settings or the agent's
 * `contact.history: false`), and `"unavailable"` (`ok: false`) when it could not be read.
 */
export async function getContactHistory(
  sessionId: string,
  opts: GetContactHistoryOptions = {},
): Promise<ContactHistoryResult> {
  if (!allowSend(sessionId, "contact_history_request")) {
    return { ok: false, reason: "session_ended", entries: [] };
  }
  if (declaredContactAccess?.history === false) {
    return { ok: true, reason: "disabled", entries: [] };
  }
  if (!isVoicethereAgentChild()) {
    return { ok: true, reason: "local_mock", entries: [] };
  }
  const requestId = randomUUID();
  return new Promise<ContactHistoryResult>((resolve) => {
    const timer = setTimeout(() => {
      pendingContactHistory.delete(requestId);
      resolve({ ok: false, reason: "timeout", entries: [] });
    }, CONTACT_HISTORY_TIMEOUT_MS);
    pendingContactHistory.set(requestId, { sessionId, resolve, timer });
    sendParentMessage({
      type: "contact_history_request",
      requestId,
      sessionId,
      limit: opts.limit ?? 5,
      maxTurns: opts.maxTurns ?? 50,
      ...(opts.channels ? { channels: opts.channels } : {}),
    });
  });
}

export interface ProposeContactLinkOptions {
  /** `external` (your own customer id), `whatsapp`, `telegram`, `instagram` or `facebook`. */
  kind: ContactLinkProposalKind;
  /** The identity value. Trimmed; 1-256 characters. */
  value: string;
  /** Why the agent thinks it is the same person; shown to the customer. Trimmed; 1-500 characters. */
  reason: string;
}

/**
 * Validates {@link ProposeContactLinkOptions} and returns the trimmed values.
 * Throws a `TypeError` on an unknown kind or an empty or too long value or reason.
 */
export function validateContactLinkProposal(
  opts: ProposeContactLinkOptions,
): ProposeContactLinkOptions {
  if (!opts || typeof opts !== "object") {
    throw new TypeError("proposeContactLink: options must be an object");
  }
  const kinds: readonly string[] = CONTACT_LINK_PROPOSAL_KINDS;
  if (typeof opts.kind !== "string" || !kinds.includes(opts.kind)) {
    throw new TypeError(
      `proposeContactLink: kind must be one of ${CONTACT_LINK_PROPOSAL_KINDS.join(", ")}`,
    );
  }
  const value = typeof opts.value === "string" ? opts.value.trim() : "";
  if (value.length < 1 || value.length > CONTACT_LINK_PROPOSAL_MAX_VALUE) {
    throw new TypeError(
      `proposeContactLink: value must be 1-${CONTACT_LINK_PROPOSAL_MAX_VALUE} characters`,
    );
  }
  const reason = typeof opts.reason === "string" ? opts.reason.trim() : "";
  if (reason.length < 1 || reason.length > CONTACT_LINK_PROPOSAL_MAX_REASON) {
    throw new TypeError(
      `proposeContactLink: reason must be 1-${CONTACT_LINK_PROPOSAL_MAX_REASON} characters`,
    );
  }
  return { kind: opts.kind, value, reason };
}

/**
 * Propose that an identity (an external id, a WhatsApp number, a Telegram, Instagram or Facebook id) belongs
 * to the session's contact. It never links anything: the runner stores a pending
 * suggestion that the customer accepts or rejects in the dashboard or the API. There
 * is no contact id parameter: the runner uses the contact it holds for the session.
 * Resolves `reason: "no_contact"` when the session has no contact, `"rate_limited"`
 * after 5 proposals in the session, `"unavailable"` when it could not be stored.
 */
export async function proposeContactLink(
  sessionId: string,
  opts: ProposeContactLinkOptions,
): Promise<ContactLinkProposalResult> {
  const proposal = validateContactLinkProposal(opts);
  if (!allowSend(sessionId, "contact_link_proposal")) {
    return { ok: false, reason: "session_ended" };
  }
  if (!isVoicethereAgentChild()) {
    return { ok: true, reason: "local_mock" };
  }
  const requestId = randomUUID();
  return new Promise<ContactLinkProposalResult>((resolve) => {
    const timer = setTimeout(() => {
      pendingContactLinkProposals.delete(requestId);
      resolve({ ok: false, reason: "timeout" });
    }, CONTACT_LINK_PROPOSAL_TIMEOUT_MS);
    pendingContactLinkProposals.set(requestId, { sessionId, resolve, timer });
    sendParentMessage({
      type: "contact_link_proposal",
      requestId,
      sessionId,
      kind: proposal.kind,
      value: proposal.value,
      reason: proposal.reason,
    });
  });
}

export interface PlayOptions {
  /** HTTPS URL the runner parent fetches (sandbox child does not fetch). */
  url: string;
  /** Target session ids; omit for all voice clients (parent interprets). */
  sessionIds?: readonly string[];
  volume?: number;
  /** Optional small inline clip as base64 (see {@link PLAY_BYTES_MAX_DECODED_LENGTH}). */
  bytes?: string;
  /** Named placement for clip output (mutually exclusive with {@link pose}). */
  placement?: MixPlacement;
  /** World pose for clip panning (mutually exclusive with {@link placement}). */
  pose?: MixPose;
}

function validatePlayOptions(options: PlayOptions): PlayResult | null {
  const requestId = randomUUID();
  const url = options.url?.trim();
  if (!url) {
    return { ok: false, reason: "invalid_payload", requestId };
  }
  if (options.placement != null && options.pose != null) {
    return { ok: false, reason: "invalid_payload", requestId };
  }
  if (options.bytes !== undefined) {
    try {
      const decoded = Buffer.from(options.bytes, "base64");
      if (decoded.length > PLAY_BYTES_MAX_DECODED_LENGTH) {
        return { ok: false, reason: "invalid_payload", requestId };
      }
    } catch {
      return { ok: false, reason: "invalid_payload", requestId };
    }
  }
  return null;
}

async function sendPlayControl(options: PlayOptions): Promise<PlayResult> {
  const invalid = validatePlayOptions(options);
  if (invalid) return invalid;

  const requestId = randomUUID();

  if (!isVoicethereAgentChild()) {
    return {
      ok: true,
      playId: `local-mock-${requestId}`,
      reason: "local_mock",
      requestId,
    };
  }

  return new Promise<PlayResult>((resolve) => {
    const timer = setTimeout(() => {
      pendingPlayAcks.delete(requestId);
      resolve({ ok: false, reason: "timeout", requestId });
    }, PLAY_CONTROL_ACK_TIMEOUT_MS);

    pendingPlayAcks.set(requestId, { resolve, timer });

    sendParentMessage({
      type: "play",
      requestId,
      url: options.url.trim(),
      ...(options.sessionIds?.length
        ? { sessionIds: [...options.sessionIds] }
        : {}),
      ...(options.volume !== undefined ? { volume: options.volume } : {}),
      ...(options.bytes !== undefined ? { bytes: options.bytes } : {}),
      ...(options.placement !== undefined
        ? { placement: options.placement }
        : {}),
      ...(options.pose !== undefined ? { pose: options.pose } : {}),
    });
  });
}

async function sendPlayStatus(playId: string): Promise<GetPlayResult> {
  const requestId = randomUUID();

  if (!playId?.trim()) {
    return {
      ok: false,
      playId: playId ?? "",
      reason: "invalid_payload",
      requestId,
    };
  }

  if (!isVoicethereAgentChild()) {
    return {
      ok: true,
      playId,
      status: "ended",
      reason: "local_mock",
      requestId,
    };
  }

  return new Promise<GetPlayResult>((resolve) => {
    const timer = setTimeout(() => {
      pendingPlayStatusAcks.delete(requestId);
      resolve({ ok: false, playId, reason: "timeout", requestId });
    }, PLAY_CONTROL_ACK_TIMEOUT_MS);

    pendingPlayStatusAcks.set(requestId, { playId, resolve, timer });

    sendParentMessage({
      type: "play_status",
      requestId,
      playId,
    });
  });
}

async function sendPlayStop(playId: string): Promise<StopPlayResult> {
  const requestId = randomUUID();

  if (!playId?.trim()) {
    return {
      ok: false,
      playId: playId ?? "",
      reason: "invalid_payload",
      requestId,
    };
  }

  if (!isVoicethereAgentChild()) {
    return { ok: true, playId, reason: "local_mock", requestId };
  }

  return new Promise<StopPlayResult>((resolve) => {
    const timer = setTimeout(() => {
      pendingPlayStopAcks.delete(requestId);
      resolve({ ok: false, playId, reason: "timeout", requestId });
    }, PLAY_CONTROL_ACK_TIMEOUT_MS);

    pendingPlayStopAcks.set(requestId, { playId, resolve, timer });

    sendParentMessage({
      type: "play_stop",
      requestId,
      playId,
    });
  });
}

/**
 * Ask the runner parent to fetch and play an audio clip.
 *
 * The sandboxed child sends IPC only — no network fetch in customer code.
 */
export function play(options: PlayOptions): Promise<PlayResult> {
  return sendPlayControl(options);
}

/** Read the current status of a play job started by {@link play}. */
export function getPlay(playId: string): Promise<GetPlayResult> {
  return sendPlayStatus(playId);
}

/** Stop a play job started by {@link play}. */
export function stopPlay(playId: string): Promise<StopPlayResult> {
  return sendPlayStop(playId);
}

async function sendPlayPose(
  playId: string,
  pose: MixPose,
): Promise<PlayPoseResult> {
  const requestId = randomUUID();

  if (!playId?.trim() || !pose) {
    return {
      ok: false,
      playId: playId ?? "",
      reason: "invalid_payload",
      requestId,
    };
  }

  if (!isVoicethereAgentChild()) {
    return { ok: true, playId, reason: "local_mock", requestId };
  }

  return new Promise<PlayPoseResult>((resolve) => {
    const timer = setTimeout(() => {
      pendingPlayPoseAcks.delete(requestId);
      resolve({ ok: false, playId, reason: "timeout", requestId });
    }, PLAY_CONTROL_ACK_TIMEOUT_MS);

    pendingPlayPoseAcks.set(requestId, { playId, resolve, timer });

    sendParentMessage({
      type: "play_pose",
      requestId,
      playId,
      pose,
    });
  });
}

/** Update the world pose of a clip started by {@link play} without restarting playback. */
export function setPlayPose(
  playId: string,
  pose: MixPose,
): Promise<PlayPoseResult> {
  return sendPlayPose(playId, pose);
}

/**
 * Ask the runner to store a text-only agent row for a chat reply (no TTS). Returns
 * `false` (nothing sent) when the runner does not advertise `chatReplyRecordAvailable`
 * or the text is blank; the caller then keeps its fallback.
 */
export function recordReply(
  sessionId: string,
  text: string,
  o?: { turnId?: string },
): boolean {
  if (!(chatReplyRecordAvailableBySessionId.get(sessionId) ?? false))
    return false;
  if (text.trim() === "") return false;
  sendParentMessage({
    type: "record_reply",
    sessionId,
    text,
    ...(o?.turnId ? { turnId: o.turnId } : {}),
  });
  return true;
}

/**
 * Report one flow node error to the runner (typed IPC, not an agent log line).
 * Used by the flow effects; codes only.
 */
export function reportFlowError(
  sessionId: string,
  e: { nodeId: string; flow?: string; code: string; handled: boolean },
): void {
  sendParentMessage({
    type: "flow_error",
    sessionId,
    nodeId: e.nodeId,
    ...(e.flow !== undefined ? { flow: e.flow } : {}),
    code: reportableFlowErrorCode(e.code),
    handled: e.handled,
  });
}

/** Send a JSON payload to the browser peer via the runner parent. */
export function sendToClient(sessionId: string, payload: unknown): void {
  sendParentMessage({ type: "send_to_client", sessionId, payload });
}

/**
 * Wrap outbound bytes as a Buffer without copying. `Buffer.from(typedArray)`
 * clones; viewing the same ArrayBuffer keeps hot paths (world snapshots) zero-copy.
 */
function asOutboundBuffer(data: Buffer | Uint8Array): Buffer {
  return Buffer.isBuffer(data)
    ? data
    : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
}

/** Send raw bytes to the browser peer via the runner parent. */
export function sendBinaryToClient(
  sessionId: string,
  data: Buffer | Uint8Array,
  channel: DataChannelKind = "sync",
): void {
  const buffer = asOutboundBuffer(data);
  sendParentMessage({
    type: "send_binary_to_client",
    sessionId,
    data: buffer,
    channel,
  });
}

/**
 * Broadcasts binary data to specified clients over a specific data channel.
 *
 * @param data The binary data to be sent, either as a Buffer or Uint8Array.
 * @param sessionIds An array of session IDs representing the target clients.
 * @param channel The data channel over which the binary data is sent. Defaults to "sync".
 * @return void
 */
export function broadCastBinaryToClients(
  data: Buffer | Uint8Array,
  sessionIds: readonly string[],
  channel: DataChannelKind = "sync",
): void {
  const buffer = asOutboundBuffer(data);
  for (const sessionId of sessionIds) {
    sendParentMessage({
      type: "send_binary_to_client",
      sessionId,
      data: buffer,
      channel,
    });
  }
}

/** Send the same JSON payload to one or more browser peers. */
export function broadcastToClients(
  payload: unknown,
  sessionIds: readonly string[],
): void {
  for (const sessionId of sessionIds) {
    sendToClient(sessionId, payload);
  }
}

const AGENT_LOG_MESSAGE_MAX_CHARS = 2048;
export const AGENT_LOG_FIELDS_MAX_CHARS = 8192;

function truncateAgentLogMessage(message: string): string {
  if (message.length <= AGENT_LOG_MESSAGE_MAX_CHARS) {
    return message;
  }
  const suffix = "…[truncated]";
  return message.slice(0, AGENT_LOG_MESSAGE_MAX_CHARS - suffix.length) + suffix;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function sanitizeAgentLogFields(
  fields: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (Object.keys(fields).length === 0) {
    return undefined;
  }
  try {
    const serialized = JSON.stringify(fields);
    if (serialized.length <= AGENT_LOG_FIELDS_MAX_CHARS) {
      return fields;
    }
    return {
      _agentLogFieldsTruncated: true,
      _originalBytes: serialized.length,
      _preview:
        serialized.slice(0, AGENT_LOG_FIELDS_MAX_CHARS - 80) + "…[truncated]",
    };
  } catch {
    return { _agentLogFieldsError: "not_serializable" };
  }
}

function buildAgentLogPayload(
  level: AgentLogLevel,
  message: string,
  fields?: Record<string, unknown>,
  sessionId?: string,
): AgentLogMessage {
  const resolvedSessionId = sessionId ?? currentHandlerSessionId();
  const sanitizedFields = fields ? sanitizeAgentLogFields(fields) : undefined;
  return {
    type: "log",
    level,
    message: truncateAgentLogMessage(message),
    ts: Date.now(),
    ...(resolvedSessionId ? { sessionId: resolvedSessionId } : {}),
    ...(sanitizedFields ? { fields: sanitizedFields } : {}),
  };
}

/** Structured log forwarded to the runner parent (includes session when in a handler). */
export function agentLog(
  level: AgentLogLevel,
  message: string,
  sessionId?: string,
): void;
export function agentLog(
  level: AgentLogLevel,
  message: string,
  fields: Record<string, unknown>,
  sessionId?: string,
): void;
export function agentLog(
  level: AgentLogLevel,
  message: string,
  fieldsOrSessionId?: Record<string, unknown> | string,
  sessionId?: string,
): void {
  let fields: Record<string, unknown> | undefined;
  let resolvedSessionId: string | undefined;

  if (typeof fieldsOrSessionId === "string") {
    resolvedSessionId = fieldsOrSessionId;
  } else if (isPlainObject(fieldsOrSessionId)) {
    fields = fieldsOrSessionId;
    resolvedSessionId = sessionId;
  } else {
    resolvedSessionId = sessionId;
  }

  sendParentMessage(
    buildAgentLogPayload(level, message, fields, resolvedSessionId),
  );
}

/**
 * Ask the runner to disconnect a participant (customer-initiated). Without
 * `clientId` it disconnects the session's peer, as before. While more than one
 * participant is connected, a call without `clientId` throws (`invalid_client`):
 * the runner could not tell whom to remove, so name the participant. To end the
 * whole call use {@link endSession}.
 */
export function disconnectClient(
  sessionId: string,
  options?: { clientId?: string; reason?: string },
): void {
  if (
    options?.clientId === undefined &&
    (clientsBySessionId.get(sessionId)?.size ?? 0) > 1
  ) {
    throw new Error(
      "invalid_client: disconnectClient needs a clientId when the session has more than one participant",
    );
  }
  sendParentMessage({
    type: "disconnect_client",
    sessionId,
    ...(options?.clientId !== undefined ? { clientId: options.clientId } : {}),
    reason: options?.reason,
  });
}

/**
 * End the whole call, whoever is connected. With more than one participant it
 * sends one `disconnect_client` with `scope: "session"` and the `reason`, no
 * `clientId`, so the runner registers the end reason once and ends the session.
 * With one participant it sends what `disconnectClient(sessionId, { reason })`
 * sends. A runner that predates `scope` ignores it and rejects the message
 * (`invalid_client`), so the call stays up there.
 */
export function endSession(
  sessionId: string,
  options?: { reason?: string },
): void {
  if ((clientsBySessionId.get(sessionId)?.size ?? 0) > 1) {
    sendParentMessage({
      type: "disconnect_client",
      sessionId,
      reason: options?.reason,
      scope: "session",
    });
    return;
  }
  disconnectClient(sessionId, { reason: options?.reason });
}

type TelephonyClientResolution =
  | { ok: true; clientId: string }
  | { ok: false; result: "invalid_client" | "not_phone" };

/** Pick the phone participant an action applies to, or say why none fits. */
function resolvePhoneClient(
  sessionId: string,
  clientId: string | undefined,
): TelephonyClientResolution {
  const known = clientsBySessionId.get(sessionId);
  if (clientId !== undefined) {
    const client = known?.get(clientId);
    if (!client) return { ok: false, result: "invalid_client" };
    if (client.kind !== "phone") return { ok: false, result: "not_phone" };
    return { ok: true, clientId };
  }
  const phones = [...(known?.values() ?? [])].filter((c) => c.kind === "phone");
  if (phones.length !== 1) return { ok: false, result: "invalid_client" };
  return { ok: true, clientId: phones[0]!.clientId };
}

/** Estimated time the runner needs to play `digits`, so the ack bound covers it. */
function estimateDtmfMs(
  digits: string,
  durationMs: number | undefined,
  gapMs: number | undefined,
): number {
  const tone = durationMs ?? DTMF_DEFAULT_DURATION_MS;
  const gap = gapMs ?? DTMF_DEFAULT_GAP_MS;
  let total = 0;
  for (const ch of digits) {
    total += ch === "," ? DTMF_PAUSE_MS : tone + gap;
  }
  return total;
}

function sendTelephonyControl(
  fields: {
    sessionId: string;
    action: TelephonyControlAction;
    clientId?: string;
    digits?: string;
    durationMs?: number;
    gapMs?: number;
    to?: string;
    timeoutMs?: number;
  },
  timeoutMs: number,
): Promise<string> {
  return sendTelephonyControlRaw(fields, timeoutMs).then((r) => r.result);
}

function sendTelephonyControlRaw(
  fields: {
    sessionId: string;
    action: TelephonyControlAction;
    clientId?: string;
    digits?: string;
    durationMs?: number;
    gapMs?: number;
    to?: string;
    timeoutMs?: number;
  },
  timeoutMs: number,
): Promise<{ result: string; clientId?: string; reason?: string }> {
  const requestId = randomUUID();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingTelephonyAcks.delete(requestId);
      resolve({ result: "timeout" });
    }, timeoutMs);
    pendingTelephonyAcks.set(requestId, {
      sessionId: fields.sessionId,
      ...(fields.clientId !== undefined ? { clientId: fields.clientId } : {}),
      resolve: (result, extra) => resolve({ result, ...extra }),
      timer,
    });
    sendParentMessage({ type: "telephony_control", ...fields, requestId });
  });
}

function isIntInRange(value: unknown, min: number, max: number): boolean {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
  );
}

const SEND_DTMF_RESULTS: ReadonlySet<string> = new Set([
  "sent",
  "invalid_digits",
  "invalid_options",
  "invalid_client",
  "not_phone",
  "unsupported",
  "session_ended",
  "client_left",
  "timeout",
]);

const HOLD_CLIENT_RESULTS: ReadonlySet<string> = new Set([
  "ok",
  "not_phone",
  "invalid_client",
  "unsupported",
  "session_ended",
  "client_left",
  "timeout",
]);

/**
 * Send DTMF digits (`0-9*#A-D`; `,` pauses 500 ms; at most 32) to a phone
 * participant. `clientId` defaults to the session's only phone client.
 * Returns `unsupported` without any IPC when the runner does not advertise telephony.
 */
export async function sendDtmf(
  sessionId: string,
  options: {
    clientId?: string;
    digits: string;
    durationMs?: number;
    gapMs?: number;
  },
): Promise<SendDtmfResult> {
  if (!allowSend(sessionId, "telephony_control")) return "session_ended";
  if (telephonyAvailableBySessionId.get(sessionId) !== true) {
    return "unsupported";
  }
  const { digits } = options;
  if (
    typeof digits !== "string" ||
    digits.length === 0 ||
    digits.length > DTMF_MAX_DIGITS ||
    !DTMF_DIGITS_RE.test(digits)
  ) {
    return "invalid_digits";
  }
  if (
    (options.durationMs !== undefined &&
      !isIntInRange(options.durationMs, 40, 1000)) ||
    (options.gapMs !== undefined && !isIntInRange(options.gapMs, 0, 1000))
  ) {
    return "invalid_options";
  }
  const target = resolvePhoneClient(sessionId, options.clientId);
  if (!target.ok) return target.result;

  const result = await sendTelephonyControl(
    {
      sessionId,
      action: "send_dtmf",
      clientId: target.clientId,
      digits,
      ...(options.durationMs !== undefined
        ? { durationMs: options.durationMs }
        : {}),
      ...(options.gapMs !== undefined ? { gapMs: options.gapMs } : {}),
    },
    TELEPHONY_CONTROL_ACK_TIMEOUT_MS +
      estimateDtmfMs(digits, options.durationMs, options.gapMs),
  );
  return SEND_DTMF_RESULTS.has(result)
    ? (result as SendDtmfResult)
    : "unsupported";
}

async function sendHoldControl(
  sessionId: string,
  action: "hold" | "resume",
  options: { clientId: string },
): Promise<HoldClientResult> {
  if (!allowSend(sessionId, "telephony_control")) return "session_ended";
  if (telephonyAvailableBySessionId.get(sessionId) !== true) {
    return "unsupported";
  }
  const target = resolvePhoneClient(sessionId, options.clientId);
  if (!target.ok) return target.result;
  const result = await sendTelephonyControl(
    { sessionId, action, clientId: target.clientId },
    TELEPHONY_CONTROL_ACK_TIMEOUT_MS,
  );
  return HOLD_CLIENT_RESULTS.has(result)
    ? (result as HoldClientResult)
    : "unsupported";
}

/** Put a phone participant on hold (no audio to them, muted in the mix). */
export function holdClient(
  sessionId: string,
  options: { clientId: string },
): Promise<HoldClientResult> {
  return sendHoldControl(sessionId, "hold", options);
}

const DIAL_CLIENT_RESULTS: ReadonlySet<string> = new Set([
  "answered",
  "busy",
  "no_answer",
  "rejected",
  "not_allowed",
  "failed",
  "unsupported",
  "invalid_options",
  "session_ended",
  "timeout",
]);

/**
 * Call a phone number and add the callee to the session as a phone client.
 * `to` is a `+E.164` number; a `sip:` target resolves `unsupported`, as does a
 * runner that does not advertise telephony (no IPC is sent). `timeoutMs` is how
 * long the callee may ring (5000 to 60000, default 30000). Resolves with the
 * outcome; `clientId` is set when answered, `reason` when the result is `failed`.
 */
export async function dialClient(
  sessionId: string,
  options: { to: string; timeoutMs?: number },
): Promise<DialClientOutcome> {
  if (!allowSend(sessionId, "telephony_control"))
    return { result: "session_ended" };
  if (telephonyAvailableBySessionId.get(sessionId) !== true) {
    return { result: "unsupported" };
  }
  const { to } = options;
  if (typeof to === "string" && /^sips?:/i.test(to)) {
    return { result: "unsupported" };
  }
  if (typeof to !== "string" || !DIAL_NUMBER_RE.test(to)) {
    return { result: "invalid_options" };
  }
  if (
    options.timeoutMs !== undefined &&
    !isIntInRange(options.timeoutMs, DIAL_MIN_TIMEOUT_MS, DIAL_MAX_TIMEOUT_MS)
  ) {
    return { result: "invalid_options" };
  }
  const timeoutMs = options.timeoutMs ?? DIAL_DEFAULT_TIMEOUT_MS;
  const ack = await sendTelephonyControlRaw(
    { sessionId, action: "dial", to, timeoutMs },
    timeoutMs + DIAL_SETUP_MARGIN_MS,
  );
  if (!DIAL_CLIENT_RESULTS.has(ack.result)) return { result: "unsupported" };
  return {
    result: ack.result as DialClientResult,
    ...(ack.result === "answered" && ack.clientId !== undefined
      ? { clientId: ack.clientId }
      : {}),
    ...(ack.result === "failed" && ack.reason !== undefined
      ? { reason: ack.reason }
      : {}),
  };
}

/** Take a phone participant off hold. */
export function resumeClient(
  sessionId: string,
  options: { clientId: string },
): Promise<HoldClientResult> {
  return sendHoldControl(sessionId, "resume", options);
}

/** Extract chat text from a parsed data channel message. */
export function parseChatText(message: unknown): string | null {
  if (!message || typeof message !== "object") return null;
  const record = message as { type?: string; text?: string };
  if (record.type !== "chat" || typeof record.text !== "string") return null;
  const trimmed = record.text.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export interface ProjectServiceInfo {
  name: string;
  url: string;
  token: string;
}

/** The project service of this deployment, or null when the project has none. */
export function getService(
  env: Record<string, string | undefined> = process.env,
): ProjectServiceInfo | null {
  const url = env.AGENT_SERVICE_URL;
  const token = env.AGENT_SERVICE_TOKEN;
  if (!url || !token) return null;
  return { name: env.AGENT_SERVICE_NAME || "service", url, token };
}

/** Fetch from the project service with its bearer token (15 s default timeout). */
export async function serviceFetch(
  path: string,
  init?: RequestInit,
  env: Record<string, string | undefined> = process.env,
): Promise<Response> {
  const svc = getService(env);
  if (!svc) {
    const err = new Error(
      "This project has no service (AGENT_SERVICE_URL and AGENT_SERVICE_TOKEN are not set)",
    ) as Error & { code?: string };
    err.code = "AGENT_SERVICE_UNAVAILABLE";
    throw err;
  }
  const headers = new Headers(init?.headers);
  headers.set("Authorization", `Bearer ${svc.token}`);
  return fetch(`${svc.url}${path}`, {
    ...init,
    headers,
    signal: init?.signal ?? AbortSignal.timeout(15_000),
  });
}
