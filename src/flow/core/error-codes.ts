import type { LlmErrorCode } from "../../llm/types.js";

const LLM_PROVIDER_CODES: Record<LlmErrorCode, true> = {
  LLM_PROVIDER_ERROR: true,
  LLM_RATE_LIMITED: true,
  LLM_AUTH_FAILED: true,
  LLM_TIMEOUT: true,
  LLM_ABORTED: true,
  LLM_BAD_REQUEST: true,
  LLM_EMBEDDINGS_UNSUPPORTED: true,
  LLM_CLASSIFIER_NO_CALL: true,
};

/**
 * Every error code the flow engine itself reports for a node error (through
 * `fail()`, `unwind`, the effect-failure path or the step limit). A code
 * outside this set (and outside `HTTP_<status>`) can come from a customer
 * tool, a custom provider or a vendor SDK and may carry customer text, so it
 * is reported as `EXTERNAL`.
 */
export const FLOW_ENGINE_ERROR_CODES: ReadonlySet<string> = new Set([
  "FLOW_EFFECT_ERROR",
  "FLOW_STEP_LIMIT",
  "FLOW_LOOP_TIMES",
  "FLOW_SECRET_MISSING",
  "FLOW_LANGUAGE_INVALID",
  "FLOW_NODE_UNSUPPORTED_ON_CHANNEL",
  "FLOW_TRIGGER_ENTRY_MISSING",
  "MSG_SEND_FAILED",
  // From the messaging runtime (`MessagingError`): fixed codes, no customer text.
  "MSG_INVALID_MESSAGE",
  "MSG_UNSUPPORTED_ON_CHANNEL",
  "MSG_NO_COMMENT",
  "MSG_SESSION_ENDED",
  "MSG_SEND_TIMEOUT",
  "MSG_VOICE_RATE_LIMITED",
  "MSG_VOICE_KEY_INVALID",
  "MSG_VOICE_TIMEOUT",
  "MSG_VOICE_NOT_AVAILABLE",
  "MSG_MEDIA_UPLOAD_FAILED",
  "LANGUAGE_SWITCH_FAILED",
  "ROUTE_TIMEOUT",
  "ROUTE_ERROR",
  "LLM_NO_RESULT",
  "LLM_ERROR",
  ...Object.keys(LLM_PROVIDER_CODES),
  "HTTP_TIMEOUT",
  "HTTP_NETWORK",
  "HTTP_RESPONSE_TOO_LARGE",
  "HTTP_REDIRECT_BLOCKED",
  "MCP_TIMEOUT",
  "MCP_ERROR",
  "MCP_TOOL_ERROR",
  "TOOL_TIMEOUT",
  "TOOL_ERROR",
  "TOOL_FAILED",
]);

/** The code to report for a node error: the engine's own, else `EXTERNAL`. */
export function reportableFlowErrorCode(code: string): string {
  return FLOW_ENGINE_ERROR_CODES.has(code) || /^HTTP_[1-9]\d{2}$/.test(code)
    ? code
    : "EXTERNAL";
}
