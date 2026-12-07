import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { McpContext } from "../context.js";
import { BuildFailedError } from "../host/build.js";
import { agentHostFor, type AgentHost } from "../host/agent-host.js";
import { toolError } from "../errors.js";
import type { SecretsStore } from "../settings/secrets-store.js";

/** `chat_send` returns after this long with no new event. */
export const CHAT_QUIET_MS = 1500;
export const CHAT_DEFAULT_WAIT_MS = 30_000;
export const CHAT_MAX_WAIT_MS = 120_000;

type ToolOut = Record<string, unknown>;

function ok(out: ToolOut) {
  return {
    structuredContent: out,
    content: [{ type: "text" as const, text: JSON.stringify(out) }],
  };
}

const eventShape = z.object({
  seq: z.number(),
  at: z.string(),
  type: z.string(),
  text: z.string().optional(),
  payload: z.unknown().optional(),
  reason: z.string().optional(),
});

/**
 * Registers `chat_*` through `server.registerTool` only: the server wraps it to redact
 * secret values from every result.
 */
export function registerAgentChatTools(
  server: McpServer,
  ctx: McpContext,
  store: SecretsStore,
): void {
  const host: AgentHost = agentHostFor(ctx, store);
  // Closing this MCP session (client gone, pairing revoked, server shutdown) stops its agent.
  const owner = {};
  // The MCP session identity: the pairing for HTTP, one fixed id for stdio.
  const callerId = ctx.pairingId ?? "stdio";
  const prevClose = server.server.onclose;
  server.server.onclose = () => {
    prevClose?.();
    void host.stopIfOwner(owner, "mcp_closed");
  };

  const run =
    <A>(fn: (args: A) => Promise<ToolOut>) =>
    async (args: A) => {
      try {
        return ok(await fn(args));
      } catch (err) {
        if (err instanceof BuildFailedError) {
          return {
            isError: true as const,
            content: [
              {
                type: "text" as const,
                text: JSON.stringify({
                  code: err.code,
                  message: err.message,
                  issues: err.issues,
                }),
              },
            ],
          };
        }
        return toolError(err, ctx.log);
      }
    };

  server.registerTool(
    "chat_start",
    {
      title: "Start a text chat",
      description:
        "Build the project agent and run it in a sandboxed child for text chat. One session at a time.",
      inputSchema: {},
      outputSchema: {
        sessionId: z.string(),
        ready: z.boolean(),
        entryPath: z.string(),
      },
    },
    run(async () => ({ ...(await host.start("chat", callerId, owner)) })),
  );

  server.registerTool(
    "chat_send",
    {
      title: "Send a chat message",
      description:
        "Send one chat message and return the agent's events until 1500 ms pass with no new event, or waitMs elapse.",
      inputSchema: {
        text: z.string().min(1).max(8000),
        waitMs: z.number().int().min(100).max(CHAT_MAX_WAIT_MS).optional(),
      },
      outputSchema: {
        events: z.array(eventShape),
        lastSeq: z.number(),
        live: z.boolean(),
      },
    },
    run(async (a: { text: string; waitMs?: number }) => {
      host.assertOwner(callerId);
      const after = host.sendChat(a.text);
      const r = await host.waitForEvents(
        after,
        CHAT_QUIET_MS,
        a.waitMs ?? CHAT_DEFAULT_WAIT_MS,
      );
      return { events: r.events, lastSeq: host.lastSeq(), live: host.live };
    }),
  );

  server.registerTool(
    "chat_events",
    {
      title: "Read chat events",
      description: "Read events of the chat session after a sequence number.",
      inputSchema: {
        afterSeq: z.number().int().min(0).optional(),
        limit: z.number().int().min(1).max(500).optional(),
      },
      outputSchema: {
        events: z.array(eventShape),
        lastSeq: z.number(),
        live: z.boolean(),
      },
    },
    run(async (a: { afterSeq?: number; limit?: number }) => {
      host.assertOwner(callerId);
      return {
        events: host.events(a.afterSeq ?? 0, a.limit),
        lastSeq: host.lastSeq(),
        live: host.live,
      };
    }),
  );

  server.registerTool(
    "chat_stop",
    {
      title: "Stop the chat",
      description: "Stop the running chat session and its agent process.",
      inputSchema: {},
      outputSchema: { stopped: z.boolean() },
    },
    run(async () => {
      host.assertOwner(callerId);
      const was = host.live;
      await host.stop("user_stop");
      return { stopped: was };
    }),
  );
}
