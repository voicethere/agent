import type { FlowChannel, FlowNodeType } from "./types.js";

const ALL: readonly FlowChannel[] = ["voice", "chat", "whatsapp", "telegram"];
const VOICE_CHAT: readonly FlowChannel[] = ["voice", "chat"];
const MESSAGING: readonly FlowChannel[] = ["chat", "whatsapp", "telegram"];
const TELEGRAM_ONLY: readonly FlowChannel[] = ["telegram"];

/** True for a channel that exchanges text messages: WhatsApp or Telegram. */
export function isMessagingChannel(channel: FlowChannel): boolean {
  return channel === "whatsapp" || channel === "telegram";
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
  msg_send_text: MESSAGING,
  msg_listen: MESSAGING,
  tg_call_button: TELEGRAM_ONLY,
};

/** True when a node of `type` runs on `channel`. */
export function nodeSupportsChannel(
  type: FlowNodeType,
  channel: FlowChannel,
): boolean {
  return FLOW_NODE_CHANNEL_SUPPORT[type].includes(channel);
}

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
