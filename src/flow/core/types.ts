import type { LlmAgentToolSource } from "../../llm/agent/config.js";
import type { LlmProviderId } from "../../llm/types.js";

export interface FlowModel {
  provider: LlmProviderId;
  model: string;
  apiKeySecret: string;
  baseUrl?: string;
}

export type FlowModelEntry = FlowModel | { use: string };

export type FlowVariableType = "string" | "number" | "boolean" | "object";

export interface FlowVariable {
  type: FlowVariableType;
  default?: unknown;
}

export type FlowRuleOp =
  "eq" | "ne" | "gt" | "gte" | "lt" | "lte" | "contains" | "exists" | "matches";

export interface FlowRule {
  var: string;
  op: FlowRuleOp;
  value?: unknown;
  /** Regex flags for `matches`; only `i` is allowed. */
  flags?: "i";
}

export type FlowRuleGroup =
  { all: (FlowRule | FlowRuleGroup)[] } | { any: (FlowRule | FlowRuleGroup)[] };

export interface FlowNodeBase {
  id: string;
  label?: string;
}

export interface FlowSpeakNode extends FlowNodeBase {
  type: "speak";
  text: string;
  /** Per-language text (ISO 639-1 key); used instead of `text` when the session language matches. */
  translations?: Record<string, string>;
  interruptible?: boolean;
  /**
   * Participant whose voice settings speak the text; template allowed. Default: the
   * participant whose input the flow is handling. `translations` follow that
   * participant's language.
   */
  client?: string;
  /** `all` (default): everyone hears it. `target`: only `client` does. */
  audience?: "all" | "target";
  next: string;
}

/** Keypad digits a `listen` node collects from a phone caller. */
export interface FlowListenDtmf {
  /** 1..32. Default 1. The node finishes when this many digits arrived. */
  maxDigits?: number;
  /** Ends the entry early; never stored. */
  terminator?: "#" | "*";
  /** 500..60000. Longest pause between two digits once the first arrived. Default 5000. */
  timeoutMs?: number;
}

export interface FlowListenNode extends FlowNodeBase {
  type: "listen";
  timeoutMs?: number;
  /** Also collect keypad digits (phone calls). Speech still ends the node. */
  dtmf?: FlowListenDtmf;
  next: string;
  onNoInput: string;
}

export interface FlowWaitNode extends FlowNodeBase {
  type: "wait";
  ms: number;
  next: string;
}

export interface FlowRoutePath {
  id: string;
  examples: string[];
  keywords?: string[];
  next: string;
}

export interface FlowRouteNode extends FlowNodeBase {
  type: "route";
  input?: string;
  paths: FlowRoutePath[];
  onNone: string;
  onError?: string;
  timeoutMs?: number;
  model?: string;
  historyTurns?: number;
}

export interface FlowConditionNode extends FlowNodeBase {
  type: "condition";
  rules: FlowRuleGroup;
  then: string;
  else: string;
}

export interface FlowDecisionBranch {
  id: string;
  label?: string;
  rules: FlowRuleGroup;
  next: string;
}

export interface FlowDecisionNode extends FlowNodeBase {
  type: "decision";
  branches: FlowDecisionBranch[];
  default: string;
}

export interface FlowSetNode extends FlowNodeBase {
  type: "set";
  assign: Record<string, string | number | boolean>;
  next: string;
}

export type FlowHttpHeader = string | { secret: string; prefix?: string };

export interface FlowHttpNode extends FlowNodeBase {
  type: "http";
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  url: string;
  headers?: Record<string, FlowHttpHeader>;
  body?: unknown;
  /** variable name -> JSON Pointer into the response body */
  map?: Record<string, string>;
  timeoutMs?: number;
  next: string;
  onError?: string;
}

export interface FlowMcpNode extends FlowNodeBase {
  type: "mcp";
  source: string;
  tool: string;
  args?: unknown;
  map?: Record<string, string>;
  timeoutMs?: number;
  next: string;
  onError?: string;
}

/** Calls a local custom tool (`defineTool`) by name; no LLM. */
export interface FlowToolNode extends FlowNodeBase {
  type: "tool";
  /** Name of a custom tool. */
  tool: string;
  /** Templates allowed in strings. */
  args?: Record<string, string | number | boolean>;
  /** variable name -> JSON Pointer into the tool's JSON result */
  map?: Record<string, string>;
  /** Variable that receives the whole result. */
  saveAs?: string;
  timeoutMs?: number;
  next: string;
  onError?: string;
}

export interface FlowLlmNode extends FlowNodeBase {
  type: "llm";
  instructions: string;
  send: "conversation" | "message";
  message?: string;
  historyTurns?: number;
  model?: string;
  speak?: boolean;
  saveAs?: string;
  tools?: "none" | "all" | string[];
  maxRounds?: number;
  filler?: { text: string; afterMs: number };
  next: string;
  onError?: string;
}

export const FLOW_DTMF_MAX_DIGITS = 32;

/** Controls the session's conversation recording. */
export interface FlowRecordingNode extends FlowNodeBase {
  type: "recording";
  action: "start" | "pause" | "resume" | "stop";
  /** Taken when the runner applied the action. */
  next: string;
  /** Taken for any other result (disabled, unsupported, timeout, error). */
  onFailed: string;
}

/** Plays keypad digits to the phone caller (for example to navigate a remote menu). */
export interface FlowSendDtmfNode extends FlowNodeBase {
  type: "send_dtmf";
  /** `0-9*#A-D` and `,` (500 ms pause), at most 32 after rendering. Templates allowed. */
  digits: string;
  /** Client id to send to; template allowed. Default: the session's phone client. */
  client?: string;
  /** Taken when the digits were sent. */
  next: string;
  /** Taken for any other result (invalid digits, not a phone client, unsupported, timeout). */
  onFailed: string;
}

/** Calls a phone number and adds the callee to the session as a phone client. */
export interface FlowDialNode extends FlowNodeBase {
  type: "dial";
  /** `+E.164` number after rendering; templates allowed. A `sip:` target takes `onFailed`. */
  to: string;
  /** How long the callee may ring, 5000 to 60000 ms. Default 30000. */
  timeoutMs?: number;
  /** Taken when the callee answered. */
  next: string;
  /** Taken when the callee was busy. Default: `onFailed`. */
  onBusy?: string;
  /** Taken when nobody answered in time. Default: `onFailed`. */
  onNoAnswer?: string;
  /** Taken for any other result (rejected, not allowed, unsupported, timeout, failure). */
  onFailed: string;
}

export interface FlowEndNode extends FlowNodeBase {
  type: "end";
  reason: string;
  text?: string;
  /** Per-language text (ISO 639-1 key); used instead of `text` when the session language matches. */
  translations?: Record<string, string>;
}

export interface FlowSubflowInput extends FlowVariable {
  required?: boolean;
}

export interface FlowSubflow {
  label?: string;
  description?: string;
  start: string;
  nodes: FlowNode[];
  /** Run in the caller's variables (caller must be the main flow or another shared sub-flow). */
  shareVariables?: boolean;
  /** Isolated only. */
  inputs?: Record<string, FlowSubflowInput>;
  /** Isolated only: locals. */
  variables?: Record<string, FlowVariable>;
  /** Isolated only: names of inputs/variables returned to the caller. */
  outputs?: string[];
  /** Node id inside this sub-flow. */
  onError?: string;
}

export interface FlowSubflowNode extends FlowNodeBase {
  type: "subflow";
  flow: string;
  /** ISO 639-1 code or `{{var}}`; the sub-flow runs in this language. */
  language?: string;
  /** Templates allowed in strings. */
  inputs?: Record<string, string | number | boolean>;
  /** Caller variable -> sub-flow output name. */
  outputs?: Record<string, string>;
  next: string;
  onError?: string;
}

export interface FlowExitNode extends FlowNodeBase {
  type: "exit";
}

export const FLOW_LOOP_MAX = 100;

export interface FlowLoopNode extends FlowNodeBase {
  type: "loop";
  flow: string;
  /** 1..FLOW_LOOP_MAX, or "{{var}}" (number variable). */
  times: number | string;
  /** ISO 639-1 code or `{{var}}`; the sub-flow runs in this language. */
  language?: string;
  /** Checked after each pass, in the caller scope. */
  until?: FlowRuleGroup;
  inputs?: Record<string, string | number | boolean>;
  /** Copied back after every pass. */
  outputs?: Record<string, string>;
  next: string;
  onError?: string;
}

/** A channel a flow can serve. */
export type FlowChannel =
  "voice" | "chat" | "whatsapp" | "telegram" | "instagram" | "facebook";

export const FLOW_CHANNELS: readonly FlowChannel[] = [
  "voice",
  "chat",
  "whatsapp",
  "telegram",
  "instagram",
  "facebook",
];

/**
 * The Meta text channels (Instagram and Facebook Messenger). They share one
 * set of rules: text only, split over 1000 bytes, private replies to comments.
 * Every "Instagram or Facebook" check goes through this list.
 */
export const META_TEXT_CHANNELS = ["instagram", "facebook"] as const;
export type MetaTextChannel = (typeof META_TEXT_CHANNELS)[number];

/** Display name of a Meta text channel, for messages. */
export const META_TEXT_CHANNEL_LABEL: Record<MetaTextChannel, string> = {
  instagram: "Instagram",
  facebook: "Facebook",
};

/** True for Instagram or Facebook. */
export function isMetaTextChannel(
  channel: unknown,
): channel is MetaTextChannel {
  return (META_TEXT_CHANNELS as readonly unknown[]).includes(channel);
}

/** Channels the `start` entry serves when the document has no `channels`. */
export const FLOW_DEFAULT_CHANNELS: readonly FlowChannel[] = ["voice", "chat"];

/** Entry for one channel: a session on that channel starts here, not at `start`. Exactly one of `next` / `subflow`. */
export interface FlowChannelEntryNode extends FlowNodeBase {
  type: "channel_entry";
  channel: FlowChannel;
  next?: string;
  /** Sub-flow that runs first; its `exit` ends the conversation. */
  subflow?: string;
}

/**
 * Entry for an automation's "Run flow" trigger turn: a message that matched an
 * automation starts here, named by `name`. Main flow only. Exactly one of `next` / `subflow`.
 */
export interface FlowTriggerEntryNode extends FlowNodeBase {
  type: "trigger_entry";
  /** Entry name, unique in the document: `^[a-z0-9][a-z0-9_-]{0,63}$`. */
  name: string;
  next?: string;
  /** Sub-flow that runs first; its `exit` ends the conversation. */
  subflow?: string;
}

/** Messaging: sends a text message (WhatsApp, or a chat reply on chat). */
export interface FlowMsgSendTextNode extends FlowNodeBase {
  type: "msg_send_text";
  text: string;
  next: string;
  onError?: string;
}

/**
 * Instagram or Facebook: sends `text` as a private reply to the comment that started the
 * turn. In a turn without a comment the send fails and takes `onError`. `text`
 * is limited to 1000 bytes (UTF-8) and is not split: the validator reports a
 * literal text that is too long, and a templated text that renders longer takes
 * `onError` with `MSG_INVALID_MESSAGE`.
 */
export interface FlowMsgPrivateReplyNode extends FlowNodeBase {
  type: "msg_private_reply";
  text: string;
  next: string;
  onError?: string;
}

/**
 * Instagram: ignores the further comments of the person whose comment started
 * the flow (or, for `scope: "account"`, of the person of the conversation).
 * `scope` is `post` (default) or `account`; `days` is an integer from 1 to 365,
 * absent means forever. It sends no message and adds nothing to the chat
 * history. Without a comment for `scope: "post"` it takes `onError` with
 * `MSG_NO_COMMENT`.
 */
export interface FlowMsgIgnoreCommentsNode extends FlowNodeBase {
  type: "msg_ignore_comments";
  scope?: "post" | "account";
  days?: number;
  next: string;
  onError?: string;
}

/** Telegram: sends a message with a button that opens the call page. */
export interface FlowTgCallButtonNode extends FlowNodeBase {
  type: "tg_call_button";
  /** Message text, 1-4096 characters. */
  text: string;
  /** Button caption, 1-64 characters (not the node's display `label`). */
  buttonLabel: string;
  next: string;
  onError?: string;
}

/** Messaging: waits for the next inbound message. */
export interface FlowMsgListenNode extends FlowNodeBase {
  type: "msg_listen";
  /** Variable that receives the message text. */
  saveAs?: string;
  /** ISO 8601 duration (at most 7 days), e.g. `PT30M`, `P1D`. */
  timeout?: string;
  next: string;
  onNoInput?: string;
}

/** Messaging: sends `text` as a voice message (the runner synthesizes it). */
export interface FlowMsgSendVoiceNode extends FlowNodeBase {
  type: "msg_send_voice";
  text: string;
  /** Voice id (templated); absent: the project's default voice. */
  voice?: string;
  next: string;
  onError?: string;
}

/** Reply mode of a `msg_reply` node. */
export type FlowReplyMode = "match" | "text" | "voice";

/**
 * Messaging: answers the user. `mode` is templated (e.g. `{{preferred_reply}}`)
 * and resolves to `match` (a voice message answers a voice message), `text` or
 * `voice`. Text mode also runs on chat; voice mode runs on WhatsApp and Telegram.
 */
export interface FlowMsgReplyNode extends FlowNodeBase {
  type: "msg_reply";
  text: string;
  mode: string;
  next: string;
  onError?: string;
}

/** One reply button of a `msg_buttons` node, with the node it routes to. */
export interface FlowMsgButton {
  id: string;
  title: string;
  next: string;
}

/**
 * Messaging: sends reply buttons, then waits for the answer. A reply that
 * carries one of the button ids goes to that button's `next`; any other
 * message goes to `onOther`.
 */
export interface FlowMsgButtonsNode extends FlowNodeBase {
  type: "msg_buttons";
  body: string;
  buttons: FlowMsgButton[];
  onOther: string;
  /** ISO 8601 duration (at most 7 days), as on `msg_listen`. */
  timeout?: string;
  onNoInput?: string;
  onError?: string;
}

/** One row of a `msg_list` section, with the node it routes to. */
export interface FlowMsgListRow {
  id: string;
  title: string;
  description?: string;
  next: string;
}

export interface FlowMsgListSection {
  title?: string;
  rows: FlowMsgListRow[];
}

/** Messaging: sends a list message (WhatsApp), then waits for the chosen row. */
export interface FlowMsgListNode extends FlowNodeBase {
  type: "msg_list";
  body: string;
  /** Caption of the button that opens the list. */
  buttonText: string;
  sections: FlowMsgListSection[];
  onOther: string;
  timeout?: string;
  onNoInput?: string;
  onError?: string;
}

/** Messaging: sends an image or a document by URL. */
export interface FlowMsgMediaNode extends FlowNodeBase {
  type: "msg_media";
  url: string;
  mediaType: "image" | "document";
  caption?: string;
  next: string;
  onError?: string;
}

/** WhatsApp: sends an approved message template. */
export interface FlowWaTemplateNode extends FlowNodeBase {
  type: "wa_template";
  name: string;
  language: string;
  /** Positional (array) or named (object) template parameters; values are templated. */
  parameters?: string[] | Record<string, string>;
  next: string;
  onError?: string;
}

/** WhatsApp: asks the user for permission to call them, then continues. The reply arrives as an interactive reply. */
export interface FlowWaCallPermissionNode extends FlowNodeBase {
  type: "wa_call_permission";
  body?: string;
  next: string;
  onError?: string;
}

export type FlowNode =
  | FlowChannelEntryNode
  | FlowTriggerEntryNode
  | FlowMsgSendVoiceNode
  | FlowMsgReplyNode
  | FlowMsgButtonsNode
  | FlowMsgListNode
  | FlowMsgMediaNode
  | FlowWaTemplateNode
  | FlowWaCallPermissionNode
  | FlowMsgSendTextNode
  | FlowMsgPrivateReplyNode
  | FlowMsgIgnoreCommentsNode
  | FlowMsgListenNode
  | FlowTgCallButtonNode
  | FlowSubflowNode
  | FlowExitNode
  | FlowLoopNode
  | FlowSpeakNode
  | FlowListenNode
  | FlowWaitNode
  | FlowRouteNode
  | FlowConditionNode
  | FlowDecisionNode
  | FlowSetNode
  | FlowHttpNode
  | FlowMcpNode
  | FlowToolNode
  | FlowLlmNode
  | FlowRecordingNode
  | FlowSendDtmfNode
  | FlowDialNode
  | FlowEndNode;

export type FlowNodeType = FlowNode["type"];

export interface FlowDocument {
  $schema?: string;
  version: 2;
  /** Channels the `start` entry serves. Absent: `["voice","chat"]`. */
  channels?: FlowChannel[];
  /** The flow's base language (ISO 639-1): the session language until a call changes it. */
  language?: string;
  start: string;
  models: Record<string, FlowModelEntry>;
  secrets?: string[];
  variables?: Record<string, FlowVariable>;
  tools?: { toolSources?: LlmAgentToolSource[] };
  nodes: FlowNode[];
  /** Error target for nodes without their own onError. */
  onError?: string;
  /** Reusable sub-flows, called by `subflow` and `loop` nodes. */
  subflows?: Record<string, FlowSubflow>;
  /** Sub-flow that runs when an error has no other handler. Ends with `end`. */
  errorSubflow?: string;
  /** Editor-only data; ignored by compile. */
  ui?: Record<string, unknown>;
}

export interface FlowIssue {
  code: string;
  message: string;
  nodeId?: string;
  /** JSON Pointer into the document. */
  path: string;
}

export interface FlowValidationContext {
  projectSecrets?: string[];
  toolNames?: string[];
  hasService?: boolean;
}

export interface FlowValidationResult {
  ok: boolean;
  flow?: FlowDocument;
  errors: FlowIssue[];
  warnings: FlowIssue[];
}
