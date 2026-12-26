/**
 * Messaging channel types, per-channel limits and SDK-side validation.
 * Pure module: no IPC, no state.
 */

import {
  isMetaTextChannel,
  META_TEXT_CHANNEL_LABEL,
  type MetaTextChannel,
} from "./flow/core/types.js";
import type { ContactInfo } from "./protocol.js";

export { isMetaTextChannel, META_TEXT_CHANNEL_LABEL };
export type { MetaTextChannel };

export type MessagingChannel = "whatsapp" | "telegram" | MetaTextChannel;

export type MessagingMessageType = "text" | "audio" | "interactive" | "media";

/**
 * Set on a turn that an automation's "Run flow" started. A flow agent starts
 * at the `trigger_entry` named `entry`; a code agent decides what to do.
 */
export interface MessageTrigger {
  /** Name of the flow's `trigger_entry` the automation runs. */
  entry: string;
  /**
   * `message.received`, `conversation.started`, `postback` (a button tap),
   * `referral` (an ad or link that opened the conversation), or on a comment
   * channel `comment.created` or `comment.reply.created`.
   */
  type: string;
  /** Channel provider of the message, e.g. `whatsapp` or `telegram`. */
  provider: string;
  automationId: string;
  /** The message text, or "". */
  text: string;
  /**
   * Data the trigger carries (a webhook body, a schedule tick, a session
   * event): a plain JSON object up to 16 KiB. Read-only (frozen). Absent when
   * the trigger has none. In a flow it reads as `trigger.payload`.
   */
  payload?: Readonly<Record<string, unknown>>;
  /**
   * Id of the comment that started the turn. Absent for any other trigger. In
   * a flow it reads as `trigger.activityId` ("" when absent).
   */
  activityId?: string;
  /**
   * Id of the post the comment is on. Absent for any other trigger. In a flow
   * it reads as `trigger.objectId` ("" when absent).
   */
  objectId?: string;
}

/**
 * Media of an inbound message. A photo is JPEG, PNG or WebP up to 5 MB.
 * `data` is absent for voice notes, when the photo could not be loaded, or on
 * a runtime that does not pass it.
 */
export interface MessageMedia {
  mimeType: string;
  bytes: number;
  data?: Uint8Array;
}

/** Inbound message handed to {@link AgentHandlers.onMessage}. */
export interface MessageContext {
  sessionId: string;
  conversationId: string;
  channel: MessagingChannel;
  messageId: string;
  type: MessagingMessageType;
  text?: string;
  /** Speech-to-text of an inbound voice message. */
  transcript?: string | null;
  interactiveReplyId?: string;
  media?: MessageMedia;
  receivedAt: string;
  user: { key: string; waId?: string; telegramId?: string };
  /** The conversation's contact. Absent when the project has none or the agent's `contact` config hides it. */
  contact?: ContactInfo;
  /** Present when an automation's "Run flow" started this turn. */
  trigger?: MessageTrigger;
}

export interface MessagingSendResult {
  messageId: string;
}

export interface MessagingButton {
  id: string;
  title: string;
}

export interface MessagingListRow {
  id: string;
  title: string;
  description?: string;
}

export interface MessagingListSection {
  title?: string;
  rows: MessagingListRow[];
}

export type MessagingReplyMode = "match" | "text" | "voice";

/** Stable error codes carried by {@link MessagingError.code}. */
export type MessagingErrorCode =
  | "MSG_INVALID_MESSAGE"
  | "MSG_UNSUPPORTED_ON_CHANNEL"
  | "MSG_SESSION_ENDED"
  | "MSG_SEND_TIMEOUT"
  | (string & {});

/** Thrown by the runtime send functions; `code` is the failure code. */
export class MessagingError extends Error {
  readonly code: string;
  constructor(code: string, message?: string) {
    super(message ?? code);
    this.name = "MessagingError";
    this.code = code;
  }
}

export interface ChannelLimits {
  maxButtons: number;
  buttonTitle: number;
  buttonId: number;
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
  supportsTemplates: boolean;
  /** False when the channel has no list messages (validateList throws). */
  supportsLists: boolean;
}

/**
 * Instagram and Facebook turns are text only: The platform sends text for both
 * (and splits it), so buttons, lists and templates are off
 * (0 / false). A private reply is one message of up to 1000 bytes; it is not
 * split. Mirrors the platform's outbound limits for both channels. Give a
 * channel its own row only when their limits differ.
 */
const META_TEXT_LIMITS: ChannelLimits = {
  maxButtons: 0,
  buttonTitle: 0,
  buttonId: 0,
  buttonBody: 0,
  listBody: 0,
  listButtonText: 0,
  listRows: 0,
  listRowId: 0,
  listRowTitle: 0,
  listRowDescription: 0,
  listSectionTitle: 0,
  privateReplyBytes: 1000,
  supportsTemplates: false,
  supportsLists: false,
};

export const CHANNEL_LIMITS: Record<MessagingChannel, ChannelLimits> = {
  // Interactive list limits:
  // https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/interactive-list-messages
  whatsapp: {
    maxButtons: 3,
    buttonTitle: 20,
    buttonId: 256,
    buttonBody: 1024,
    listBody: 4096,
    listButtonText: 20,
    listRows: 10,
    listRowTitle: 24,
    listRowId: 200,
    listRowDescription: 72,
    listSectionTitle: 24,
    privateReplyBytes: 0,
    supportsTemplates: true,
    supportsLists: true,
  },
  // buttonId: Telegram `callback_data` is 1-64 BYTES (not characters), see
  // https://core.telegram.org/bots/api#inlinekeyboardbutton ; buttonBody: the
  // `sendMessage` text limit, 1-4096 characters.
  // maxButtons (8) and buttonTitle (64) are OUR UI caps: Telegram documents no
  // limit for either. Lists and templates do not exist on Telegram.
  telegram: {
    maxButtons: 8,
    buttonTitle: 64,
    buttonId: 64,
    buttonBody: 4096,
    listBody: 0,
    listButtonText: 0,
    listRows: 0,
    listRowTitle: 0,
    listRowId: 0,
    listRowDescription: 0,
    listSectionTitle: 0,
    privateReplyBytes: 0,
    supportsTemplates: false,
    supportsLists: false,
  },
  instagram: META_TEXT_LIMITS,
  facebook: META_TEXT_LIMITS,
};

/** UTF-8 byte length of `value`. */
function byteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

/** Display name of a channel, for error messages. */
function channelLabel(channel: MessagingChannel): string {
  return isMetaTextChannel(channel)
    ? META_TEXT_CHANNEL_LABEL[channel]
    : channel === "whatsapp"
      ? "WhatsApp"
      : "Telegram";
}

function invalid(message: string): MessagingError {
  return new MessagingError("MSG_INVALID_MESSAGE", message);
}

function requireText(
  value: unknown,
  field: string,
  max?: number,
  unit: "characters" | "bytes" = "characters",
): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw invalid(`${field} must be a non-empty string`);
  }
  const size = unit === "bytes" ? byteLength(value) : value.length;
  if (max !== undefined && size > max) {
    throw invalid(`${field} must be at most ${max} ${unit}`);
  }
  return value;
}

export function validateText(text: unknown): void {
  requireText(text, "text");
}

export function validateTemplate(
  channel: MessagingChannel,
  template: { name: unknown; language: unknown },
): void {
  if (!CHANNEL_LIMITS[channel].supportsTemplates) {
    throw new MessagingError(
      "MSG_UNSUPPORTED_ON_CHANNEL",
      `templates are not supported on ${channel}`,
    );
  }
  requireText(template.name, "name");
  requireText(template.language, "language");
}

export function validateButtons(
  channel: MessagingChannel,
  body: unknown,
  buttons: unknown,
): void {
  const limits = CHANNEL_LIMITS[channel];
  if (limits.maxButtons === 0) {
    throw invalid(`buttons are not available on ${channelLabel(channel)}`);
  }
  requireText(body, "body", limits.buttonBody);
  if (
    !Array.isArray(buttons) ||
    buttons.length < 1 ||
    buttons.length > limits.maxButtons
  ) {
    throw invalid(`buttons must hold 1 to ${limits.maxButtons} entries`);
  }
  const seen = new Set<string>();
  for (const button of buttons as MessagingButton[]) {
    requireText(
      button?.id,
      "button id",
      limits.buttonId,
      channel === "telegram" ? "bytes" : "characters",
    );
    requireText(button?.title, "button title", limits.buttonTitle);
    if (seen.has(button.id)) throw invalid("button ids must be unique");
    seen.add(button.id);
  }
}

export function validateList(
  channel: MessagingChannel,
  list: {
    body: unknown;
    buttonText: unknown;
    sections: unknown;
  },
): void {
  const limits = CHANNEL_LIMITS[channel];
  if (!limits.supportsLists) {
    if (isMetaTextChannel(channel)) {
      throw new MessagingError(
        "MSG_UNSUPPORTED_ON_CHANNEL",
        `lists are not available on ${channelLabel(channel)}`,
      );
    }
    throw new MessagingError(
      "MSG_UNSUPPORTED_ON_CHANNEL",
      "lists are not available on Telegram; use buttons",
    );
  }
  requireText(list.body, "body", limits.listBody);
  requireText(list.buttonText, "buttonText", limits.listButtonText);
  if (!Array.isArray(list.sections) || list.sections.length === 0) {
    throw invalid("sections must hold at least one section");
  }
  let rows = 0;
  for (const section of list.sections as MessagingListSection[]) {
    if (section?.title !== undefined) {
      requireText(section.title, "section title", limits.listSectionTitle);
    }
    if (!Array.isArray(section?.rows) || section.rows.length === 0) {
      throw invalid("each section must hold at least one row");
    }
    for (const row of section.rows) {
      rows += 1;
      requireText(row?.id, "row id", limits.listRowId);
      requireText(row?.title, "row title", limits.listRowTitle);
      if (row.description !== undefined) {
        requireText(
          row.description,
          "row description",
          limits.listRowDescription,
        );
      }
    }
  }
  if (rows > limits.listRows) {
    throw invalid(`a list holds at most ${limits.listRows} rows`);
  }
}

/** A Telegram message with a button that opens the call page. */
export function validateCallButton(
  channel: MessagingChannel,
  options: { text: unknown; label: unknown },
): void {
  if (channel !== "telegram") {
    throw new MessagingError(
      "MSG_UNSUPPORTED_ON_CHANNEL",
      "call buttons are only available on Telegram",
    );
  }
  const limits = CHANNEL_LIMITS.telegram;
  requireText(options.text, "text", limits.buttonBody);
  requireText(options.label, "label", limits.buttonTitle);
}

/** A WhatsApp call-permission request, with an optional body. */
export function validateCallPermissionRequest(
  channel: MessagingChannel,
  options: { body?: unknown },
): void {
  if (channel !== "whatsapp") {
    throw new MessagingError(
      "MSG_UNSUPPORTED_ON_CHANNEL",
      "call permission requests are only available on WhatsApp",
    );
  }
  if (options.body !== undefined) {
    requireText(options.body, "body", CHANNEL_LIMITS.whatsapp.buttonBody);
  }
}

/** Which comments of a person the platform ignores from now on. */
export interface IgnoreCommentsOptions {
  /** `post` (default): the post of the comment that started the turn. `account`: every post. */
  scope?: "post" | "account";
  /** 1 to 365 days; absent means forever. */
  days?: number;
}

/** Longest ignore time in days. */
export const IGNORE_COMMENTS_MAX_DAYS = 365;

/**
 * Checks the options of `ignoreComments` and returns the request payload
 * (`scope` always set, `days` only when given). Instagram only.
 */
export function validateIgnoreComments(
  channel: MessagingChannel,
  options: unknown,
): { scope: "post" | "account"; days?: number } {
  if (channel !== "instagram") {
    throw new MessagingError(
      "MSG_UNSUPPORTED_ON_CHANNEL",
      "ignoring comments is only available on Instagram",
    );
  }
  if (
    options !== undefined &&
    (typeof options !== "object" || options === null || Array.isArray(options))
  ) {
    throw invalid("options must be an object");
  }
  const { scope = "post", days } = (options ?? {}) as Record<string, unknown>;
  if (scope !== "post" && scope !== "account") {
    throw invalid('scope must be "post" or "account"');
  }
  if (days === undefined) return { scope };
  if (
    typeof days !== "number" ||
    !Number.isInteger(days) ||
    days < 1 ||
    days > IGNORE_COMMENTS_MAX_DAYS
  ) {
    throw invalid(
      `days must be an integer from 1 to ${IGNORE_COMMENTS_MAX_DAYS}`,
    );
  }
  return { scope, days };
}

/** A private reply to a comment. Instagram and Facebook only. */
export function validatePrivateReply(
  channel: MessagingChannel,
  text: unknown,
): void {
  if (!isMetaTextChannel(channel)) {
    throw new MessagingError(
      "MSG_UNSUPPORTED_ON_CHANNEL",
      "private replies are only available on Instagram and Facebook",
    );
  }
  requireText(text, "text", CHANNEL_LIMITS[channel].privateReplyBytes, "bytes");
}

export function validateMedia(media: {
  mediaType: unknown;
  url: unknown;
}): void {
  if (media.mediaType !== "image" && media.mediaType !== "document") {
    throw invalid("mediaType must be image or document");
  }
  requireText(media.url, "url");
}
