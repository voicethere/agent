/** Error codes returned by the local MCP server's tools. */
export type McpErrorCode =
  | "PATH_DENIED"
  | "FILE_TOO_LARGE"
  | "WORKSPACE_TOO_LARGE"
  | "CONFLICT"
  | "INVALID"
  | "NOT_FOUND"
  | "BUILD_FAILED"
  | "BUILD_TIMEOUT"
  | "START_TIMEOUT"
  | "SESSION_NOT_OWNED"
  | "SESSION_ACTIVE"
  | "SESSION_NOT_FOUND"
  | "MODEL_UNKNOWN"
  | "MODEL_MISSING"
  | "DOWNLOAD_FAILED"
  | "CHECKSUM_MISMATCH"
  | "VOICE_HTTP_ONLY"
  | "VOICE_DEPS_MISSING"
  | "VOICE_NOT_READY"
  | "UNSUPPORTED_PROJECT"
  | "INTERNAL";

export class McpToolError extends Error {
  readonly code: McpErrorCode;

  constructor(code: McpErrorCode, message: string) {
    super(message);
    this.name = "McpToolError";
    this.code = code;
  }
}

export interface ToolErrorResult {
  [key: string]: unknown;
  isError: true;
  content: Array<{ type: "text"; text: string }>;
}

/**
 * Maps a thrown value to an MCP tool-execution error result. Unknown errors
 * become a generic `INTERNAL` message; the real error goes to `onInternal`
 * (stderr in the server) and never contains file contents.
 */
export function toolError(
  err: unknown,
  onInternal?: (line: string) => void,
): ToolErrorResult {
  if (err instanceof McpToolError) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify({ code: err.code, message: err.message }),
        },
      ],
    };
  }
  if (onInternal) {
    const name = err instanceof Error ? err.name : typeof err;
    const code =
      err && typeof err === "object" && "code" in err
        ? String((err as { code: unknown }).code)
        : "";
    onInternal(`internal error: ${name}${code ? ` ${code}` : ""}`);
  }
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify({ code: "INTERNAL", message: "Internal error" }),
      },
    ],
  };
}
