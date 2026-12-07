import { readFileSync } from "node:fs";
import { McpToolError } from "./errors.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { McpContext } from "./context.js";
import { registerFlowTools } from "./tools/flow.js";
import { findPlaceholder, redactDeep } from "./settings/redact.js";
import { createSecretsStore } from "./settings/secrets-store.js";
import type { SecretsStore } from "./settings/secrets-store.js";
import type { ApplyInput, Workspace } from "./workspace.js";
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
    workspace: guardWorkspace(base.workspace, store),
    secretNames: base.secretNames ?? (() => store.list()),
  };
  const server = new McpServer({
    name: "voicethere-agent",
    version: packageVersion(),
  });
  redactEveryToolResult(server, store);
  registerProjectTools(server, ctx);
  registerFlowTools(server, ctx);
  registerSettingsTools(server, ctx, store);
  return server;
}

/**
 * A redacted read must never be written back as its placeholder, so a write
 * whose content holds `[redacted:NAME]` for a stored secret is refused.
 */
function guardWorkspace(ws: Workspace, store: SecretsStore): Workspace {
  const check = (contents: string[]): void => {
    const names = store.list();
    if (names.length === 0) return;
    for (const c of contents) {
      const hit = findPlaceholder(c, names);
      if (hit !== null) {
        throw new McpToolError(
          "INVALID",
          `This content contains a redacted secret ([redacted:${hit}]). Keep secrets in the secrets store and reference them by name.`,
        );
      }
    }
  };
  return Object.assign(Object.create(ws) as Workspace, {
    write(rel: string, content: string, expectedRevision: number) {
      check([content]);
      return ws.write(rel, content, expectedRevision);
    },
    apply(input: ApplyInput) {
      check(input.files.map((f) => f.content));
      return ws.apply(input);
    },
  });
}

/** Wraps registerTool so every result (and tool error) is redacted once, whatever tool made it. */
function redactEveryToolResult(server: McpServer, store: SecretsStore): void {
  const reg = server.registerTool.bind(server) as (...a: unknown[]) => unknown;
  (server as { registerTool: unknown }).registerTool = (
    name: unknown,
    config: unknown,
    cb: (...x: unknown[]) => unknown,
  ) =>
    reg(name, config, async (...a: unknown[]) => {
      const values = store.allValues();
      const res = redactDeep(await cb(...a), values) as {
        structuredContent?: unknown;
        content?: Array<{ type: string; text?: string }>;
      };
      // The text mirrors structuredContent: rebuild it from the redacted object.
      if (res.structuredContent !== undefined && res.content?.[0]?.text) {
        res.content[0].text = JSON.stringify(res.structuredContent);
      }
      return res;
    });
}
