import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { McpContext } from "../context.js";
import { toolError } from "../errors.js";
import { getModelManager, resolveModelsDir } from "../models/manager.js";
import type { ModelManager } from "../models/manager.js";

type ToolOut = Record<string, unknown>;

function ok(out: ToolOut) {
  return {
    structuredContent: out,
    content: [{ type: "text" as const, text: JSON.stringify(out) }],
  };
}

/** Redaction happens once for every tool, at server level (see createVoiceThereMcpServer). */
export function registerModelTools(
  server: McpServer,
  ctx: McpContext,
  manager: ModelManager = getModelManager(
    resolveModelsDir(ctx.modelsDir),
    ctx.log,
  ),
): void {
  server.registerTool(
    "models_list",
    {
      description:
        "List the speech models VoiceThere can download for local voice, and whether each is installed.",
      inputSchema: {},
    },
    () => {
      try {
        return ok({ modelsDir: manager.modelsDir, models: manager.list() });
      } catch (err) {
        return toolError(err, ctx.log);
      }
    },
  );
  server.registerTool(
    "models_download",
    {
      description:
        "Download one pinned model by its manifest id. Returns a job id; poll models_download_status.",
      inputSchema: { id: z.string().min(1).max(64) },
    },
    ({ id }) => {
      try {
        return ok({ jobId: manager.start(id) });
      } catch (err) {
        return toolError(err, ctx.log);
      }
    },
  );
  server.registerTool(
    "models_download_status",
    {
      description: "Progress of a model download job.",
      inputSchema: { jobId: z.string().min(1).max(64) },
    },
    ({ jobId }) => {
      try {
        return ok({ ...manager.status(jobId) });
      } catch (err) {
        return toolError(err, ctx.log);
      }
    },
  );
}
