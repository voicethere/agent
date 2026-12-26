import {
  isMetaTextChannel,
  META_TEXT_CHANNELS,
  type FlowChannel,
  type FlowNodeType,
} from "./types.js";

const ALL: readonly FlowChannel[] = [
  "voice",
  "chat",
  "whatsapp",
  "telegram",
  ...META_TEXT_CHANNELS,
];
const VOICE_CHAT: readonly FlowChannel[] = ["voice", "chat"];
const MESSAGING: readonly FlowChannel[] = [
  "chat",
  "whatsapp",
  "telegram",
  ...META_TEXT_CHANNELS,
];
const TELEGRAM_ONLY: readonly FlowChannel[] = ["telegram"];
/** Messaging channels that are not the in-app chat (voice notes, buttons, media). */
const WA_TG: readonly FlowChannel[] = ["whatsapp", "telegram"];
/** Instagram only: nodes of the Instagram comment feed. */
const INSTAGRAM_ONLY: readonly FlowChannel[] = ["instagram"];
/** Instagram and Facebook: the Meta text channels. */
const META_TEXT: readonly FlowChannel[] = META_TEXT_CHANNELS;
const WA_ONLY: readonly FlowChannel[] = ["whatsapp"];

/** True for a channel that exchanges text messages: WhatsApp, Telegram, Instagram or Facebook. */
export function isMessagingChannel(channel: FlowChannel): boolean {
  return (
    channel === "whatsapp" ||
    channel === "telegram" ||
    isMetaTextChannel(channel)
  );
}

/**
 * Which channels each node type runs on: one row per node type (a new type
 * must add its row). Used by the validator, the interpreter and the editor.
 * `speak` / `listen` are voice nodes (chat replies in text); WhatsApp uses the
 * `msg_*` nodes instead.
 */
export const FLOW_NODE_CHANNEL_SUPPORT: Record<
  FlowNodeType,
  readonly FlowChannel[]
> = {
  speak: VOICE_CHAT,
  listen: VOICE_CHAT,
  wait: ALL,
  recording: VOICE_CHAT,
  send_dtmf: VOICE_CHAT,
  dial: VOICE_CHAT,
  route: ALL,
  condition: ALL,
  decision: ALL,
  set: ALL,
  http: ALL,
  mcp: ALL,
  tool: ALL,
  llm: ALL,
  end: ALL,
  subflow: ALL,
  loop: ALL,
  exit: ALL,
  channel_entry: ALL,
  // A trigger turn is a message, so the entry runs on the messaging channels and chat.
  trigger_entry: MESSAGING,
  msg_send_text: MESSAGING,
  // A private reply answers an Instagram or Facebook comment.
  msg_private_reply: META_TEXT,
  // Ignoring comments is a rule of the Instagram comment feed.
  msg_ignore_comments: INSTAGRAM_ONLY,
  msg_listen: MESSAGING,
  tg_call_button: TELEGRAM_ONLY,
  // msg_reply runs on every messaging channel; its `voice` mode is narrowed by
  // `flowNodeSupportsChannel`.
  msg_reply: MESSAGING,
  msg_send_voice: WA_TG,
  msg_buttons: WA_TG,
  // Telegram has no list messages (use msg_buttons).
  msg_list: WA_ONLY,
  msg_media: WA_TG,
  // Templates exist on WhatsApp only.
  wa_template: WA_ONLY,
  wa_call_permission: WA_ONLY,
};

/** True when a node of `type` runs on `channel`. */
export function nodeSupportsChannel(
  type: FlowNodeType,
  channel: FlowChannel,
): boolean {
  return FLOW_NODE_CHANNEL_SUPPORT[type].includes(channel);
}

/** True when `mode` is a literal reply mode (no `{{template}}`). */
export function isLiteralReplyMode(mode: string): boolean {
  return !mode.includes("{{");
}

/**
 * Like {@link nodeSupportsChannel}, but also narrows by the node's own fields:
 * a `msg_reply` whose literal mode is `voice` does not run on chat (a templated
 * mode is checked when it resolves, at runtime).
 */
export function flowNodeSupportsChannel(
  node: { type: FlowNodeType; mode?: unknown },
  channel: FlowChannel,
): boolean {
  if (!nodeSupportsChannel(node.type, channel)) return false;
  if (
    node.type === "msg_reply" &&
    channel === "chat" &&
    typeof node.mode === "string" &&
    isLiteralReplyMode(node.mode) &&
    node.mode.trim().toLowerCase() === "voice"
  ) {
    return false;
  }
  return true;
}

/**
 * Message limits per messaging channel, used by the validator. Mirrors
 * `CHANNEL_LIMITS` in `src/messaging.ts` (core cannot import it; a test keeps
 * the two equal). `buttonIdUnit` is how the button id length is counted.
 */
export interface FlowChannelLimits {
  maxButtons: number;
  buttonTitle: number;
  buttonId: number;
  buttonIdUnit: "characters" | "bytes";
  buttonBody: number;
  listBody: number;
  listButtonText: number;
  listRows: number;
  listRowTitle: number;
  listRowId: number;
  listRowDescription: number;
  listSectionTitle: number;
  /** Longest private reply in UTF-8 bytes; 0 when the channel has none. */
  privateReplyBytes: number;
}

/**
 * Instagram and Facebook: text only, no buttons and no lists. A private reply
 * is one message of up to 1000 bytes; it is not split. Mirrors the platform's
 * outbound limits for both channels (media, audio and interactive messages are
 * refused). Both channels use this one row; give a channel its own row only
 * when their limits differ.
 */
const META_TEXT_LIMITS: FlowChannelLimits = {
  maxButtons: 0,
  buttonTitle: 0,
  buttonId: 0,
  buttonIdUnit: "characters",
  buttonBody: 0,
  listBody: 0,
  listButtonText: 0,
  listRows: 0,
  listRowTitle: 0,
  listRowId: 0,
  listRowDescription: 0,
  listSectionTitle: 0,
  privateReplyBytes: 1000,
};

export const FLOW_CHANNEL_LIMITS: Partial<
  Record<FlowChannel, FlowChannelLimits>
> = {
  whatsapp: {
    maxButtons: 3,
    buttonTitle: 20,
    buttonId: 256,
    buttonIdUnit: "characters",
    buttonBody: 1024,
    listBody: 4096,
    listButtonText: 20,
    listRows: 10,
    listRowTitle: 24,
    listRowId: 200,
    listRowDescription: 72,
    listSectionTitle: 24,
    privateReplyBytes: 0,
  },
  telegram: {
    maxButtons: 8,
    buttonTitle: 64,
    buttonId: 64,
    buttonIdUnit: "bytes",
    buttonBody: 4096,
    listBody: 0,
    listButtonText: 0,
    listRows: 0,
    listRowTitle: 0,
    listRowId: 0,
    listRowDescription: 0,
    listSectionTitle: 0,
    privateReplyBytes: 0,
  },
  instagram: META_TEXT_LIMITS,
  facebook: META_TEXT_LIMITS,
};

/** Milliseconds of an ISO 8601 duration (`P[nD][T[nH][nM][nS]]`), or null. */
export function isoDurationMs(s: string): number | null {
  const m =
    /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(s);
  if (!m || s === "P" || s.endsWith("T")) return null;
  const [, d, h, mi, sec] = m;
  return (
    (Number(d ?? 0) * 86_400 +
      Number(h ?? 0) * 3_600 +
      Number(mi ?? 0) * 60 +
      Number(sec ?? 0)) *
    1000
  );
}
