import { agentLog, getSessionUser } from "../../runtime.js";
import type {
  AgentHandlers,
  RealtimeEventContext,
  RealtimeToolCallContext,
  RealtimeToolResult,
} from "../../runtime.js";
import { ToolRegistry } from "../mcp/tool-registry.js";
import type { CustomTool } from "../mcp/tool-registry.js";

/** Optional hooks of a realtime agent. A hook that throws is logged and ignored. */
export interface RealtimeAgentHooks {
  /** The caller's finished sentence, as transcribed by the realtime model. */
  onUserTranscript?(
    text: string,
    ctx: { sessionId: string },
  ): void | Promise<void>;
  /** The agent's finished reply, as transcribed by the realtime model. */
  onAgentTranscript?(
    text: string,
    ctx: { sessionId: string },
  ): void | Promise<void>;
  /** The caller cut the agent off. */
  onInterrupted?(ctx: { sessionId: string }): void | Promise<void>;
  /** The realtime session reported an error. */
  onError?(
    error: { code?: string; message?: string },
    ctx: { sessionId: string },
  ): void | Promise<void>;
}

export interface CreateRealtimeAgentOptions {
  /** System instructions of the realtime model. */
  instructions: string;
  /** Tools the model may call, made with `defineTool`. */
  tools?: CustomTool[];
  hooks?: RealtimeAgentHooks;
  /** Per-call tool timeout in ms (default 15000). */
  toolTimeoutMs?: number;
}

const DEFAULT_TOOL_TIMEOUT_MS = 15_000;

/**
 * Speech-to-speech agent. The runner runs the vendor realtime voice model; this
 * agent gives it instructions and tools and runs the tool calls it forwards.
 * Pass the result to `defineAgent`.
 *
 * The tool list is fixed at session start. A `requiresVerifiedUser` tool is only
 * offered to a session whose user is verified at that moment, and every call is
 * checked again.
 */
export function createRealtimeAgent(
  opts: CreateRealtimeAgentOptions,
): AgentHandlers {
  const timeoutMs = opts.toolTimeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS;
  const registry = new ToolRegistry({
    log: (level, message, fields) => agentLog(level, message, fields ?? {}),
  });
  for (const tool of opts.tools ?? []) registry.addCustomTool(tool);
  const hooks = opts.hooks ?? {};

  async function safe(
    name: string,
    sessionId: string,
    fn: () => void | Promise<void>,
  ): Promise<void> {
    try {
      await fn();
    } catch (err) {
      agentLog(
        "error",
        `realtime hook ${name} failed`,
        { error: err instanceof Error ? err.message : "error" },
        sessionId,
      );
    }
  }

  return {
    realtime: ({ user }) => ({
      instructions: opts.instructions,
      tools: registry.list({ user }).map(({ spec }) => ({
        name: spec.name,
        description: spec.description,
        inputSchema: spec.inputSchema,
      })),
    }),

    async onRealtimeToolCall(
      call: RealtimeToolCallContext,
    ): Promise<RealtimeToolResult> {
      let args: unknown = {};
      if (call.arguments.trim() !== "") {
        try {
          args = JSON.parse(call.arguments) as unknown;
        } catch {
          return { output: "tool arguments are not valid JSON", isError: true };
        }
      }
      try {
        const user = getSessionUser(call.sessionId);
        const r = await registry.call(call.name, args, {
          timeoutMs,
          sessionId: call.sessionId,
          callId: call.callId,
          ...(user ? { user } : {}),
        });
        return { output: r.content, isError: r.isError };
      } catch (err) {
        return {
          output: err instanceof Error ? err.message : "tool failed",
          isError: true,
        };
      }
    },

    async onRealtimeEvent(e: RealtimeEventContext): Promise<void> {
      const ctx = { sessionId: e.sessionId };
      switch (e.kind) {
        case "user_transcript_final":
          if (hooks.onUserTranscript)
            await safe("onUserTranscript", e.sessionId, () =>
              hooks.onUserTranscript!(e.text ?? "", ctx),
            );
          break;
        case "agent_transcript_final":
          if (hooks.onAgentTranscript)
            await safe("onAgentTranscript", e.sessionId, () =>
              hooks.onAgentTranscript!(e.text ?? "", ctx),
            );
          break;
        case "interrupted":
          if (hooks.onInterrupted)
            await safe("onInterrupted", e.sessionId, () =>
              hooks.onInterrupted!(ctx),
            );
          break;
        case "error":
          if (hooks.onError)
            await safe("onError", e.sessionId, () =>
              hooks.onError!(
                {
                  ...(e.code !== undefined ? { code: e.code } : {}),
                  ...(e.message !== undefined ? { message: e.message } : {}),
                },
                ctx,
              ),
            );
          break;
        default:
          break;
      }
    },
  };
}
