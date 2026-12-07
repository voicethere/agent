import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { McpContext } from "./context.js";
import { registerFlowTools } from "./tools/flow.js";
import { createSecretsStore } from "./settings/secrets-store.js";
import { registerProjectTools } from "./tools/project.js";
import { registerSettingsTools } from "./tools/settings.js";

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

export function createVoiceThereMcpServer(base: McpContext): McpServer {
  // One store per session, backed by the project's secrets file (stdio and HTTP alike).
  const store = createSecretsStore(base.root);
  const ctx: McpContext = {
    ...base,
    secretNames: base.secretNames ?? (() => store.list()),
  };
  const server = new McpServer({
    name: "voicethere-agent",
    version: packageVersion(),
  });
  registerProjectTools(server, ctx);
  registerFlowTools(server, ctx);
  registerSettingsTools(server, ctx, store);
  return server;
}
