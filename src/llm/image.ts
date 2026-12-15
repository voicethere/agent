import type { LlmImage, LlmImageMimeType } from "./types.js";

const IMAGE_MIME_TYPES: readonly string[] = [
  "image/jpeg",
  "image/png",
  "image/webp",
];

/**
 * Turns inbound message media into a model input image. Returns undefined
 * when there is no data, it is empty, or the mime type (parameters ignored)
 * is not JPEG, PNG or WebP.
 */
export function toLlmImage(
  media: { mimeType: string; data?: Uint8Array } | undefined,
): LlmImage | undefined {
  if (!media?.data || media.data.length === 0) return undefined;
  const base = media.mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!IMAGE_MIME_TYPES.includes(base)) return undefined;
  return { mimeType: base as LlmImageMimeType, data: media.data };
}

export function imageBase64(image: LlmImage): string {
  return Buffer.from(
    image.data.buffer,
    image.data.byteOffset,
    image.data.byteLength,
  ).toString("base64");
}
