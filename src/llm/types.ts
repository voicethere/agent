export type LlmProviderId = "openai" | "anthropic" | "gemini" | "openrouter";

/** `inputSchema` is a JSON Schema object. */
export interface LlmToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface LlmToolCall {
  id: string;
  name: string;
  input: unknown;
}

export interface LlmToolResult {
  callId: string;
  name: string;
  content: string;
  isError?: boolean;
}

export type LlmImageMimeType = "image/jpeg" | "image/png" | "image/webp";

export interface LlmImage {
  mimeType: LlmImageMimeType;
  data: Uint8Array;
}

/**
 * `providerState` is whatever the adapter needs to replay that assistant turn
 * exactly (Anthropic: the final message `content`; Gemini: the model `parts`).
 * OpenAI and OpenRouter leave it undefined and rebuild from text + toolCalls.
 */
export type LlmMessage =
  | { role: "user"; text: string; images?: LlmImage[] }
  | {
      role: "assistant";
      text: string;
      toolCalls?: LlmToolCall[];
      providerState?: unknown;
    }
  | { role: "tool"; results: LlmToolResult[] };

export type LlmStopReason =
  "end" | "tool_calls" | "max_tokens" | "refusal" | "other";

export type LlmStreamEvent =
  | { type: "text_delta"; text: string }
  | {
      type: "done";
      stopReason: LlmStopReason;
      text: string;
      toolCalls: LlmToolCall[];
      providerState?: unknown;
      usage?: LlmUsage;
    };

/**
 * Token usage for one provider call. `reasoningTokens` is the hidden thinking
 * token count, set only when the provider reports it. OpenAI/OpenRouter
 * (`usage.completion_tokens_details.reasoning_tokens`) and Anthropic
 * (`usage.output_tokens_details.thinking_tokens`) include it in
 * `outputTokens`; Gemini (`usageMetadata.thoughtsTokenCount`) reports it
 * separately from `outputTokens` (`candidatesTokenCount`).
 */
export interface LlmUsage {
  inputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
}

export interface LlmRequest {
  model: string;
  system: string;
  messages: LlmMessage[];
  tools: LlmToolSpec[];
  temperature?: number;
  maxOutputTokens?: number;
  /**
   * `required`: the model must call one of `tools`. `{ name }`: the model must
   * call that tool. Default `auto`.
   */
  toolChoice?: "auto" | "required" | { name: string };
  /**
   * `vendorConfig` of the agent config: extra request keys for the provider's
   * own API, merged under the fields the adapter sets itself (those win).
   * The adapter never reads a key of it.
   */
  vendorConfig?: Record<string, unknown>;
  signal?: AbortSignal;
}

export interface LlmProvider {
  readonly id: LlmProviderId;
  stream(req: LlmRequest): AsyncIterable<LlmStreamEvent>;
}

export interface EmbeddingsRequest {
  model: string;
  inputs: string[];
  /** Output vector length; passed to the provider only when set. */
  dimensions?: number;
  signal?: AbortSignal;
}

export interface EmbeddingsResult {
  /** One vector per input, in input order. Vectors are L2-normalized (unit length), so cosine and inner product agree. */
  vectors: number[][];
  model: string;
  dims: number;
  /** Prompt tokens, when the provider reports them. */
  inputTokens?: number;
}

export interface LlmEmbedder {
  readonly id: LlmProviderId;
  embed(req: EmbeddingsRequest): Promise<EmbeddingsResult>;
}

export type LlmErrorCode =
  | "LLM_PROVIDER_ERROR"
  | "LLM_RATE_LIMITED"
  | "LLM_AUTH_FAILED"
  | "LLM_TIMEOUT"
  | "LLM_ABORTED"
  | "LLM_BAD_REQUEST"
  | "LLM_EMBEDDINGS_UNSUPPORTED"
  /** The flow route classifier got no valid `choose_path` call back. */
  | "LLM_CLASSIFIER_NO_CALL";

/** Safe metadata about a provider failure. Never the vendor's error message. */
export interface LlmProviderErrorDetail {
  /** `error.code` the provider sent (HTTP body or a streamed error chunk). */
  vendorCode?: string | number;
  /** True when the error arrived inside a 200 stream (no HTTP status). */
  stream?: boolean;
}

export class LlmProviderError extends Error {
  readonly vendorCode?: string | number;
  readonly stream?: boolean;
  constructor(
    readonly code: LlmErrorCode,
    message: string,
    readonly status?: number,
    detail: LlmProviderErrorDetail = {},
  ) {
    super(message);
    this.name = "LlmProviderError";
    if (detail.vendorCode !== undefined) this.vendorCode = detail.vendorCode;
    if (detail.stream) this.stream = true;
  }
}

/** One provider SDK adapter. Import it from its own subpath so a bundle carries only the SDKs it uses. */
export interface LlmProviderModule {
  /** Provider ids this module serves (`openai` module serves `openai` and `openrouter`). */
  readonly ids: readonly LlmProviderId[];
  create(opts: {
    id: LlmProviderId;
    apiKey: string;
    baseUrl?: string;
  }): LlmProvider;
  /** Present only when the provider publishes an embeddings API. */
  createEmbedder?(opts: {
    id: LlmProviderId;
    apiKey: string;
    baseUrl?: string;
  }): LlmEmbedder;
}
