/**
 * IPC message shapes between trusted runner parent and isolated customer child.
 *
 * Transport: Node.js `process.send` / `process.on('message')` on a forked child.
 * Speech payloads use {@link SpeechEvent} from `@node-webrtc-rust/sdk/voice` unchanged.
 *
 * IPC shapes are shared with the VoiceThere agent runner (session worker parent).
 *
 * @packageDocumentation
 */

import type { SpeechEvent } from "@node-webrtc-rust/sdk/voice";
export type { SpeechEvent } from "@node-webrtc-rust/sdk/voice";

/**
 * Messages the trusted runner parent may send to the sandboxed customer child.
 *
 * Register handlers via {@link defineAgent} in `@voicethere/agent` — do not read
 * `process.on('message')` directly in customer bundles.
 */
export type ParentToChildMessage =
  | SessionStartMessage
  | SpeechEventMessage
  | SessionEndMessage
  | DataChannelMessageMessage
  | DataChannelBinaryMessage
  | IdleTimeoutMessage
  | SessionTimeLimitMessage
  | SessionTimeLimitControlAckMessage
  | RecordingControlAckMessage
  | TelephonyControlAckMessage
  | DtmfMessage
  | ClientStateChangeMessage
  | ClientJoinMessage
  | ClientLeaveMessage
  | ConversationHistoryControlAckMessage
  | UserIdentifiedMessage
  | SessionUpdateMessage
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
  | AgentInterruptedMessage
  | WebhookMessage
  | MessagingMessage
  | MessagingSendResultMessage
  | RealtimeToolCallMessage
  | RealtimeEventMessage;

/**
 * Messages the customer child may send back to the runner parent.
 *
 * Prefer {@link speak}, {@link startRecording}, {@link sendToClient}, {@link sendBinaryToClient}, and {@link agentLog} helpers over raw `process.send`.
 */
export type ChildToParentMessage =
  | SessionStartAckMessage
  | MessagingChannelsMessage
  | RealtimeSessionConfigMessage
  | RealtimeToolResultMessage
  | FlowErrorMessage
  | SpeakMessage
  | SpeakCancelMessage
  | BargeInControlMessage
  | SessionTimeLimitControlMessage
  | AgentStateMessage
  | RecordingControlMessage
  | TelephonyControlMessage
  | ConversationHistoryControlMessage
  | UserHistoryRequestMessage
  | ContactHistoryRequestMessage
  | ContactLinkProposalMessage
  | PlayMessage
  | PlayStatusMessage
  | PlayStopMessage
  | PlayPoseMessage
  | MixControlMessage
  | SttControlMessage
  | VoiceLanguageControlMessage
  | VoiceLanguagePrepareMessage
  | VoiceReplayLastMessage
  | MessagingSendMessage
  | MessagingTurnDoneMessage
  | SetSpeakerGateMessage
  | SetLanguageIdMessage
  | ResetSpeakerEnrollmentMessage
  | AgentLogMessage
  | AgentErrorMessage
  | NodeWarningMessage
  | SendToClientMessage
  | RecordReplyMessage
  | SendBinaryToClientMessage
  | IdleTimeoutDoneMessage
  | SessionTimeLimitDoneMessage
  | DisconnectClientMessage
  | WebhookHandledMessage;

/** Which WebRTC data channel carried a binary IPC payload. */
export type DataChannelKind = "control" | "sync";

/**
 * A WebRTC peer connected to the runner and mapped to this child process.
 *
 * Emitted once per `sessionId` before the first {@link SpeechEventMessage}.
 * `env.SESSION_ID` matches {@link SessionStartMessage.sessionId}.
 */
export interface SessionStartMessage {
  type: "session_start";
  /** Browser/signaling peer id for this conversation leg. */
  sessionId: string;
  /**
   * The messaging channel: `whatsapp`, `telegram`, `instagram` or `facebook` on a peerless messaging
   * session (no voice, no data channel). Runners do not send `sip` here; the
   * transport of a voice session is {@link SessionStartMessage.transport}. Bundles
   * before 0.50.1 treat any `channel` as a messaging session, so a runner must
   * not set it on a phone call. A 0.50.0 runner sent `sip` here; it is still
   * read as `transport: "sip"`.
   */
  channel?:
    "whatsapp" | "telegram" | "instagram" | "facebook" | SessionTransport;
  /**
   * How a voice session is carried: `sip` for a phone call, `webrtc` otherwise.
   * Runners send it on voice sessions only, never on messaging sessions. Absent
   * on older runners: treat as `webrtc`.
   */
  transport?: SessionTransport;
  /**
   * How a voice/webrtc session was started (for example a call opened from the
   * Telegram Mini App). Absent for every other session.
   */
  via?: "telegram_miniapp";
  /**
   * Allowlisted environment variables copied from the runner process.
   * Keys are a subset of {@link ALLOWED_CHILD_ENV_KEYS}.
   */
  env: Record<string, string>;
  /**
   * When `true`, the runner has conversation recording enabled for this project.
   * Absent on older runners — treat as `false`.
   */
  recordingAvailable?: boolean;
  /**
   * When `true`, the runner has conversation history storage enabled for this project.
   * Absent on older runners — treat as `false`.
   */
  conversationHistoryAvailable?: boolean;
  /**
   * When `true`, the runner session is Voice+Data and positional mix APIs are available.
   * Absent on older runners or voice/data-only sessions — treat as `false`.
   */
  mixAvailable?: boolean;
  /**
   * The end user of the session, when the project identifies users. Absent on older
   * runners and for sessions without an end user.
   */
  endUser?: EndUserInfo;
  /**
   * The contact (cross-channel person record) of the session's end user, when the
   * project has a contact store and the runtime allows the agent to see it.
   * Absent on older runners and for sessions without a contact.
   */
  contact?: ContactInfo;
  /** SIP call metadata; present when `transport` is `sip`. */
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
  /** The joining participant. Absent on older runners. */
  client?: ClientInfo;
  /**
   * When `true`, the runner accepts {@link TelephonyControlMessage} (send DTMF, hold,
   * resume) and sends {@link DtmfMessage} / {@link ClientStateChangeMessage} for
   * this session. Absent on older runners — treat as `false`.
   */
  telephonyAvailable?: boolean;
  /**
   * When `true`, the runner can apply {@link VoiceLanguageControlMessage} for this
   * session (spoken-language switching via agent IPC). Absent on older runners —
   * treat as `false`. Project auto-switch from LID is separate (runner-owned).
   */
  voiceLanguageSwitchAvailable?: boolean;
  /**
   * Language-switch settings of the project (wait and ready messages). Absent on
   * older runners — use your own defaults then.
   */
  voiceLanguageSwitch?: VoiceLanguageSwitchSettings;
  /**
   * Caller speaker gate of the session: whether the runner can switch it
   * ({@link SetSpeakerGateMessage}) and its current mode. Absent on older runners
   * and when the node has no speaker model — treat as `{ available: false }`.
   */
  speakerGate?: SpeakerGateInfo;
  /**
   * Language ID of the session: whether the runner can switch it
   * ({@link SetLanguageIdMessage}) and whether it is on. Absent on older runners
   * - treat as `{ available: false }`.
   */
  languageId?: LanguageIdInfo;
  /**
   * When `true`, TTS pose / listener pose / positional panning APIs are available
   * (voice or Voice+Data). Absent on data-only or older runners — treat as `false`.
   */
  ttsPoseAvailable?: boolean;
  /**
   * When `true`, the runner reports speak results, accepts speak cancellation and
   * barge-in control, and sends interruption reports for this session. Absent on
   * older runners — treat as `false`.
   */
  speakControlAvailable?: boolean;
  /**
   * When `true`, the runner accepts `record_reply` (a text-only agent transcript row,
   * no TTS). Absent on older runners — treat as `false`.
   */
  chatReplyRecordAvailable?: boolean;
  /**
   * When `true`, the runner accepts session time limit control
   * (`session_time_limit_control`) and runs the `onSessionTimeLimit` hook before it
   * closes the session at the limit. Absent on older runners — treat as `false`.
   */
  sessionTimeLimitAvailable?: boolean;
  /**
   * When `true`, every participant has its own STT and TTS settings, and the
   * runner accepts `clientId` and `audience` on {@link SpeakMessage} and `clientId`
   * on {@link VoiceLanguageControlMessage}. Absent on older runners — treat as
   * `false`.
   */
  clientVoiceAvailable?: boolean;
}

/**
 * Forwards one speech lifecycle event from the parent Sherpa/VAD/STT/TTS pipeline.
 *
 * The {@link SpeechEvent} shape matches `@node-webrtc-rust/sdk/voice` — see SDK docs
 * for `SpeechEventType` semantics (`user_speech_final`, `user_language`, `barge_in`,
 * `voice_language_switching`, `voice_language_changed`, `voice_language_switch_failed`, etc.).
 *
 * Delivered to customer code as `onSpeechEvent(ctx, message.event)`; `user_speech_final`
 * also triggers the `onUserSpeechFinal` handler when `event.text` is non-empty, and
 * `user_language` triggers `onUserLanguage` when `event.language` or `event.text` is set.
 * `voice_language_changed` triggers the `onVoiceLanguageChanged` handler when a language
 * code is present on the event.
 */
export interface SpeechEventMessage {
  type: "speech_event";
  /** Peer/session id the event belongs to. */
  sessionId: string;
  /** Native pipeline event payload (`type`, optional `text` / `error`). */
  event: SpeechEvent;
  /**
   * The session participant whose audio produced the event (same id as `clientId`
   * on `client_join`). Absent on older runners and for events no single
   * participant caused.
   */
  clientId?: string;
}

/**
 * The peer disconnected or the runner is tearing down this session leg.
 *
 * Emitted when the runner unregisters a peer or tears down the session.
 */
export interface SessionEndMessage {
  type: "session_end";
  /** Peer/session id that ended. */
  sessionId: string;
  /** The participant that left. Absent on older runners. */
  client?: ClientInfo;
}

/**
 * Sent once per messaging session, right after {@link SessionStartMessage} arrives and
 * before any start handler runs: the messaging channels this agent version serves. The
 * same list also comes with {@link SessionStartAckMessage}, which is sent only after the
 * handlers returned; a runner that acts on whichever arrives first does not wait for a
 * slow handler. A runner that does not know this message ignores it. Absent on older
 * agents.
 */
export interface MessagingChannelsMessage {
  type: "messaging_channels";
  sessionId: string;
  /** Always whole: the channels of the shared channel list. */
  messagingChannels: Array<"whatsapp" | "telegram" | "instagram" | "facebook">;
}

/**
 * Child confirms {@link SessionStartMessage} was fully handled.
 *
 * Parent may gate `speech_event` / data-channel IPC until this arrives, which
 * prevents races where `session_start` async setup overlaps later messages.
 */
export interface SessionStartAckMessage {
  type: "session_start_ack";
  /** Peer/session id that completed startup inside the child. */
  sessionId: string;
  /**
   * `true` when the child runs a flow agent (`createFlowAgent`). The runner then
   * counts {@link FlowErrorMessage}s for the session. Absent on other agents and
   * on older agents; older runners ignore it.
   */
  flow?: true;
  /** The agent's declared contact access ({@link ContactAccess}). Absent: no declaration. */
  contactAccess?: ContactAccess;
  /**
   * `true` when the agent handles {@link SessionUpdateMessage}. Always sent by this
   * version; absent on older agents, which ignore the message.
   */
  sessionUpdate?: true;
  /**
   * The messaging channels this agent version serves (`whatsapp`, `telegram`,
   * `instagram`, `facebook`, ...). Always sent by this version. Absent on older agents,
   * which serve `whatsapp`, `telegram` and `instagram`: a runner that sees a channel in
   * neither case refuses the conversation instead of running a handler that takes the
   * channel for a voice session. Older runners ignore it.
   */
  messagingChannels?: Array<"whatsapp" | "telegram" | "instagram" | "facebook">;
}

/** One tool the vendor realtime model may call. */
export interface RealtimeToolSpec {
  name: string;
  description: string;
  /** JSON schema object of the tool arguments. */
  inputSchema: Record<string, unknown>;
}

/**
 * Speech-to-speech agents only. The runner runs the vendor realtime voice model;
 * the agent supplies its instructions and tools. Sent once per session, right
 * before {@link SessionStartAckMessage}, and only by a realtime agent
 * (`createRealtimeAgent`). A separate message, not an ack field: the ack stays
 * small and flag-only (like `flow`), and a runner without realtime support
 * ignores an unknown message type instead of misreading the ack.
 */
export interface RealtimeSessionConfigMessage {
  type: "realtime_session_config";
  sessionId: string;
  instructions: string;
  tools: RealtimeToolSpec[];
}

/** The realtime model called a tool. The runner forwards it; answer with {@link RealtimeToolResultMessage}. */
export interface RealtimeToolCallMessage {
  type: "realtime_tool_call";
  sessionId: string;
  /** Vendor call id; echoed back in the result. */
  callId: string;
  name: string;
  /** Tool arguments as the model wrote them: a JSON string. */
  arguments: string;
}

/** Answer to one {@link RealtimeToolCallMessage}. */
export interface RealtimeToolResultMessage {
  type: "realtime_tool_result";
  sessionId: string;
  callId: string;
  output: string;
  isError: boolean;
}

/** What happened in a realtime session, for agent hooks. */
export type RealtimeEventKind =
  | "user_transcript_final"
  | "agent_transcript_final"
  | "interrupted"
  | "agent_speaking_start"
  | "agent_speaking_end"
  | "error"
  | "closed";

/** A realtime session event, forwarded by the runner. */
export interface RealtimeEventMessage {
  type: "realtime_event";
  sessionId: string;
  kind: RealtimeEventKind;
  /** The transcript, for the two `*_transcript_final` kinds. */
  text?: string;
  /** Error code, for `error`. */
  code?: string;
  /** Error text, for `error`. */
  message?: string;
}

/**
 * A flow node error, one message per error event. Typed IPC, not an agent log
 * line, so the customer's agent-log level cannot drop it. Codes only: never a
 * message, a variable or node config.
 */
export interface FlowErrorMessage {
  type: "flow_error";
  sessionId: string;
  /** Node id (`<sub-flow>/<node>` inside a sub-flow). */
  nodeId: string;
  /** Sub-flow name when the error happened inside one. */
  flow?: string;
  code: string;
  /** `true`: a node or call-node `onError` took it. `false`: it reached the flow-wide or sub-flow `onError`, `errorSubflow` or ended the call. */
  handled: boolean;
}

/**
 * Raw JSON payload received from the browser data channel (voice-control or voicethere).
 */
export interface DataChannelMessageMessage {
  type: "data_channel_message";
  sessionId: string;
  /** UTF-8 JSON string from the browser peer. */
  payload: string;
}

/**
 * Raw binary payload from the browser data channel (`voice-control` or `voicethere-sync`).
 */
export interface DataChannelBinaryMessage {
  type: "data_channel_binary";
  sessionId: string;
  data: Buffer;
  channel?: DataChannelKind;
}

/**
 * Ask the parent to synthesize speech on the agent outbound WebRTC track.
 *
 * Handled by the runner parent, which synthesizes audio on the outbound WebRTC track.
 * TTS does **not** run inside the sandboxed child.
 */
export interface SpeakMessage {
  type: "speak";
  /** Target peer/session id (must match a prior {@link SessionStartMessage}). */
  sessionId: string;
  /** UTF-8 text passed to the parent TTS vendor. */
  text: string;
  /** When false, the caller's speech does not interrupt this utterance. Runners that predate the option ignore it and speak as usual. */
  interruptible?: boolean;
  /**
   * Correlates the utterance with {@link SpeakResultMessage.requestId}. Set by agents
   * on runners that advertise `speakControlAvailable`. Old runners ignore it.
   */
  requestId?: string;
  /**
   * Groups several speaks into one reply. Set by agents on runners that advertise
   * `speakControlAvailable`. Old runners ignore it.
   */
  turnId?: string;
  /**
   * Utterance id of the caller turn this reply answers. Set by agents on runners that
   * advertise `speakControlAvailable`. Old runners ignore it.
   */
  inReplyTo?: string;
  /** `"filler"` marks a filler phrase; absent means a reply. Old runners ignore it. */
  kind?: "filler";
  /** Which filler situation this is. Only with `kind: "filler"`. Old runners ignore it. */
  fillerKind?: "thinking" | "toolCall" | "toolWait";
  /**
   * The participant whose voice settings (vendor, voice, language) synthesize the
   * text. Only sent to runners that set `clientVoiceAvailable`. Without it the
   * runner picks the participant the reply answers.
   */
  clientId?: string;
  /**
   * Who hears the speech: `"all"` (default) or only `clientId` (`"target"`). Only
   * sent to runners that set `clientVoiceAvailable`.
   */
  audience?: "all" | "target";
}

/** Final state of one {@link SpeakMessage}. */
export type SpeakStatus = "played" | "interrupted" | "cancelled" | "failed";

/** Parent report that one speak finished, was cut, cancelled or failed. */
export interface SpeakResultMessage {
  type: "speak_result";
  sessionId: string;
  /** Matches {@link SpeakMessage.requestId}. */
  requestId: string;
  turnId?: string;
  status: SpeakStatus;
  /** Milliseconds of this utterance that reached the caller. */
  playedMs: number;
  /** Milliseconds of audio synthesized for this utterance. */
  synthesizedMs?: number;
  /**
   * Why a speak failed. Per-participant speech adds `invalid_client` (unknown
   * `clientId`), `client_left` (the target left) and `invalid_options` (bad `audience`).
   */
  errorCode?: string;
}

/** Cancel pending speech. Without ids, everything pending for the session. */
export interface SpeakCancelMessage {
  type: "speak_cancel";
  sessionId: string;
  requestId?: string;
  turnId?: string;
}

/** Turn caller barge-in on or off for the session. */
export interface BargeInControlMessage {
  type: "barge_in_control";
  sessionId: string;
  /** Correlates with {@link BargeInControlAckMessage.requestId}. */
  requestId: string;
  enabled: boolean;
}

export interface BargeInControlAckMessage {
  type: "barge_in_control_ack";
  sessionId: string;
  requestId: string;
  enabled: boolean;
  ok: boolean;
  reason?: "applied" | "unsupported";
}

/** Coarse agent activity shown by the host. */
export type AgentStateName =
  "listening" | "thinking" | "tool_call" | "speaking";

/** Agent activity report. `detail` is at most 64 characters and carries no customer content. */
export interface AgentStateMessage {
  type: "agent_state";
  sessionId: string;
  state: AgentStateName;
  detail?: string;
}

/**
 * Emitted once per barge-in that cut the agent's speech. Delivered in session order
 * before the next `user_speech_final`.
 */
export interface AgentInterruptedMessage {
  type: "agent_interrupted";
  sessionId: string;
  turnId?: string;
  inReplyTo?: string;
  /** Request id of the speak that was playing when the caller cut in. */
  cutRequestId?: string;
  /** Milliseconds of the reply that reached the caller. */
  replyPlayedMs: number;
  /** Text the caller heard. */
  playedText: string;
  /** Text the caller did not hear. */
  unplayedText: string;
  /**
   * Code points of the cut speak's played part, as the speak controller counted them.
   * Counts only the cut speak, not earlier speaks of the same turn.
   */
  cutPlayedChars?: number;
  /** `false` when `playedText` is estimated from timing. */
  playedTextExact: boolean;
  /** Speaks dropped from the queue by this barge-in. */
  cancelledRequestIds: string[];
  /** What the caller had said so far when they cut in, if known. */
  callerPartial?: string;
}

/**
 * Ask the parent to start, pause, resume, or stop conversation recording for a session.
 *
 * Recording runs in the runner parent — use {@link startRecording}, {@link pauseRecording},
 * {@link resumeRecording}, and {@link stopRecording} instead of raw `process.send`.
 */
export type RecordingControlAction = "start" | "pause" | "resume" | "stop";

export interface RecordingControlMessage {
  type: "recording_control";
  /** Target peer/session id (must match a prior {@link SessionStartMessage}). */
  sessionId: string;
  action: RecordingControlAction;
  /** Correlates with {@link RecordingControlAckMessage.requestId}. */
  requestId: string;
}

/** Runner acknowledgement for a {@link RecordingControlMessage}. */
export interface RecordingControlAckMessage {
  type: "recording_control_ack";
  sessionId: string;
  action: RecordingControlAction;
  requestId: string;
  ok: boolean;
  reason?:
    | "applied"
    | "disabled"
    | "unsupported"
    | "stopped"
    | "local_mock"
    | "timeout"
    | string;
}

/** Result returned by {@link startRecording} and related helpers. */
export type RecordingControlResult = {
  ok: boolean;
  reason?: string;
  requestId: string;
};

/** What a {@link TelephonyControlMessage} asks the runner to do. */
export type TelephonyControlAction = "send_dtmf" | "hold" | "resume" | "dial";

/**
 * Ask the runner to act on one phone participant. Use {@link sendDtmf},
 * {@link holdClient} and {@link resumeClient} instead of raw `process.send`.
 * Only sent when {@link SessionStartMessage.telephonyAvailable} is `true`.
 */
export interface TelephonyControlMessage {
  type: "telephony_control";
  sessionId: string;
  action: TelephonyControlAction;
  /** The phone participant the action applies to (resolved by the agent). Absent for `dial`, which creates a new participant. */
  clientId?: string;
  /** `send_dtmf` only: `0-9*#A-D` and `,` (500 ms pause), at most 32. */
  digits?: string;
  /** `send_dtmf` only: tone length per digit. */
  durationMs?: number;
  /** `send_dtmf` only: silence between digits. */
  gapMs?: number;
  /** `dial` only: the callee as a `+E.164` number. */
  to?: string;
  /** `dial` only: how long the callee may ring, 5000 to 60000 ms. */
  timeoutMs?: number;
  /** Correlates with {@link TelephonyControlAckMessage.requestId}. */
  requestId: string;
}

/** Runner acknowledgement for a {@link TelephonyControlMessage}. */
export interface TelephonyControlAckMessage {
  type: "telephony_control_ack";
  sessionId: string;
  action: TelephonyControlAction;
  requestId: string;
  /**
   * `send_dtmf`: `sent | invalid_digits | invalid_client | not_phone | unsupported`.
   * `hold` / `resume`: `ok | not_phone | invalid_client | unsupported`.
   * `dial`: `answered | busy | no_answer | rejected | not_allowed | failed | unsupported | session_ended | timeout`.
   */
  result: string;
  /** `dial` only: the id of the new phone client, set when the call was answered. */
  clientId?: string;
  /** `dial` only: why the call failed (`result` is `failed`). */
  reason?: string;
}

/** Result of {@link sendDtmf}. */
export type SendDtmfResult =
  | "sent"
  | "invalid_digits"
  | "invalid_client"
  | "not_phone"
  | "invalid_options"
  | "unsupported"
  | "session_ended"
  | "client_left"
  | "timeout";

/** Result of {@link dialClient}. */
export type DialClientResult =
  | "answered"
  | "busy"
  | "no_answer"
  | "rejected"
  | "not_allowed"
  | "failed"
  | "unsupported"
  | "invalid_options"
  | "session_ended"
  | "timeout";

/** What {@link dialClient} resolves with. */
export interface DialClientOutcome {
  result: DialClientResult;
  /** The new phone client, when `result` is `answered`. */
  clientId?: string;
  /** Why the call failed, when `result` is `failed`. */
  reason?: string;
}

/** Result of {@link holdClient} and {@link resumeClient}. */
export type HoldClientResult =
  | "ok"
  | "not_phone"
  | "invalid_client"
  | "unsupported"
  | "session_ended"
  | "client_left"
  | "timeout";

/**
 * Another participant joined a live session. `session_start` is sent once per
 * session with the first client; every later participant arrives as `client_join`,
 * always after `session_start` on the same channel (earlier ones are dropped).
 * A join of an already known `clientId` only refreshes the agent's record.
 */
export interface ClientJoinMessage {
  type: "client_join";
  sessionId: string;
  client: ClientInfo;
}

/**
 * A participant left a session that continues. The last client never gets one:
 * it leaves through `session_end`, which ends the session.
 */
export interface ClientLeaveMessage {
  type: "client_leave";
  sessionId: string;
  clientId: string;
  reason?: string;
}

/** A DTMF digit the runner received from a phone participant. */
export interface DtmfMessage {
  type: "dtmf";
  sessionId: string;
  clientId: string;
  /** One of `0-9*#A-D`. */
  digit: string;
}

/** State of a phone participant's call leg. */
export type ClientCallState =
  "ringing" | "answered" | "busy" | "no_answer" | "failed" | "ended";

/** A phone participant's call leg changed state. */
export interface ClientStateChangeMessage {
  type: "client_state_change";
  sessionId: string;
  clientId: string;
  state: ClientCallState;
}

/**
 * Ask the parent to enable or disable conversation history storage for a session.
 *
 * Use {@link setConversationHistoryEnabled}, {@link enableConversationHistory}, or
 * {@link disableConversationHistory} instead of raw `process.send`.
 */
export interface ConversationHistoryControlMessage {
  type: "conversation_history_control";
  /** Target peer/session id (must match a prior {@link SessionStartMessage}). */
  sessionId: string;
  enabled: boolean;
  /** Correlates with {@link ConversationHistoryControlAckMessage.requestId}. */
  requestId: string;
}

/** Runner acknowledgement for a {@link ConversationHistoryControlMessage}. */
export interface ConversationHistoryControlAckMessage {
  type: "conversation_history_control_ack";
  sessionId: string;
  enabled: boolean;
  requestId: string;
  ok: boolean;
  reason?:
    "applied" | "disabled" | "unsupported" | "local_mock" | "timeout" | string;
}

/** Result returned by {@link setConversationHistoryEnabled} and related helpers. */
export type ConversationHistoryControlResult = {
  ok: boolean;
  reason?: string;
  requestId: string;
};

/**
 * The end user of a session, as the runner knows it. `verified` is set by the
 * platform only; the agent never chooses the id.
 */
export interface EndUserInfo {
  id: string;
  verified: boolean;
  attributes?: Record<string, unknown>;
  sessionContext?: Record<string, unknown>;
}

/** Kind of a contact identity. Other strings are allowed for kinds added later. */
export type ContactIdentityKind =
  | "external"
  | "whatsapp"
  | "telegram"
  | "instagram"
  | "facebook"
  | "phone"
  | (string & {});

/** One identity (external id, WhatsApp, Telegram, Instagram, Facebook or phone number, ...) of a {@link ContactInfo}. */
export interface ContactIdentity {
  kind: ContactIdentityKind;
  value: string;
  verified: boolean;
}

/**
 * The contact of a session: one person across voice, web, WhatsApp, Telegram, Instagram and Facebook.
 * Set by the platform only; the agent never chooses the id. Identity values follow
 * the project's number-sharing setting (WhatsApp numbers are masked to the last
 * 4 digits unless it is on). Treat all fields as personal data.
 */
export interface ContactInfo {
  id: string;
  displayName?: string;
  attributes: Record<string, unknown>;
  identities: ContactIdentity[];
}

/**
 * What agent code declares it needs from the contact. The runtime serves only the
 * intersection with the project's settings: code narrows, never widens.
 */
export interface ContactAccess {
  /** `false`: no `ctx.contact`. Default: whatever the project allows. */
  profile?: boolean;
  /** `false`: `getContactHistory` returns `reason: "disabled"`. Default: whatever the project allows. */
  history?: boolean;
  /** Only these attribute keys are exposed on `ctx.contact.attributes`. Default: all the project allows. */
  attributes?: string[];
}

/** A phone number as the carrier presented it, with the optional display name. */
export interface CallParty {
  number: string;
  displayName?: string;
}

/**
 * SIP call metadata of a session, as the runner read it at session start.
 * Phone numbers and headers are caller PII: never log them.
 */
export interface CallInfo {
  callId: string;
  direction: "inbound" | "outbound";
  from: CallParty;
  to: CallParty;
  diversion?: string;
  assertedIdentity?: string;
  /** Only the headers the trunk lists for passthrough. */
  headers: Record<string, string>;
}

/** How a voice session is carried: a browser/SDK client (`webrtc`) or a phone call (`sip`). */
export type SessionTransport = "webrtc" | "sip";

/**
 * The channel of a session as `ctx.channel` reports it: the transport of a voice
 * session (`webrtc` or `sip`), or the messaging channel (`whatsapp`, `telegram`, `instagram`, `facebook`).
 */
export type SessionChannel =
  SessionTransport | "whatsapp" | "telegram" | "instagram" | "facebook";

/**
 * One side (listening or speaking) of a participant's voice. `provider` is the
 * public vendor id (`voicethere`, `openai`, `deepgram`, ...).
 */
export interface VoiceSide {
  provider: string;
  model?: string;
  /** Voice id. Speaking side only. */
  voice?: string;
  /** ISO 639-1 code this side works in. */
  language?: string;
}

/** The listening (`stt`) and speaking (`tts`) settings of one participant. */
export interface ClientVoice {
  stt: VoiceSide;
  tts: VoiceSide;
}

/** The participant that started or left a session. `kind` is set by the platform. */
export interface ClientInfo {
  clientId: string;
  kind: "browser" | "phone";
  /** Present for a phone leg. */
  call?: CallInfo;
  /**
   * This participant's current STT and TTS settings. Sent by runners that set
   * {@link SessionStartMessage.clientVoiceAvailable}; absent on older runners.
   */
  voice?: ClientVoice;
}

/** Runner tells the child that a session now has a verified end user (login mid-call). */
export interface UserIdentifiedMessage {
  type: "user_identified";
  sessionId: string;
  endUser: EndUserInfo;
  /**
   * The contact resolved for the identified user. Absent: the session's existing
   * contact stays as it is. `null`: the identified user has no contact, so the
   * session's contact is cleared.
   */
  contact?: ContactInfo | null;
}

/**
 * Runner changes the values of a running session without restarting it: handlers
 * that are running keep going and `onSessionStart` does not run again. An absent
 * field means unchanged. Sent only to agents whose {@link SessionStartAckMessage}
 * has `sessionUpdate: true`. A verified login mid-call is
 * {@link UserIdentifiedMessage} instead.
 */
export interface SessionUpdateMessage {
  type: "session_update";
  sessionId: string;
  /** Replaces the session's customer context (`env.AGENT_CUSTOMER_CONTEXT`). */
  customerContext?: Record<string, unknown>;
  /** The session's end user. An unverified user never replaces a verified one. */
  endUser?: EndUserInfo;
  /** The session's contact. `null` clears it. */
  contact?: ContactInfo | null;
}

/**
 * Ask the runner for earlier conversations of the session's verified end user.
 * Carries no user id: the runner uses the user it stored for `sessionId`.
 * Use {@link getUserHistory} instead of raw `process.send`.
 */
export interface UserHistoryRequestMessage {
  type: "user_history_request";
  requestId: string;
  sessionId: string;
  limit: number;
  maxTurnsPerConversation: number;
}

/** One earlier conversation of the end user. */
export interface UserHistoryConversation {
  sessionStartedAt: string;
  turns: Array<{ role: "user" | "agent"; text: string; at: string }>;
}

/** Runner answer to a {@link UserHistoryRequestMessage}. */
export interface UserHistoryResponseMessage {
  type: "user_history_response";
  requestId: string;
  ok: boolean;
  reason?: "unverified" | "disabled" | string;
  conversations: UserHistoryConversation[];
}

/** Channel of a {@link ContactHistoryEntry}. `voice` is SIP / WebRTC voice, `web` is web chat. */
export type ContactHistoryChannel =
  "voice" | "web" | "whatsapp" | "telegram" | "instagram" | "facebook";

/**
 * Ask the runner for earlier interactions of the session's contact across every
 * project of the contact store. Carries no contact id and no store id: the runner
 * uses the contact it stored for `sessionId`. The current session is excluded.
 * Use {@link getContactHistory} instead of raw `process.send`.
 */
export interface ContactHistoryRequestMessage {
  type: "contact_history_request";
  requestId: string;
  sessionId: string;
  /** Timeline entries to return. The runner clamps it to 1-20. */
  limit: number;
  /** Turns per entry (the last ones). The runner clamps it to 1-200. */
  maxTurns: number;
  /** Only these channels. Absent: all. */
  channels?: ContactHistoryChannel[];
}

/** One earlier voice session or messaging/web conversation of the contact. */
export interface ContactHistoryEntry {
  channel: ContactHistoryChannel;
  projectId: string;
  startedAt: string;
  endedAt?: string;
  turns: Array<{ role: "user" | "agent"; text: string; at: string }>;
}

/** Runner answer to a {@link ContactHistoryRequestMessage}. Entries are newest first. */
export interface ContactHistoryResponseMessage {
  type: "contact_history_response";
  requestId: string;
  ok: boolean;
  reason?: "no_contact" | "disabled" | "unavailable" | string;
  entries: ContactHistoryEntry[];
}

/** Identity kinds an agent may propose with {@link ContactLinkProposalMessage}. */
export const CONTACT_LINK_PROPOSAL_KINDS = [
  "external",
  "whatsapp",
  "telegram",
  "instagram",
  "facebook",
] as const;
/** Kind of a proposed identity. */
export type ContactLinkProposalKind =
  (typeof CONTACT_LINK_PROPOSAL_KINDS)[number];
/** Longest proposed identity value (after trimming), the same cap as the contacts API. */
export const CONTACT_LINK_PROPOSAL_MAX_VALUE = 256;
/** Longest proposal reason (after trimming). */
export const CONTACT_LINK_PROPOSAL_MAX_REASON = 500;

/**
 * Propose that an identity belongs to the session's contact. It never links: the
 * runner stores a pending suggestion the customer accepts or rejects. Carries no
 * contact id: the runner uses the contact it holds for `sessionId`.
 * Use {@link proposeContactLink} instead of raw `process.send`.
 */
export interface ContactLinkProposalMessage {
  type: "contact_link_proposal";
  requestId: string;
  sessionId: string;
  kind: ContactLinkProposalKind;
  value: string;
  reason: string;
}

/** Runner answer to a {@link ContactLinkProposalMessage}. */
export interface ContactLinkProposalAckMessage {
  type: "contact_link_proposal_ack";
  requestId: string;
  ok: boolean;
  reason?: "no_contact" | "rate_limited" | "invalid" | "unavailable" | string;
}

/**
 * Ask the runner parent to fetch and play an audio clip to one or more voice clients.
 *
 * Media fetch and decode run in the runner parent — the sandboxed child sends IPC only.
 * Use {@link play} instead of raw `process.send`.
 */
export interface PlayMessage {
  type: "play";
  /** Correlates with {@link PlayAckMessage.requestId}. */
  requestId: string;
  /** HTTPS URL the parent fetches (required unless {@link bytes} is set). */
  url: string;
  /**
   * Target orchestrator session ids. Omitted or empty means all connected voice clients
   * (parent interprets).
   */
  sessionIds?: string[];
  /** Optional output gain hint (parent clamps/validates). */
  volume?: number;
  /** Optional small inline clip as base64 (capped in {@link play}). */
  bytes?: string;
  /** Named stereo placement for the clip (mutually exclusive with {@link pose}). */
  placement?: MixPlacement;
  /** World pose for clip panning when positional mixing is on (mutually exclusive with {@link placement}). */
  pose?: MixPose;
}

/** Ask the runner parent for the current status of a play job. */
export interface PlayStatusMessage {
  type: "play_status";
  requestId: string;
  playId: string;
}

/** Ask the runner parent to stop an in-flight or queued play job. */
export interface PlayStopMessage {
  type: "play_stop";
  requestId: string;
  playId: string;
}

/** Ask the runner parent to update the world pose of a playing clip. */
export interface PlayPoseMessage {
  type: "play_pose";
  requestId: string;
  playId: string;
  pose: MixPose;
}

/** Runner acknowledgement for a {@link PlayMessage}. */
export interface PlayAckMessage {
  type: "play_ack";
  requestId: string;
  ok: boolean;
  playId?: string;
  reason?:
    | "applied"
    | "unsupported"
    | "data_only"
    | "unknown_session"
    | "fetch_failed"
    | "decode_failed"
    | "invalid_payload"
    | "local_mock"
    | "timeout"
    | string;
}

/** Lifecycle state for a clip play job (native ClipPlayer snapshot). */
export type PlayStatusState =
  "buffering" | "playing" | "stopped" | "ended" | "error";

/** Runner acknowledgement for a {@link PlayStatusMessage}. */
export interface PlayStatusAckMessage {
  type: "play_status_ack";
  requestId: string;
  ok: boolean;
  playId: string;
  status?: PlayStatusState;
  reason?:
    | "applied"
    | "unsupported"
    | "unknown_play"
    | "local_mock"
    | "timeout"
    | string;
}

/** Runner acknowledgement for a {@link PlayStopMessage}. */
export interface PlayStopAckMessage {
  type: "play_stop_ack";
  requestId: string;
  ok: boolean;
  playId: string;
  reason?:
    | "applied"
    | "unsupported"
    | "unknown_play"
    | "local_mock"
    | "timeout"
    | string;
}

/** Runner acknowledgement for a {@link PlayPoseMessage}. */
export interface PlayPoseAckMessage {
  type: "play_pose_ack";
  requestId: string;
  ok: boolean;
  playId: string;
  reason?:
    | "applied"
    | "unsupported"
    | "not_found"
    | "invalid_payload"
    | "local_mock"
    | "timeout"
    | string;
}

/** Result returned by {@link play}. */
export type PlayResult = {
  ok: boolean;
  playId?: string;
  reason?: string;
  requestId: string;
};

/** Result returned by {@link getPlay}. */
export type GetPlayResult = {
  ok: boolean;
  playId: string;
  status?: PlayStatusState;
  reason?: string;
  requestId: string;
};

/** Result returned by {@link stopPlay}. */
export type StopPlayResult = {
  ok: boolean;
  playId: string;
  reason?: string;
  requestId: string;
};

/** Result returned by {@link setPlayPose}. */
export type PlayPoseResult = {
  ok: boolean;
  playId: string;
  reason?: string;
  requestId: string;
};

/** Named stereo placement when positional mixing is off (and for TTS panning). */
export type MixPlacement =
  "center" | "left" | "right" | "front" | "behind" | "below" | "above";

/** 6DOF pose for positional mixing (world position + unit quaternion). */
export interface MixPose {
  position: { x: number; y: number; z: number };
  orientation: { x: number; y: number; z: number; w: number };
}

export type MixControlAction =
  | "create_group"
  | "add_client"
  | "remove_client"
  | "set_pose"
  | "set_positional"
  | "set_default_placement"
  | "set_tts_placement"
  | "set_tts_pose"
  | "clear_tts_pose"
  | "set_global_mute"
  | "set_listener_mute"
  | "get_status";

/** Client pose snapshot in mix status (same shape as {@link MixPose}). */
export type ClientPose = MixPose;

/** Per-client mix mute/pose/group snapshot from the runner SessionPod. */
export type ClientMixStatus = {
  clientId: string;
  globallyMuted: boolean;
  sttEnabled: boolean;
  pose: ClientPose | null;
  ttsPose: ClientPose | null;
  mutedBy: string[];
  groupId: string | null;
};

/**
 * Ask the runner parent to change mix groups, poses, or placement settings.
 *
 * Mix runs in the runner parent — use {@link createMixGroup}, {@link setClientPose},
 * and related helpers instead of raw `process.send`. Requires Voice+Data
 * ({@link SessionStartMessage.mixAvailable}).
 */
export interface MixControlMessage {
  type: "mix_control";
  action: MixControlAction;
  /** Correlates with {@link MixControlAckMessage.requestId}. */
  requestId: string;
  groupId?: string;
  /** Peer/session ids (orchestrator session id). */
  clientIds?: string[];
  /** Single peer/session id for add/remove/pose/mute/status actions. */
  clientId?: string;
  /** Listener peer id for {@link set_listener_mute}. */
  listenerId?: string;
  /** Global or listener mute target state. */
  muted?: boolean;
  /** When muting globally, keep STT on for this client. */
  sttEnabled?: boolean;
  pose?: MixPose;
  enabled?: boolean;
  placement?: MixPlacement;
}

/** Runner acknowledgement for a {@link MixControlMessage}. */
export interface MixControlAckMessage {
  type: "mix_control_ack";
  action: MixControlAction;
  requestId: string;
  ok: boolean;
  reason?: "applied" | "unsupported" | "local_mock" | "timeout" | string;
  /** Populated on successful {@link get_status} acks. */
  statuses?: ClientMixStatus[];
}

/** Result returned by mix control helpers. */
export type MixControlResult = {
  ok: boolean;
  reason?: string;
  requestId: string;
  statuses?: ClientMixStatus[];
};

/**
 * Ask the runner parent to enable or disable STT for one client or all clients.
 *
 * `clientId` omitted targets every connected client. `clientId` is the same id as
 * {@link SessionContext.sessionId} (orchestrator/browser peer id).
 */
export interface SttControlMessage {
  type: "stt_control";
  requestId: string;
  enabled: boolean;
  /** When set, only this peer/session is affected. */
  clientId?: string;
  /**
   * Optional scope hint for the runner (same id as `clientId` when targeting one peer).
   * Omitted when toggling all clients.
   */
  sessionId?: string;
}

/** Runner acknowledgement for a {@link SttControlMessage}. */
export interface SttControlAckMessage {
  type: "stt_control_ack";
  requestId: string;
  ok: boolean;
  reason?: "applied" | "unsupported" | "local_mock" | "timeout" | string;
}

/** Result returned by {@link setSttEnabled}. */
export type SttControlResult = {
  ok: boolean;
  reason?: string;
  requestId: string;
};

/** Which side of a live session {@link setVoiceLanguage} changes. */
export type VoiceControlScope = "stt" | "tts" | "both";

/**
 * Why a voice switch failed. The runtime may add reasons, so any string is
 * accepted.
 */
export type VoiceSwitchFailureReason =
  | "invalid_request"
  | "invalid_scope"
  | "missing_provider"
  | "conflicting_fields"
  | "scope_mismatch"
  | "unsupported_field"
  | "unknown_vendor"
  | "unsupported_vendor"
  | "nothing_to_apply"
  | "unknown_stt"
  | "unknown_voice"
  | "missing_credentials"
  | "invalid_language"
  | "language_unavailable"
  | "unavailable"
  | "timeout"
  | (string & {});

/**
 * Vendor selection for a mid-conversation STT or TTS switch.
 *
 * `provider` is `voicethere` (the built-in VoiceThere speech) or a cloud id.
 * STT providers: `voicethere`, `openai`, `deepgram`, `assemblyai`, `google`,
 * `elevenlabs`, `fishaudio`, `groq`, `azure`, `aws`. TTS providers:
 * `voicethere`, `openai`, `elevenlabs`, `cartesia`, `fishaudio`, `google`,
 * `deepgram`, `groq`, `azure`, `aws`. `local-sherpa` and `cluster-sherpa` are
 * deprecated aliases of `voicethere`.
 *
 * An omitted `model`, `voice` or `language` means that vendor's default for
 * `vendor.language ?? language ?? the session's current language`. Do not put
 * API keys here: the runtime reads project secrets.
 */
export interface VoiceVendorSelection {
  provider: string;
  /**
   * Model id. For `voicethere` STT it is a catalog id (`en`, `en-small`); for
   * `voicethere` TTS it is a voice catalog id (`en-lessac`).
   */
  model?: string;
  /** Voice id. TTS only. For `voicethere` it is a voice catalog id (`en-lessac`). */
  voice?: string;
  /**
   * Language code for the vendor. On `ttsVendor` it applies only to the
   * `voicethere` provider; pick a cloud voice with `voice` instead.
   */
  language?: string;
}

/**
 * Ask the runner to change STT, TTS, or both for one live session.
 * Spoken-language detection does not do this by itself.
 *
 * `sttVendor` and `ttsVendor` replace that side's provider and carry the model
 * and voice. The top-level `voice` and `stt` are deprecated catalog ids
 * (`en-lessac`, `en-small`); they still work when the matching vendor object
 * is not set.
 */
export interface VoiceLanguageControlMessage {
  type: "voice_language_control";
  requestId: string;
  sessionId: string;
  /** ISO 639-1 code, for example `de`. Omit for a vendor-only change. */
  language?: string;
  /** `stt` keeps the current voice. `tts` keeps the current STT model. */
  scope?: VoiceControlScope;
  /** TTS catalog id. Omit on a TTS switch to use `language` when that id exists. */
  voice?: string;
  /**
   * STT catalog id. Omit on an STT or both switch to use `language` when that
   * id exists. A missing language-default id skips STT when `scope` is `both`.
   */
  stt?: string;
  sttVendor?: VoiceVendorSelection;
  ttsVendor?: VoiceVendorSelection;
  /**
   * Apply the change to this participant only. Without it, every current
   * participant changes and the values become the session default that later
   * joiners inherit. Only sent to runners that set `clientVoiceAvailable`.
   */
  clientId?: string;
}

/** Runner acknowledgement for a {@link VoiceLanguageControlMessage}. */
export interface VoiceLanguageControlAckMessage {
  type: "voice_language_control_ack";
  requestId: string;
  sessionId: string;
  ok: boolean;
  reason?: VoiceSwitchFailureReason;
  /** Human-readable explanation of a failure: what to change. Field names and provider ids only. */
  message?: string;
  language?: string;
  voice?: string;
  stt?: string;
  scope?: VoiceControlScope;
  /** Public vendor id that listening uses after this call (`deepgram`, `voicethere`). */
  sttProvider?: string;
  /** Public vendor id that the speaking voice uses after this call. */
  ttsProvider?: string;
  /** The participant the change applied to, when the request carried a `clientId`. */
  clientId?: string;
}

/**
 * Ask the runner to warm up the pools for a language without switching.
 * `options` has the same shape as {@link VoiceLanguageControlMessage} minus the ids.
 */
export interface VoiceLanguagePrepareMessage {
  type: "voice_language_prepare";
  sessionId: string;
  requestId: string;
  options: Omit<
    VoiceLanguageControlMessage,
    "type" | "requestId" | "sessionId"
  >;
}

/** Runner answer to a {@link VoiceLanguagePrepareMessage}. */
export interface VoiceLanguagePrepareResultMessage {
  type: "voice_language_prepare_result";
  sessionId: string;
  requestId: string;
  ok: boolean;
  ready: boolean;
  reason: string;
  /** Human-readable explanation of a failure: what to change. Field names and provider ids only. */
  message?: string;
  language?: string;
}

/** Ask the runner to replay the caller's last utterance through the current STT. */
export interface VoiceReplayLastMessage {
  type: "voice_replay_last";
  sessionId: string;
  requestId: string;
}

/** Runner answer to a {@link VoiceReplayLastMessage}. */
export interface VoiceReplayLastResultMessage {
  type: "voice_replay_last_result";
  sessionId: string;
  requestId: string;
  ok: boolean;
  reason: string;
}

/** Result returned by {@link prepareVoiceLanguage}. */
export type VoiceLanguagePrepareResult = {
  ok: boolean;
  ready: boolean;
  reason: string;
  /** Human-readable explanation of a failure: what to change. Field names and provider ids only. */
  message?: string;
  language?: string;
};

/** Result returned by {@link replayLastUtterance}. */
export type VoiceReplayResult = { ok: boolean; reason: string };

/** How the project wants the wait message played during a language switch. */
export type VoiceLanguageWaitMessageMode =
  "end_of_utterance" | "immediate" | "off";

/** Language-switch settings the runner sends with `session_start`. */
export interface VoiceLanguageSwitchSettings {
  /** Runner values: `end_of_utterance`, `immediate`, `off`. */
  waitMessageMode: VoiceLanguageWaitMessageMode | (string & {});
  /** Skip the wait message when the new language is already ready. */
  waitMessageSkipWhenReady: boolean;
  /** Wait message per ISO 639-1 code, spoken in the language being left. */
  waitMessages: Record<string, string>;
  /** Minimum time from detection before a ready message is worth playing. */
  readyMessageMinMs: number;
  /** Ready message per ISO 639-1 code, spoken in the new voice. */
  readyMessages: Record<string, string>;
}

/** Result returned by {@link setVoiceLanguage}. */
export type VoiceLanguageResult = {
  ok: boolean;
  reason?: VoiceSwitchFailureReason;
  /** Human-readable explanation of a failure: what to change. Field names and provider ids only. */
  message?: string;
  requestId: string;
  language?: string;
  voice?: string;
  stt?: string;
  scope?: VoiceControlScope;
  sttProvider?: string;
  ttsProvider?: string;
};

/**
 * Caller speaker gate mode. `disabled`: every final reaches the agent and carries
 * no speaker fields. `auto`: only the enrolled caller's finals reach the agent;
 * a bystander's utterance arrives as `user_speech_ignored`. `manual`: every final
 * reaches the agent with a `speaker` verdict and the agent decides.
 */
export type SpeakerGateMode = "disabled" | "auto" | "manual";

/**
 * Who may interrupt the agent's speech in `auto` and `manual`. `caller_only`: a
 * bystander cannot (an `unknown` verdict fails open). `anyone`: barge-in ignores
 * the verdict.
 */
export type SpeakerGateBargeInPolicy = "caller_only" | "anyone";

/** Verdict on `user_speech_final.speaker` in `manual` mode. */
export type SpeakerVerdict = "caller" | "other" | "unknown";

/** Speaker gate state advertised in {@link SessionStartMessage.speakerGate}. */
export type SpeakerGateInfo = {
  available: boolean;
  mode?: SpeakerGateMode;
  bargeIn?: SpeakerGateBargeInPolicy;
};

/** Ask the runner to change the speaker gate of one live session. Applies from the next utterance. */
export interface SetSpeakerGateMessage {
  type: "setSpeakerGate";
  requestId: string;
  sessionId: string;
  mode?: SpeakerGateMode;
  bargeIn?: SpeakerGateBargeInPolicy;
}

/** Runner answer to a {@link SetSpeakerGateMessage}. */
export type SetSpeakerGateResultMessage =
  | {
      type: "setSpeakerGateResult";
      requestId: string;
      sessionId?: string;
      ok: true;
      mode: SpeakerGateMode;
      bargeIn: SpeakerGateBargeInPolicy;
    }
  | {
      type: "setSpeakerGateResult";
      requestId: string;
      sessionId?: string;
      ok: false;
      reason: "not_available" | "invalid";
    };

/**
 * The runner changed the effective speaker gate mode of a live session without
 * being asked, so the cached mode returned by {@link getSpeakerGate} follows it.
 * Sent once, when a speaker model fails to load and the gate falls back to
 * `disabled`.
 */
export interface SpeakerGateStateMessage {
  type: "speaker_gate_state";
  sessionId: string;
  mode: SpeakerGateMode;
  bargeIn?: SpeakerGateBargeInPolicy;
  reason: "speaker_model_load_failed";
}

/** Ask the runner to forget the enrolled caller; the next utterance enrolls again. */
export interface ResetSpeakerEnrollmentMessage {
  type: "resetSpeakerEnrollment";
  requestId: string;
  sessionId: string;
}

/** Runner answer to a {@link ResetSpeakerEnrollmentMessage}. */
export type ResetSpeakerEnrollmentResultMessage =
  | {
      type: "resetSpeakerEnrollmentResult";
      requestId: string;
      sessionId?: string;
      ok: true;
    }
  | {
      type: "resetSpeakerEnrollmentResult";
      requestId: string;
      sessionId?: string;
      ok: false;
      reason: "not_available";
    };

/** Result returned by {@link setSpeakerGate}. */
export type SetSpeakerGateResult =
  | { ok: true; mode: SpeakerGateMode; bargeIn: SpeakerGateBargeInPolicy }
  | {
      ok: false;
      reason: "not_available" | "invalid" | "timeout" | "session_ended";
    };

/** Result returned by {@link resetSpeakerEnrollment}. */
export type ResetSpeakerEnrollmentResult = {
  ok: boolean;
  reason?: "not_available" | "timeout" | "session_ended";
};

/**
 * The runner dropped an utterance because the speaker gate (`auto` mode) judged
 * it not to be the enrolled caller. Carries no text. Sent as a
 * {@link SpeechEventMessage} with `event.type === "user_speech_ignored"`.
 */
export interface UserSpeechIgnoredEvent {
  type: "user_speech_ignored";
  utteranceId: string;
  reason: "speaker_mismatch";
}

/**
 * The runner split one utterance in two because the speaker changed without a
 * pause, from the caller to someone else or from someone else to the caller.
 * Carries no text. Sent as a {@link SpeechEventMessage} with
 * `event.type === "user_utterance_split"`.
 */
export interface UserUtteranceSplitEvent {
  type: "user_utterance_split";
  /** Id of the utterance that ends at the split. */
  fromUtteranceId: string;
  /** Id of the utterance that starts at the split. */
  toUtteranceId: string;
  /** Milliseconds into the audio of `fromUtteranceId` where the speaker changed. */
  splitAtMs?: number;
  /** Speaker label before the split: `caller` or `other`. */
  from?: SpeakerVerdict;
  /** Speaker label after the split: `other` or `caller`. */
  to?: SpeakerVerdict;
}

/** Why a final was cut short by a speaker split (`reason` on `user_speech_final`). */
export type UserSpeechFinalReason =
  "speaker_split" | "speaker_split_redecode_timeout";

/** Thrown by mix group helpers when {@link SessionStartMessage.mixAvailable} is not `true`. */
export const MIX_REQUIRES_VOICE_PLUS_DATA =
  "Mix APIs require sessionMode 'voice+data' (voice tracks and a sync data channel)";

/** Thrown by TTS pose helpers when {@link SessionStartMessage.ttsPoseAvailable} is not `true`. */
export const TTS_POSE_REQUIRES_VOICE =
  "TTS pose APIs require voice or voice+data (not data-only)";

/** Log severity forwarded to the runner parent process. */
export type AgentLogLevel = "debug" | "info" | "warn" | "error";

/**
 * Structured log line forwarded to runner stdout / Winston.
 *
 * Use {@link agentLog} instead of calling `process.send` directly.
 */
export interface AgentLogMessage {
  type: "log";
  level: AgentLogLevel;
  message: string;
  /** Optional structured key/value context (serialized size capped by {@link agentLog}). */
  fields?: Record<string, unknown>;
  /** Orchestrator session id when the log originates from a session handler. */
  sessionId?: string;
  /** Milliseconds since epoch when the child emitted the log. */
  ts?: number;
}

/**
 * Unhandled exception or rejected promise in customer agent code.
 *
 * The parent may play crash TTS and treat the child as failed. Prefer try/catch in
 * handlers; use this only for fatal reporting.
 */
export interface AgentErrorMessage {
  type: "agent_error";
  /** Peer/session id active when the error occurred. */
  sessionId: string;
  /** Human-readable error summary (no stack traces required). */
  message: string;
  /** Optional stack trace from handler throw. */
  stack?: string;
}

/**
 * A Node process warning raised in the customer child (deprecations, experimental
 * flags, listener leaks, `process.emitWarning`).
 *
 * Sent by the `--require` preload `warning-forwarder.cjs`. The child runs with
 * `--no-warnings`, so warnings never reach stderr or customer agent logs; the parent
 * decides where they go.
 */
export interface NodeWarningMessage {
  type: "node_warning";
  /** Warning class name, e.g. `DeprecationWarning`. */
  name: string;
  /** Node warning code, e.g. `DEP0005`, when set. */
  code?: string;
  /** Warning text, truncated to 2048 characters. */
  message: string;
  /** Length of the full, untruncated message. */
  messageLength: number;
  /** Stack, truncated to 4096 characters. */
  stack?: string;
}

/**
 * Send a JSON-serializable payload to the browser peer over the WebRTC data channel.
 */
export interface SendToClientMessage {
  type: "send_to_client";
  sessionId: string;
  payload: unknown;
}

/**
 * Ask the runner to store a text-only agent transcript row for a chat reply (no TTS,
 * no audio). Only sent when the runner advertises `chatReplyRecordAvailable`.
 */
export interface RecordReplyMessage {
  type: "record_reply";
  sessionId: string;
  text: string;
  /** The turn's id; stored on the agent row. */
  turnId?: string;
}

/** Send raw bytes to the browser peer over a WebRTC data channel. */
export interface SendBinaryToClientMessage {
  type: "send_binary_to_client";
  sessionId: string;
  data: Buffer;
  channel?: DataChannelKind;
}

/**
 * Inbound HTTP webhook forwarded from the edge — process-wide, not tied to a session.
 *
 * Delivered to {@link AgentHandlers.onWebhook} on every child in the runner process
 * (not session-queued). {@link WebhookMessage.body} is the exact inbound bytes — verify
 * HMAC/signatures on `body` before `JSON.parse` in customer code.
 */
export interface WebhookMessage {
  type: "webhook";
  /** Edge-generated id for idempotency. */
  eventId: string;
  projectId: string;
  method: string;
  path: string;
  /** All inbound request headers (string values). */
  headers: Record<string, string>;
  /** Exact inbound body bytes — do not parse in the SDK before the customer handler. */
  body: Buffer;
  contentType: string | null;
  receivedAt: string;
  /**
   * Orchestrator session ids registered on this child when the runner forwarded
   * the webhook. Prefer over in-child `connectedSessions` when present (runner
   * is source of truth for live sessions). Absent on older runners.
   */
  sessionIds?: string[];
}

/** Child reports onWebhook completion latency (process-wide, not session-scoped). */
export interface WebhookHandledMessage {
  type: "webhook_handled";
  projectId: string;
  eventId: string;
  durationMs: number;
}

/**
 * Idle timeout fired — run {@link AgentHandlers.onIdleTimeout} before disconnect.
 */
export interface IdleTimeoutMessage {
  type: "idle_timeout";
  sessionId: string;
  /** Wall-clock grace for the customer callback (default 30000). */
  maxGraceMs: number;
}

/**
 * Customer callback finished (or failed) after {@link IdleTimeoutMessage}.
 */
export interface IdleTimeoutDoneMessage {
  type: "idle_timeout_done";
  sessionId: string;
  /** Set when the customer hook threw or rejected. */
  error?: string;
}

/** Session time limit state as the runner reports it. */
export interface SessionTimeLimitState {
  enabled: boolean;
  limitMinutes: number;
  elapsedMs: number;
  /** `null` when the limit is disabled or `limitMinutes` is 0; never negative. */
  remainingMs: number | null;
  customReason: boolean;
}

/** Errors the runner can return for a time limit control request. */
export type SessionTimeLimitError =
  | "invalid_minutes"
  | "invalid_reason"
  | "no_limit_minutes"
  | "session_closing"
  | "unknown_session";

/** Read (`get`) or change (`set`) the session time limit. */
export interface SessionTimeLimitControlMessage {
  type: "session_time_limit_control";
  sessionId: string;
  /** Correlates with {@link SessionTimeLimitControlAckMessage.requestId}. */
  requestId: string;
  action: "get" | "set";
  enabled?: boolean;
  minutes?: number;
  /** `null` resets to the project/default reason; absent keeps the current reason. */
  reason?: string | null;
}

export interface SessionTimeLimitControlAckMessage {
  type: "session_time_limit_control_ack";
  sessionId: string;
  requestId: string;
  ok: boolean;
  error?: SessionTimeLimitError;
  state?: SessionTimeLimitState;
}

/**
 * Time limit reached — run {@link AgentHandlers.onSessionTimeLimit} before the
 * runner tells the client and closes the session.
 */
export interface SessionTimeLimitMessage {
  type: "session_time_limit";
  sessionId: string;
  limitMinutes: number;
  elapsedMs: number;
  /** Wall-clock grace for the customer callback. */
  maxGraceMs: number;
}

/** Customer callback finished (or failed) after {@link SessionTimeLimitMessage}. */
export interface SessionTimeLimitDoneMessage {
  type: "session_time_limit_done";
  sessionId: string;
  /** Set when the customer hook threw or rejected. */
  error?: string;
}

/**
 * Ask the runner to disconnect a browser peer (customer-initiated).
 */
export interface DisconnectClientMessage {
  type: "disconnect_client";
  sessionId: string;
  /** One participant to disconnect. Absent: today's behaviour (the session's peer). */
  clientId?: string;
  reason?: string;
  /**
   * `"session"`: end the whole session for every participant, with `reason` as the
   * end reason. Sent without `clientId`, and only when more than one participant is
   * connected. A runner that predates it ignores the field and rejects the message
   * for the missing `clientId`.
   */
  scope?: "session";
}

/**
 * Environment variable names the runner may inject into {@link SessionStartMessage.env}.
 *
 * The runner may add more project-specific keys over time; customer bundles must
 * not read `process.env` for session fields — only the `env` object on session start.
 *
 * Process-wide secrets such as `AGENT_REDIS_URL` (when project Redis is enabled) and
 * `AGENT_WEBHOOK_SIGNING_SECRET` (for inbound webhook HMAC verification) are still
 * available on `process.env` inside `onAgentStart` / `onWebhook`.
 * Keys prefixed with `AGENT_` may also be forwarded into the child environment.
 */
export const ALLOWED_CHILD_ENV_KEYS = [
  "SESSION_ID",
  "PROJECT_ID",
  "BUILD_ID",
  "IDLE_TIMEOUT_SEC",
  /** JSON string — opaque customer context from browser session start. */
  "AGENT_CUSTOMER_CONTEXT",
  /** JSON string — the end user of the session (`EndUserInfo`), when identified. */
  "AGENT_END_USER",
] as const;

/** Union of allowlisted env key names. */
export type AllowedChildEnvKey = (typeof ALLOWED_CHILD_ENV_KEYS)[number];

/** Inbound messaging-channel message (parent to child), delivered to `onMessage`. */
export interface MessagingMessage {
  type: "messaging_message";
  sessionId: string;
  conversationId: string;
  channel: "whatsapp" | "telegram" | "instagram" | "facebook";
  messageId: string;
  kind: "text" | "audio" | "interactive" | "media";
  text?: string;
  transcript?: string | null;
  interactiveReplyId?: string;
  media?: { mimeType: string; bytes: number; data?: Uint8Array };
  receivedAt: string;
  user: { key: string; waId?: string; telegramId?: string };
  /** The conversation's contact, when the project has a contact store and allows it. */
  contact?: ContactInfo;
  /** Set when an automation's "Run flow" started this turn; carried into `MessageContext.trigger`. */
  trigger?: {
    entry: string;
    type: string;
    provider: string;
    automationId: string;
    text: string;
    /** Plain JSON object up to 16 KiB; set by schedule, webhook and event triggers. */
    payload?: Record<string, unknown>;
    /** Id of the comment that started the turn. */
    activityId?: string;
    /** Id of the post the comment is on. */
    objectId?: string;
  };
  flowState?: unknown | null;
}

/** Child ends a messaging turn: exactly one per {@link MessagingMessage}, also on handler error. */
export interface MessagingTurnDoneMessage {
  type: "messaging_turn_done";
  sessionId: string;
  messageId: string;
  flowState: unknown | null;
  error?: string;
}

/** Child asks the runner to send an outbound message. */
export interface MessagingSendMessage {
  type: "messaging_send";
  sessionId: string;
  requestId: string;
  kind:
    | "text"
    | "audio"
    | "template"
    | "interactive_buttons"
    | "interactive_list"
    | "media"
    | "call_button"
    | "call_permission_request"
    | "private_reply"
    | "ignore_comments";
  payload: Record<string, unknown>;
}

/** Runner answer to a {@link MessagingSendMessage}. */
export type MessagingSendResultMessage = {
  type: "messaging_send_result";
  sessionId: string;
  requestId: string;
} & (
  { ok: true; messageId: string; status: string } | { ok: false; code: string }
);

/** Language ID state advertised in {@link SessionStartMessage.languageId}. */
export type LanguageIdInfo = {
  available: boolean;
  enabled?: boolean;
};

/**
 * Ask the runner to switch language ID on or off for a live session, or for one
 * client of it when `clientId` is set. Applies from the next utterance. For one
 * client the session state stays as it was, unless that client is the first
 * client of the session: the runner reports that one.
 */
export interface SetLanguageIdMessage {
  type: "setLanguageId";
  requestId: string;
  sessionId: string;
  enabled: boolean;
  clientId?: string;
}

/**
 * Runner answer to a {@link SetLanguageIdMessage}. `loadMs` is the wait for the
 * model: 0 when it was already loaded and when language ID was switched off.
 */
export type SetLanguageIdResultMessage =
  | {
      type: "setLanguageIdResult";
      requestId: string;
      sessionId?: string;
      ok: true;
      enabled: boolean;
      loadMs: number;
    }
  | {
      type: "setLanguageIdResult";
      requestId: string;
      sessionId?: string;
      ok: false;
      reason: "not_available" | "load_failed" | "timeout";
    };

/**
 * The session-wide language ID state changed on the runner, so the cached state
 * returned by {@link getLanguageId} follows it. The state is that of the
 * session's first client. Sent, for example, when a {@link setLanguageId} with
 * the `clientId` of that client switched it, or when speech-to-text was switched
 * on later and `languageId.enabled` is on in the project settings. It does not
 * start automatic language switching.
 */
export interface LanguageIdStateMessage {
  type: "languageIdState";
  sessionId: string;
  enabled: boolean;
}

/** Result returned by {@link setLanguageId}. */
export type SetLanguageIdResult =
  | { ok: true; enabled: boolean; loadMs: number }
  | {
      ok: false;
      reason:
        | "not_available"
        | "load_failed"
        | "timeout"
        | "invalid"
        | "session_ended";
    };
