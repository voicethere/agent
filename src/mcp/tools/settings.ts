import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { validateFlow } from "../../flow/core/index.js";
import type { McpContext } from "../context.js";
import { McpToolError, toolError } from "../errors.js";
import { locateFlowFiles } from "../flow-locate.js";
import {
  referencedSecrets,
  validateSettings,
} from "../settings/project-settings.js";
import { redactSecrets } from "../settings/redact.js";
import { SECRET_NAME_RE } from "../settings/secrets-store.js";
import type { SecretsStore } from "../settings/secrets-store.js";

export const SETTINGS_FILE = "voicethere.project.json";

type ToolOut = Record<string, unknown>;

/** Every tool result and error text passes through `redactSecrets` before it leaves the process. */
function ok(store: SecretsStore, out: ToolOut) {
  const text = redactSecrets(JSON.stringify(out), store.allValues());
  return {
    structuredContent: JSON.parse(text) as ToolOut,
    content: [{ type: "text" as const, text }],
  };
}

function wrap<A>(
  ctx: McpContext,
  store: SecretsStore,
  fn: (args: A) => ToolOut,
) {
  return (args: A) => {
    try {
      return ok(store, fn(args));
    } catch (err) {
      const res = toolError(err, ctx.log);
      const values = store.allValues();
      return {
        ...res,
        content: res.content.map((c) => ({
          ...c,
          text: redactSecrets(c.text, values),
        })),
      };
    }
  };
}

function readSettings(ctx: McpContext): {
  raw: unknown;
  readable: boolean;
} {
  let text: string;
  try {
    text = ctx.workspace.readContent(SETTINGS_FILE);
  } catch (err) {
    if (err instanceof McpToolError && err.code === "NOT_FOUND") {
      return { raw: { version: 1 }, readable: true };
    }
    throw err;
  }
  try {
    return { raw: JSON.parse(text) as unknown, readable: true };
  } catch {
    return { raw: null, readable: false };
  }
}

/**
 * `AGENT_*` secrets the flow declares, found through the validator's
 * FLOW_SECRET_MISSING errors when it runs with no known project secrets.
 */
function flowSecretNames(ctx: McpContext): string[] {
  const files = ctx.workspace.exportAll().files;
  const located = locateFlowFiles(files);
  if (!located) return [];
  const flow = files.find((f) => f.path === located.flowPath);
  if (!flow) return [];
  let doc: unknown;
  try {
    doc = JSON.parse(flow.content);
  } catch {
    return [];
  }
  const result = validateFlow(doc, { projectSecrets: [] });
  if (result.ok) return [];
  const names = new Set<string>();
  for (const e of result.errors) {
    if (e.code !== "FLOW_SECRET_MISSING") continue;
    const m = /^Secret "([^"]+)"/.exec(e.message);
    if (m?.[1]?.startsWith("AGENT_")) names.add(m[1]);
  }
  return [...names];
}

export function registerSettingsTools(
  server: McpServer,
  ctx: McpContext,
  store: SecretsStore,
): void {
  const ws = ctx.workspace;
  const issueSchema = z.object({
    code: z.string(),
    message: z.string(),
    path: z.string().optional(),
  });

  server.registerTool(
    "settings_get",
    {
      title: "Get project settings",
      description:
        "Read voicethere.project.json (voice, environment, secret names). A missing file reads as the default {version: 1}.",
      inputSchema: {},
      outputSchema: {
        revision: z.number(),
        settings: z.unknown(),
        issues: z.array(issueSchema),
      },
      annotations: { readOnlyHint: true },
    },
    wrap(ctx, store, () => {
      const { raw, readable } = readSettings(ctx);
      if (!readable) {
        return {
          revision: ws.revision(),
          settings: null,
          issues: [
            { code: "SYNTAX", message: `${SETTINGS_FILE} is not valid JSON` },
          ],
        };
      }
      const v = validateSettings(raw);
      return {
        revision: ws.revision(),
        settings: raw,
        issues: v.ok ? [] : v.issues,
      };
    }),
  );

  server.registerTool(
    "settings_update",
    {
      title: "Update project settings",
      description:
        "Replace voicethere.project.json. Schema-invalid settings are rejected and nothing is written.",
      inputSchema: {
        expectedRevision: z.number().int().min(0),
        settings: z.unknown(),
      },
      outputSchema: { revision: z.number(), issues: z.array(issueSchema) },
    },
    wrap(
      ctx,
      store,
      (args: { expectedRevision: number; settings: unknown }) => {
        const v = validateSettings(args.settings);
        if (!v.ok) {
          throw new McpToolError(
            "INVALID",
            `Settings are invalid: ${v.issues
              .map((i) => `${i.path ?? ""} ${i.message}`.trim())
              .join("; ")
              .slice(0, 1000)}`,
          );
        }
        const revision = ws.write(
          SETTINGS_FILE,
          `${JSON.stringify(v.settings, null, 2)}\n`,
          args.expectedRevision,
        );
        return { revision, issues: [] };
      },
    ),
  );

  server.registerTool(
    "secrets_list",
    {
      title: "List secrets",
      description:
        "Names of the stored secrets and whether each is set, plus the names the settings and the flow need. Values are never returned.",
      inputSchema: {},
      outputSchema: {
        secrets: z.array(z.object({ name: z.string(), set: z.boolean() })),
        required: z.array(z.string()),
      },
      annotations: { readOnlyHint: true },
    },
    wrap(ctx, store, () => {
      const stored = new Set(store.list());
      const required = new Set<string>();
      const { raw } = readSettings(ctx);
      const v = validateSettings(raw);
      if (v.ok) for (const n of referencedSecrets(v.settings)) required.add(n);
      for (const n of flowSecretNames(ctx)) required.add(n);
      const names = [...new Set([...stored, ...required])].sort();
      return {
        secrets: names.map((name) => ({ name, set: stored.has(name) })),
        required: [...required].sort(),
      };
    }),
  );

  server.registerTool(
    "secrets_set",
    {
      title: "Set a secret",
      description:
        "Store a secret value in the local, git-ignored secrets file. The value is never returned.",
      inputSchema: {
        name: z.string().regex(SECRET_NAME_RE),
        value: z.string().min(1).max(4096),
      },
      outputSchema: { name: z.string(), set: z.literal(true) },
    },
    wrap(ctx, store, (args: { name: string; value: string }) => {
      store.set(args.name, args.value);
      return { name: args.name, set: true };
    }),
  );

  server.registerTool(
    "secrets_delete",
    {
      title: "Delete a secret",
      description: "Remove a secret from the local secrets file.",
      inputSchema: { name: z.string().regex(SECRET_NAME_RE) },
      outputSchema: { name: z.string(), set: z.literal(false) },
    },
    wrap(ctx, store, (args: { name: string }) => {
      store.delete(args.name);
      return { name: args.name, set: false };
    }),
  );
}
