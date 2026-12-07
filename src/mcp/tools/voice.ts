import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { McpContext } from "../context.js";
import { McpToolError, toolError } from "../errors.js";
import { agentHostFor } from "../host/agent-host.js";
import type { SecretsStore } from "../settings/secrets-store.js";
import {
  type VoiceHost,
  type VoiceHostDeps,
  voiceHostFor,
} from "../voice/voice-host.js";

type ToolOut = Record<string, unknown>;

function ok(out: ToolOut) {
  return {
    structuredContent: out,
    content: [{ type: "text" as const, text: JSON.stringify(out) }],
  };
}

/**
 * Registers `voice_*` through `server.registerTool` only: the server wraps it to redact
 * secret values from every result, custom error bodies included.
 * `deps` is for tests (mock providers, a fake stack); it applies when the root's host is created.
 */
export function registerVoiceTools(
  server: McpServer,
  ctx: McpContext,
  store: SecretsStore,
  deps?: VoiceHostDeps,
): void {
  const agentHost = agentHostFor(ctx, store);
  const host: VoiceHost = voiceHostFor(ctx, agentHost, store, deps);
  const owner = {};
  const callerId = ctx.pairingId ?? "stdio";
  const prevClose = server.server.onclose;
  server.server.onclose = () => {
    prevClose?.();
    if (ctx.pairingId && host.pairingId === ctx.pairingId) {
      void host.stopForPairing(ctx.pairingId, "mcp_closed");
    }
  };

  const run =
    <A>(fn: (args: A) => Promise<ToolOut>) =>
    async (args: A) => {
      try {
        return ok(await fn(args));
      } catch (err) {
        const missing = (err as { missing?: unknown }).missing;
        if (err instanceof McpToolError && missing !== undefined) {
          return {
            isError: true as const,
            content: [
              {
                type: "text" as const,
                text: JSON.stringify({
                  code: err.code,
                  message: err.message,
                  missing,
                }),
              },
            ],
          };
        }
        return toolError(err, ctx.log);
      }
    };

  server.registerTool(
    "voice_config_get",
    {
      title: "Read the local voice config",
      description:
        "Resolve the project's voice settings for a local call: providers, and the missing secrets, models and packages.",
      inputSchema: {},
      outputSchema: {
        ready: z.boolean(),
        stt: z.object({ provider: z.string(), model: z.string().optional() }),
        tts: z.object({ provider: z.string(), voice: z.string().optional() }),
        languageId: z.object({
          enabled: z.boolean(),
          allowlist: z.array(z.string()).optional(),
        }),
        missing: z.object({
          secrets: z.array(z.string()),
          models: z.array(z.string()),
          packages: z.array(z.string()),
        }),
      },
    },
    run(async () => ({ ...(await host.config()) })),
  );

  server.registerTool(
    "voice_session_start",
    {
      title: "Start a local voice session",
      description:
        "Start the project agent with local speech and return the signaling URL and join token for the dashboard. HTTP pairings only.",
      inputSchema: {},
      outputSchema: {
        sessionId: z.string(),
        roomId: z.string(),
        signalingUrl: z.string(),
        joinToken: z.string(),
        iceServers: z.array(z.unknown()),
        expiresAt: z.string(),
      },
    },
    run(async () => ({
      ...(await host.start(
        {
          id: callerId,
          transport: ctx.transport,
          ...(ctx.pairingId ? { pairingId: ctx.pairingId } : {}),
        },
        owner,
      )),
    })),
  );

  server.registerTool(
    "voice_session_stop",
    {
      title: "Stop the local voice session",
      description:
        "Stop the voice session, its agent process and its signaling socket.",
      inputSchema: { sessionId: z.string().min(1).max(64) },
      outputSchema: { stopped: z.boolean() },
    },
    run(async (a: { sessionId: string }) => ({
      stopped: await host.stop(callerId, a.sessionId, "user_stop"),
    })),
  );
}
