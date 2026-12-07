import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { McpContext } from "./context.js";
import { registerFlowTools } from "./tools/flow.js";
import { registerProjectTools } from "./tools/project.js";

export function packageVersion(): string {
  try {
    const raw = readFileSync(
      new URL("../../package.json", import.meta.url),
      "utf8",
    );
    const v = (JSON.parse(raw) as { version?: unknown }).version;
    return typeof v === "string" ? v : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export function createVoiceThereMcpServer(ctx: McpContext): McpServer {
  const server = new McpServer({
    name: "voicethere-agent",
    version: packageVersion(),
  });
  registerProjectTools(server, ctx);
  registerFlowTools(server, ctx);
  return server;
}
