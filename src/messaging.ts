/**
 * Messaging channel types, per-channel limits and SDK-side validation.
 * Pure module: no IPC, no state.
 */

export type MessagingChannel = "whatsapp";

export type MessagingMessageType = "text" | "audio" | "interactive" | "media";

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
  media?: { mimeType: string; bytes: number };
  receivedAt: string;
  user: { key: string; waId?: string };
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
  supportsTemplates: boolean;
}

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
    supportsTemplates: true,
  },
};

function invalid(message: string): MessagingError {
  return new MessagingError("MSG_INVALID_MESSAGE", message);
}

function requireText(value: unknown, field: string, max?: number): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw invalid(`${field} must be a non-empty string`);
  }
  if (max !== undefined && value.length > max) {
    throw invalid(`${field} must be at most ${max} characters`);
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
    requireText(button?.id, "button id", limits.buttonId);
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

export function validateMedia(media: {
  mediaType: unknown;
  url: unknown;
}): void {
  if (media.mediaType !== "image" && media.mediaType !== "document") {
    throw invalid("mediaType must be image or document");
  }
  requireText(media.url, "url");
}
