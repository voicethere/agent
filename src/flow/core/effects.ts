import type { FlowModel } from "./types.js";

export interface FlowHttpRequest {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  url: string;
  /** A string is sent as is; `{secret}` is resolved by the effect layer from the environment. */
  headers: Record<string, string | { secret: string; prefix: string }>;
  body?: unknown;
  timeoutMs: number;
}

export interface FlowHttpResponse {
  status: number;
  headers?: Record<string, string>;
  body: unknown;
}

/** A photo a message carried: JPEG, PNG or WebP bytes. Lives in memory only. */
export interface FlowImage {
  mimeType: string;
  data: Uint8Array;
}

export interface FlowLlmCall {
  model: FlowModel;
  system: string;
  messages: {
    role: "user" | "assistant";
    text: string;
    images?: FlowImage[];
  }[];
  /** Tool names offered, or "all" / "none". */
  tools: "none" | "all" | string[];
  speak: boolean;
  maxRounds?: number;
  timeoutMs?: number;
  /** Said once, marked as filler, when no sentence has arrived after `afterMs`. */
  filler?: { text: string; afterMs: number };
  /** Current flow language (ISO 639-1); the reply is in this language. */
  language?: string;
}

export type FlowLlmEvent =
  | { type: "sentence"; text: string; filler?: boolean }
  | {
      type: "tool";
      name: string;
      phase: "start" | "end";
      durationMs?: number;
      error?: string;
    }
  | {
      type: "done";
      text: string;
      tokens?: { input?: number; output?: number };
    };

export interface FlowClassifyCall {
  model: FlowModel;
  input: string;
  paths: { id: string; examples: string[] }[];
  history?: { role: "user" | "assistant"; text: string }[];
  timeoutMs: number;
  /** Current flow language (ISO 639-1) the caller speaks. */
  language?: string;
}

export interface FlowSpeakHandle {
  done: Promise<{ status: string }>;
  cancel(): void;
}

export interface FlowEffects {
  speak(
    text: string,
    o: {
      interruptible: boolean;
      turnId: string;
      filler?: boolean;
      /** Participant whose voice settings speak the text. */
      clientId?: string;
      /** `target`: only `clientId` hears it. Default `all`. */
      audience?: "all" | "target";
    },
  ): FlowSpeakHandle;
  /** A chat-channel reply. `turnId` is the turn's id; the runner stores it on each agent row it writes for this reply. */
  chat?(text: string, o?: { turnId?: string }): FlowSpeakHandle | void;
  /**
   * A messaging-channel text message (WhatsApp). Resolves after the channel
   * accepted it; rejects with an error carrying `code`. Absent on voice.
   */
  sendText?(text: string, o: { turnId: string }): Promise<void>;
  /**
   * An Instagram or Facebook private reply to the comment that started the turn. Same
   * contract as `sendText`.
   */
  sendPrivateReply?(text: string, o: { turnId: string }): Promise<void>;
  /**
   * Instagram: ignore the further comments of the person of the turn. Sends no
   * message. Resolves when the platform accepted the rule; rejects with an
   * error carrying `code` (`MSG_NO_COMMENT` for `post` without a comment).
   */
  ignoreComments?(
    options: { scope: "post" | "account"; days?: number },
    o: { turnId: string },
  ): Promise<void>;
  /**
   * A Telegram message with a button that opens the call page. Resolves after
   * the channel accepted it; rejects with an error carrying `code`. Absent
   * outside Telegram.
   */
  sendCallButton?(
    text: string,
    label: string,
    o: { turnId: string },
  ): Promise<void>;
  /** A WhatsApp or Telegram voice message synthesized from `text`. Same contract as `sendText`. */
  sendVoice?(
    text: string,
    voice: string | undefined,
    o: { turnId: string },
  ): Promise<void>;
  /**
   * A reply in `mode`: `match` answers a voice message with a voice message
   * and anything else with text. Same contract as `sendText`.
   */
  reply?(
    text: string,
    mode: "match" | "text" | "voice",
    o: { turnId: string },
  ): Promise<void>;
  /** Reply buttons. Same contract as `sendText`. */
  sendButtons?(
    body: string,
    buttons: { id: string; title: string }[],
    o: { turnId: string },
  ): Promise<void>;
  /** A list message. Same contract as `sendText`. */
  sendList?(
    list: {
      body: string;
      buttonText: string;
      sections: {
        title?: string;
        rows: { id: string; title: string; description?: string }[];
      }[];
    },
    o: { turnId: string },
  ): Promise<void>;
  /** An image or document by URL. Same contract as `sendText`. */
  sendMedia?(
    media: { mediaType: "image" | "document"; url: string; caption?: string },
    o: { turnId: string },
  ): Promise<void>;
  /** A WhatsApp call-permission request. Same contract as `sendText`. */
  requestCallPermission?(
    request: { body?: string },
    o: { turnId: string },
  ): Promise<void>;
  /** An approved WhatsApp template. Same contract as `sendText`. */
  sendTemplate?(
    template: {
      name: string;
      language: string;
      parameters?: string[] | Record<string, string>;
    },
    o: { turnId: string },
  ): Promise<void>;
  /**
   * Awaited before each node is entered; the node runs only after the promise
   * resolves. Used by step debuggers. Absent = no await. A rejection ends the
   * session through the effect-failure path.
   */
  beforeNode?(nodeId: string): Promise<void>;
  http(req: FlowHttpRequest, signal: AbortSignal): Promise<FlowHttpResponse>;
  tool(
    source: string,
    tool: string,
    args: unknown,
    signal: AbortSignal,
    opts?: { timeoutMs?: number },
  ): Promise<{ content: string; isError?: boolean }>;
  llm(req: FlowLlmCall, signal: AbortSignal): AsyncIterable<FlowLlmEvent>;
  classify(
    req: FlowClassifyCall,
    signal: AbortSignal,
  ): Promise<{ path: string; tokens?: { input?: number; output?: number } }>;
  end(reason: string): void;
  /**
   * Conversation recording control. `ok: false` takes the `recording` node's
   * failed branch. Absent = unsupported (failed branch).
   */
  recording?(
    action: "start" | "pause" | "resume" | "stop",
  ): Promise<{ ok: boolean; reason?: string }>;
  /**
   * Plays validated digits to a phone participant. Resolves to the result
   * string of `sendDtmf`; `"sent"` takes the node's `next`, anything else its
   * `onFailed`. Absent = unsupported (failed branch).
   */
  sendDtmf?(req: { digits: string; clientId?: string }): Promise<string>;
  /**
   * Calls a phone number and adds the callee as a phone client. Resolves to the
   * outcome of `dialClient`; `"answered"` takes the `dial` node's `next`,
   * `"busy"` its `onBusy`, `"no_answer"` its `onNoAnswer`, anything else its
   * `onFailed`. Absent = unsupported (failed branch).
   */
  dialClient?(req: {
    to: string;
    timeoutMs?: number;
  }): Promise<{ result: string; clientId?: string; reason?: string }>;
  /** The session's current voice language (it can drift through LID auto-switch). */
  getLanguage?(): string | undefined;
  /**
   * Language the voice was really switched to (never a detected one), when
   * the runtime knows it. Flow language switches compare with this, not with
   * `getLanguage`.
   */
  getAppliedLanguage?(): string | undefined;
  /**
   * The voice language the project starts sessions in, when the runtime knows
   * it. Start voice of a flow without a language.
   */
  projectVoiceLanguage?(): string | undefined;
  /**
   * Speaking language (ISO 639-1) of one participant, when it differs per
   * participant. `speak` translations follow it; absent or `undefined` falls back
   * to the flow language.
   */
  clientLanguage?(clientId: string): string | undefined;
  /** True when the runner can switch STT/TTS language for this session. */
  voiceLanguageSwitchAvailable?: boolean;
  /**
   * Switch the session's voice language. `switched: false` means nothing
   * changed (already in that language, or the session has no voice switch).
   * Absent = the interpreter only updates `session.language`.
   */
  setLanguage?(
    language: string,
    signal: AbortSignal,
    // Internal: no flow node passes `client` yet.
    o?: {
      client?: string;
      /** The language being left (the flow's own `session.language`), when known. */
      from?: string;
    },
  ): Promise<{ ok: true; switched: boolean } | { ok: false; message: string }>;
  /**
   * One call per error event, when the interpreter handles or escalates it
   * (never per trace line, never for a retry inside a node). `handled` is true
   * when the node's own `onError` or a calling node's `onError` takes it;
   * false when it reaches the flow-wide or sub-flow `onError`, `errorSubflow`,
   * or ends the call with `flow_error`. `code` only: no message, no values.
   */
  flowError?(e: {
    nodeId: string;
    flow?: string;
    code: string;
    handled: boolean;
  }): void;
  /** Metadata-only log line (ids, lengths, codes; never customer content). */
  log?(
    level: "info" | "warn",
    message: string,
    fields: Record<string, unknown>,
  ): void;
  trace(e: import("./trace.js").FlowTraceEvent): void;
  clock: {
    now(): number;
    /** Returns a cancel function. */
    setTimeout(fn: () => void, ms: number): () => void;
  };
}
