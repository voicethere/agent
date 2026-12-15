import type { Content, GoogleGenAI, Part } from "@google/genai";
import type {
  EmbeddingsRequest,
  EmbeddingsResult,
  LlmEmbedder,
  LlmMessage,
  LlmProvider,
  LlmRequest,
  LlmStopReason,
  LlmUsage,
  LlmStreamEvent,
  LlmToolCall,
} from "./types.js";
import { lazy, loadPeerSdk } from "./peer-sdk.js";
import { imageBase64 } from "./image.js";

export interface GeminiConfig {
  apiKey: string;
  baseUrl?: string;
}

function toContents(messages: LlmMessage[]): Content[] {
  const out: Content[] = [];
  for (const m of messages) {
    if (m.role === "user") {
      if (m.images && m.images.length > 0) {
        out.push({
          role: "user",
          parts: [
            ...m.images.map((img) => ({
              inlineData: { mimeType: img.mimeType, data: imageBase64(img) },
            })),
            ...(m.text ? [{ text: m.text }] : []),
          ],
        });
      } else {
        out.push({ role: "user", parts: [{ text: m.text }] });
      }
    } else if (m.role === "assistant") {
      const parts: Part[] = (m.providerState as Part[] | undefined) ?? [
        ...(m.text ? [{ text: m.text }] : []),
        ...(m.toolCalls ?? []).map((c) => ({
          functionCall: {
            id: c.id,
            name: c.name,
            args: (c.input ?? {}) as Record<string, unknown>,
          },
        })),
      ];
      out.push({ role: "model", parts });
    } else {
      out.push({
        role: "user",
        parts: m.results.map((r) => ({
          functionResponse: {
            id: r.callId,
            name: r.name,
            response: r.isError ? { error: r.content } : { output: r.content },
          },
        })),
      });
    }
  }
  return out;
}

function mapFinish(
  reason: string | undefined,
  hasCalls: boolean,
): LlmStopReason {
  switch (reason) {
    case "STOP":
      return hasCalls ? "tool_calls" : "end";
    case "MAX_TOKENS":
      return "max_tokens";
    case "SAFETY":
    case "PROHIBITED_CONTENT":
    case "BLOCKLIST":
      return "refusal";
    default:
      return hasCalls ? "tool_calls" : "other";
  }
}

/**
 * The `@google/genai` SDK is an optional peer: it is loaded when the provider is first
 * used, so a bundle that imports this module still loads without it.
 */
function geminiClient(config: GeminiConfig): () => Promise<{
  ai: GoogleGenAI;
  FunctionCallingConfigMode: typeof import("@google/genai").FunctionCallingConfigMode;
}> {
  return lazy(async () => {
    const sdk = await loadPeerSdk(
      "@google/genai",
      "gemini",
      () => import("@google/genai"),
    );
    return {
      ai: new sdk.GoogleGenAI({
        apiKey: config.apiKey,
        ...(config.baseUrl ? { httpOptions: { baseUrl: config.baseUrl } } : {}),
      }),
      FunctionCallingConfigMode: sdk.FunctionCallingConfigMode,
    };
  });
}

export function createGeminiProvider(config: GeminiConfig): LlmProvider {
  const gemini = geminiClient(config);
  return {
    id: "gemini",
    async *stream(req: LlmRequest): AsyncIterable<LlmStreamEvent> {
      const { ai, FunctionCallingConfigMode } = await gemini();
      const stream = await ai.models.generateContentStream({
        model: req.model,
        contents: toContents(req.messages),
        config: {
          ...(req.vendorConfig ?? {}),
          systemInstruction: req.system,
          tools: req.tools.length
            ? [
                {
                  functionDeclarations: req.tools.map((t) => ({
                    name: t.name,
                    description: t.description,
                    parametersJsonSchema: t.inputSchema,
                  })),
                },
              ]
            : undefined,
          ...(req.tools.length && req.toolChoice === "required"
            ? {
                toolConfig: {
                  functionCallingConfig: {
                    mode: FunctionCallingConfigMode.ANY,
                  },
                },
              }
            : {}),
          ...(req.tools.length &&
          typeof req.toolChoice === "object" &&
          req.toolChoice !== null
            ? {
                toolConfig: {
                  functionCallingConfig: {
                    mode: FunctionCallingConfigMode.ANY,
                    allowedFunctionNames: [req.toolChoice.name],
                  },
                },
              }
            : {}),
          temperature: req.temperature,
          maxOutputTokens: req.maxOutputTokens,
          abortSignal: req.signal,
        },
      });
      let text = "";
      const parts: Part[] = [];
      const toolCalls: LlmToolCall[] = [];
      let finish: string | undefined;
      let usage: LlmUsage | undefined;
      for await (const chunk of stream) {
        const cand = chunk.candidates?.[0];
        for (const p of cand?.content?.parts ?? []) {
          parts.push(p);
          if (p.functionCall) {
            toolCalls.push({
              id: p.functionCall.id ?? `gemini-${toolCalls.length}`,
              name: p.functionCall.name ?? "",
              input: p.functionCall.args ?? {},
            });
          } else if (typeof p.text === "string" && p.text && !p.thought) {
            text += p.text;
            yield { type: "text_delta", text: p.text };
          }
        }
        if (cand?.finishReason) finish = cand.finishReason;
        if (chunk.usageMetadata) {
          const thoughts = chunk.usageMetadata.thoughtsTokenCount;
          usage = {
            inputTokens: chunk.usageMetadata.promptTokenCount,
            outputTokens: chunk.usageMetadata.candidatesTokenCount,
            ...(typeof thoughts === "number"
              ? { reasoningTokens: thoughts }
              : {}),
          };
        }
      }
      yield {
        type: "done",
        stopReason: mapFinish(finish, toolCalls.length > 0),
        text,
        toolCalls,
        providerState: parts,
        ...(usage ? { usage } : {}),
      };
    },
  };
}

/**
 * Embeddings through `ai.models.embedContent` (`EmbedContentParameters`:
 * `model`, `contents`, `config.outputDimensionality`, `config.abortSignal`;
 * `EmbedContentResponse.embeddings[].values`). The Gemini API reports no
 * token count for embeddings, so `inputTokens` is never set.
 */
export function createGeminiEmbedder(config: GeminiConfig): LlmEmbedder {
  const gemini = geminiClient(config);
  return {
    id: "gemini",
    async embed(req: EmbeddingsRequest): Promise<EmbeddingsResult> {
      const { ai } = await gemini();
      const res = await ai.models.embedContent({
        model: req.model,
        contents: req.inputs,
        config: {
          ...(req.dimensions ? { outputDimensionality: req.dimensions } : {}),
          abortSignal: req.signal,
        },
      });
      const vectors = (res.embeddings ?? []).map((e) => e.values ?? []);
      return {
        vectors,
        model: req.model,
        dims: vectors[0]?.length ?? 0,
      };
    },
  };
}
