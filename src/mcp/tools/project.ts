import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { McpContext } from "../context.js";
import { toolError } from "../errors.js";
import { packageVersion } from "../server.js";

type ToolOut = Record<string, unknown>;

function ok(out: ToolOut) {
  return {
    structuredContent: out,
    content: [{ type: "text" as const, text: JSON.stringify(out) }],
  };
}

function wrap<A>(ctx: McpContext, fn: (args: A) => ToolOut | Promise<ToolOut>) {
  return async (args: A) => {
    try {
      return ok(await fn(args));
    } catch (err) {
      return toolError(err, ctx.log);
    }
  };
}

const relPath = z.string().min(1).max(512);
const MAX_SCAN_BYTES = 1024 * 1024;

type Kind = "flow" | "llm" | "code" | "none";

export function detect(ctx: McpContext): {
  kind: Kind;
  entryPath: string | null;
  unsupported: string[];
} {
  const files = ctx.workspace.list();
  const names = new Set(files.map((f) => f.path));
  const agents = files.filter(
    (f) => f.path.split("/").length <= 4 && /(^|\/)agent\.ts$/.test(f.path),
  );
  const text = (p: string): string => {
    try {
      return ctx.workspace.readContent(p);
    } catch {
      return "";
    }
  };
  const sibling = (agent: string, name: string): string =>
    agent.includes("/")
      ? `${agent.slice(0, agent.lastIndexOf("/"))}/${name}`
      : name;
  let kind: Kind = "none";
  let entryPath: string | null = null;
  const pick = (marker: string, jsonName: string | null, k: Kind): boolean => {
    for (const a of agents) {
      if (!text(a.path).includes(marker)) continue;
      if (jsonName && !names.has(sibling(a.path, jsonName))) continue;
      kind = k;
      entryPath = a.path;
      return true;
    }
    return false;
  };
  pick("createFlowAgent(", "voicethere.flow.json", "flow") ||
    pick("createLlmAgent(", "voicethere.llm.json", "llm") ||
    pick("defineAgent(", null, "code");

  const unsupported: string[] = [];
  const gameSync =
    /(?:from|import)\s*["'][^"']*(templates\/game-sync|redis-sync)/;
  for (const f of files) {
    if (!/\.(ts|tsx|js|mjs)$/.test(f.path) || f.size > MAX_SCAN_BYTES) continue;
    if (gameSync.test(text(f.path))) {
      unsupported.push("GAME_SYNC");
      break;
    }
  }
  return { kind, entryPath, unsupported };
}

export function registerProjectTools(server: McpServer, ctx: McpContext): void {
  const ws = ctx.workspace;

  server.registerTool(
    "project_info",
    {
      title: "Project info",
      description:
        "Describe the local project: kind (flow, llm, code or none), entry file, agent version, revision, unsupported features and the cloud link.",
      inputSchema: {},
      outputSchema: {
        name: z.string(),
        kind: z.enum(["flow", "llm", "code", "none"]),
        entryPath: z.string().nullable(),
        agentVersion: z.string(),
        revision: z.number(),
        unsupported: z.array(z.string()),
        link: z
          .object({ projectId: z.string(), cloudRevision: z.number() })
          .nullable(),
      },
      annotations: { readOnlyHint: true },
    },
    wrap(ctx, () => {
      const d = detect(ctx);
      return {
        name: ws.root.split(/[\\/]/).filter(Boolean).pop() ?? "project",
        kind: d.kind,
        entryPath: d.entryPath,
        agentVersion: packageVersion(),
        revision: ws.revision(),
        unsupported: d.unsupported,
        link: ws.readLink(),
      };
    }),
  );

  server.registerTool(
    "project_list_files",
    {
      title: "List project files",
      description: "List tracked project files (at most 2000) with sizes.",
      inputSchema: {},
      outputSchema: {
        revision: z.number(),
        files: z.array(z.object({ path: z.string(), size: z.number() })),
      },
      annotations: { readOnlyHint: true },
    },
    wrap(ctx, () => {
      const files = ws.list();
      return { revision: ws.revision(), files };
    }),
  );

  server.registerTool(
    "project_read_file",
    {
      title: "Read a project file",
      description: "Read one utf-8 project file (at most 1 MiB).",
      inputSchema: { path: relPath },
      outputSchema: {
        path: z.string(),
        content: z.string(),
        revision: z.number(),
      },
      annotations: { readOnlyHint: true },
    },
    wrap(ctx, ({ path }: { path: string }) => ws.read(path)),
  );

  server.registerTool(
    "project_write_file",
    {
      title: "Write a project file",
      description:
        "Create or replace one project file. Fails with CONFLICT when expectedRevision is stale.",
      inputSchema: {
        path: relPath,
        content: z.string().max(1024 * 1024),
        expectedRevision: z.number().int().min(0),
      },
      outputSchema: { revision: z.number() },
    },
    wrap(
      ctx,
      ({
        path,
        content,
        expectedRevision,
      }: {
        path: string;
        content: string;
        expectedRevision: number;
      }) => ({ revision: ws.write(path, content, expectedRevision) }),
    ),
  );

  server.registerTool(
    "project_delete_file",
    {
      title: "Delete a project file",
      description:
        "Delete one project file. Fails with CONFLICT when expectedRevision is stale.",
      inputSchema: { path: relPath, expectedRevision: z.number().int().min(0) },
      outputSchema: { revision: z.number() },
      annotations: { destructiveHint: true },
    },
    wrap(
      ctx,
      ({
        path,
        expectedRevision,
      }: {
        path: string;
        expectedRevision: number;
      }) => ({
        revision: ws.remove(path, expectedRevision),
      }),
    ),
  );

  server.registerTool(
    "project_export_workspace",
    {
      title: "Export the workspace",
      description:
        "Return every tracked file with its content (at most 8 MiB).",
      inputSchema: {},
      outputSchema: {
        entryPath: z.string().nullable(),
        revision: z.number(),
        files: z.array(z.object({ path: z.string(), content: z.string() })),
      },
      annotations: { readOnlyHint: true },
    },
    wrap(ctx, () => {
      const out = ws.exportAll();
      return { entryPath: detect(ctx).entryPath, ...out };
    }),
  );

  server.registerTool(
    "project_apply_workspace",
    {
      title: "Apply a workspace",
      description:
        "Write many files and delete paths in one call. Every path is validated before the first write.",
      inputSchema: {
        expectedRevision: z.number().int().min(0),
        entryPath: relPath,
        files: z
          .array(z.object({ path: relPath, content: z.string() }))
          .max(2000),
        deletePaths: z.array(relPath).max(2000),
        link: z
          .object({
            projectId: z.string().uuid(),
            cloudRevision: z.number().int().min(0),
          })
          .optional(),
      },
      outputSchema: { revision: z.number() },
    },
    wrap(
      ctx,
      (args: {
        expectedRevision: number;
        entryPath: string;
        files: Array<{ path: string; content: string }>;
        deletePaths: string[];
        link?: { projectId: string; cloudRevision: number };
      }) => {
        return { revision: ws.apply(args) };
      },
    ),
  );
}
