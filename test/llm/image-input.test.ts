import { afterEach, describe, expect, it } from "vitest";
import { createAnthropicProvider } from "../../src/llm/anthropic-provider.js";
import { createGeminiProvider } from "../../src/llm/gemini-provider.js";
import { imageBase64, toLlmImage } from "../../src/llm/image.js";
import { createOpenAiCompatibleProvider } from "../../src/llm/openai-provider.js";
import type { LlmMessage, LlmRequest } from "../../src/llm/types.js";
import {
  collect,
  sseData,
  sseEvent,
  startMock,
  type MockServer,
} from "./mock-server.js";

const BYTES = new Uint8Array([1, 2, 3, 250]);
const B64 = Buffer.from(BYTES).toString("base64");

const req = (messages: LlmMessage[]): LlmRequest => ({
  model: "m",
  system: "s",
  messages,
  tools: [],
});

const OPENAI_SSE =
  sseData({
    id: "c",
    object: "chat.completion.chunk",
    created: 1,
    model: "m",
    choices: [
      {
        index: 0,
        delta: { role: "assistant", content: "ok" },
        finish_reason: "stop",
      },
    ],
  }) + "data: [DONE]\n\n";

const ANTHROPIC_SSE =
  sseEvent("message_start", {
    type: "message_start",
    message: {
      id: "m",
      type: "message",
      role: "assistant",
      model: "m",
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    },
  }) +
  sseEvent("message_delta", {
    type: "message_delta",
    delta: { stop_reason: "end_turn", stop_sequence: null },
    usage: { output_tokens: 1 },
  }) +
  sseEvent("message_stop", { type: "message_stop" });

const GEMINI_SSE = sseData({
  candidates: [
    {
      content: { role: "model", parts: [{ text: "ok" }] },
      finishReason: "STOP",
    },
  ],
});

describe("toLlmImage", () => {
  it("accepts jpeg, png and webp with data, ignoring mime parameters", () => {
    expect(toLlmImage({ mimeType: "image/png", data: BYTES })).toEqual({
      mimeType: "image/png",
      data: BYTES,
    });
    expect(
      toLlmImage({ mimeType: "image/JPEG; q=1", data: BYTES })?.mimeType,
    ).toBe("image/jpeg");
  });
  it("returns undefined without data, with empty data, or for other mimes", () => {
    expect(toLlmImage(undefined)).toBeUndefined();
    expect(toLlmImage({ mimeType: "image/png" })).toBeUndefined();
    expect(
      toLlmImage({ mimeType: "image/png", data: new Uint8Array() }),
    ).toBeUndefined();
    expect(toLlmImage({ mimeType: "audio/ogg", data: BYTES })).toBeUndefined();
    expect(toLlmImage({ mimeType: "image/gif", data: BYTES })).toBeUndefined();
  });
  it("keeps image/webp as the mime type", () => {
    expect(toLlmImage({ mimeType: "image/webp", data: BYTES })?.mimeType).toBe(
      "image/webp",
    );
  });

  it("encodes a subarray with a non-zero byteOffset from its own bytes", () => {
    const all = new Uint8Array([0, 1, 2, 3, 250]);
    const image = toLlmImage({ mimeType: "image/png", data: all.subarray(1) })!;
    expect(imageBase64(image)).toBe(
      Buffer.from([1, 2, 3, 250]).toString("base64"),
    );
  });
});

describe("image input per adapter", () => {
  let mock: MockServer | undefined;
  afterEach(async () => {
    await mock?.close();
    mock = undefined;
  });
  const image = { mimeType: "image/jpeg" as const, data: BYTES };

  for (const id of ["openai", "openrouter"] as const) {
    it(`${id}: one image becomes text + image_url data URL`, async () => {
      mock = await startMock([{ sse: OPENAI_SSE }]);
      const p = createOpenAiCompatibleProvider({
        id,
        apiKey: "k",
        baseUrl: mock.baseUrl,
      });
      await collect(
        p.stream(
          req([{ role: "user", text: "what is this", images: [image] }]),
        ),
      );
      expect(mock.requests[0].body.messages[1]).toEqual({
        role: "user",
        content: [
          { type: "text", text: "what is this" },
          {
            type: "image_url",
            image_url: { url: `data:image/jpeg;base64,${B64}` },
          },
        ],
      });
    });

    it(`${id}: no images keeps content a plain string; empty text drops the text part`, async () => {
      mock = await startMock([{ sse: OPENAI_SSE }, { sse: OPENAI_SSE }]);
      const p = createOpenAiCompatibleProvider({
        id,
        apiKey: "k",
        baseUrl: mock.baseUrl,
      });
      await collect(p.stream(req([{ role: "user", text: "hi" }])));
      await collect(
        p.stream(req([{ role: "user", text: "", images: [image] }])),
      );
      expect(mock.requests[0].body.messages[1]).toEqual({
        role: "user",
        content: "hi",
      });
      expect(mock.requests[1].body.messages[1].content).toEqual([
        {
          type: "image_url",
          image_url: { url: `data:image/jpeg;base64,${B64}` },
        },
      ]);
    });
  }

  it("anthropic: image block first, then text; unchanged without images", async () => {
    mock = await startMock([
      { sse: ANTHROPIC_SSE },
      { sse: ANTHROPIC_SSE },
      { sse: ANTHROPIC_SSE },
    ]);
    const p = createAnthropicProvider({ apiKey: "k", baseUrl: mock.baseUrl });
    await collect(
      p.stream(req([{ role: "user", text: "look", images: [image] }])),
    );
    await collect(p.stream(req([{ role: "user", text: "hi" }])));
    await collect(p.stream(req([{ role: "user", text: "", images: [image] }])));
    const block = {
      type: "image",
      source: { type: "base64", media_type: "image/jpeg", data: B64 },
    };
    expect(mock.requests[0].body.messages[0]).toEqual({
      role: "user",
      content: [block, { type: "text", text: "look" }],
    });
    expect(mock.requests[1].body.messages[0]).toEqual({
      role: "user",
      content: "hi",
    });
    expect(mock.requests[2].body.messages[0].content).toEqual([block]);
  });

  it("gemini: inlineData part first, then text; unchanged without images", async () => {
    mock = await startMock([
      { sse: GEMINI_SSE },
      { sse: GEMINI_SSE },
      { sse: GEMINI_SSE },
    ]);
    const p = createGeminiProvider({ apiKey: "k", baseUrl: mock.baseUrl });
    await collect(
      p.stream(req([{ role: "user", text: "look", images: [image] }])),
    );
    await collect(p.stream(req([{ role: "user", text: "hi" }])));
    await collect(p.stream(req([{ role: "user", text: "", images: [image] }])));
    const part = { inlineData: { mimeType: "image/jpeg", data: B64 } };
    expect(mock.requests[0].body.contents[0]).toEqual({
      role: "user",
      parts: [part, { text: "look" }],
    });
    expect(mock.requests[1].body.contents[0]).toEqual({
      role: "user",
      parts: [{ text: "hi" }],
    });
    expect(mock.requests[2].body.contents[0].parts).toEqual([part]);
  });
});
