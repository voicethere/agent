import type { FlowChannel, FlowNodeType } from "./types.js";

/**
 * Which channels each messaging node runs on. One table, used by the
 * validator, the interpreter and the editor. Node types not listed here run
 * on every channel.
 */
export const FLOW_NODE_CHANNEL_SUPPORT: Partial<
  Record<FlowNodeType, readonly FlowChannel[]>
> = {
  msg_send_text: ["chat", "whatsapp"],
  msg_listen: ["chat", "whatsapp"],
};

/** True when a node of `type` runs on `channel`. */
export function nodeSupportsChannel(
  type: FlowNodeType,
  channel: FlowChannel,
): boolean {
  const list = FLOW_NODE_CHANNEL_SUPPORT[type];
  return list === undefined || list.includes(channel);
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
