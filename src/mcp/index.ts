import { statSync } from "node:fs";
import { resolve } from "node:path";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { McpContext } from "./context.js";
import { createVoiceThereMcpServer } from "./server.js";
import { createWorkspace } from "./workspace.js";

export interface McpCliIo {
  stderr(text: string): void;
}

export interface McpCliOptions {
  dir: string;
  http: boolean;
  port: number;
  allowOrigins: string[];
  modelsDir?: string;
  pairingOutput: "text" | "json";
}

const HELP = `Usage: npx @voicethere/agent mcp [dir] [options]

Runs a local MCP server for the project in [dir] (default: .). Stdio by default.

Options:
  --http                  Serve the dashboard over HTTP on 127.0.0.1
  --port <n>              HTTP port (default 4870)
  --allow-origin <o>      Extra allowed dashboard origin (repeatable)
  --models-dir <path>     Directory for downloaded models
  --pairing-output <fmt>  text | json (default text)
  --help, -h              Show this help
`;

export function parseMcpArgs(argv: string[]): McpCliOptions | "help" {
  const o: McpCliOptions = {
    dir: ".",
    http: false,
    port: 4870,
    allowOrigins: [],
    pairingOutput: "text",
  };
  let dirSet = false;
  const value = (i: number, flag: string): string => {
    const v = argv[i + 1];
    if (v === undefined) throw new Error(`${flag} requires a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]!;
    if (a === "--help" || a === "-h") return "help";
    if (a === "--http") o.http = true;
    else if (a === "--port") {
      const n = Number(value(i, a));
      if (!Number.isInteger(n) || n < 0 || n > 65535) {
        throw new Error("--port must be an integer from 0 to 65535");
      }
      o.port = n;
      i += 1;
    } else if (a === "--allow-origin") {
      o.allowOrigins.push(value(i, a));
      i += 1;
    } else if (a === "--models-dir") {
      o.modelsDir = value(i, a);
      i += 1;
    } else if (a === "--pairing-output") {
      const v = value(i, a);
      if (v !== "text" && v !== "json") {
        throw new Error("--pairing-output must be text or json");
      }
      o.pairingOutput = v;
      i += 1;
    } else if (a.startsWith("-")) {
      throw new Error(`Unknown option: ${a}`);
    } else if (!dirSet) {
      o.dir = a;
      dirSet = true;
    } else {
      throw new Error(`Unexpected argument: ${a}`);
    }
  }
  return o;
}

/**
 * Runs `mcp`. Resolves with an exit code once the command has finished
 * starting; for stdio it resolves with 0 after connecting and the process
 * stays alive on stdin. Only JSON-RPC may reach stdout in stdio mode.
 */
export async function runMcpCommand(
  argv: string[],
  io: McpCliIo,
): Promise<number> {
  let opts: McpCliOptions | "help";
  try {
    opts = parseMcpArgs(argv);
  } catch (err) {
    io.stderr(`[@voicethere/agent mcp] ${(err as Error).message}\n`);
    return 2;
  }
  if (opts === "help") {
    io.stderr(HELP);
    return 0;
  }
  if (opts.http) {
    io.stderr("HTTP mode arrives in the next version\n");
    return 2;
  }
  const root = resolve(opts.dir);
  try {
    if (!statSync(root).isDirectory()) throw new Error("not a directory");
  } catch {
    io.stderr(
      `[@voicethere/agent mcp] Project directory not found: ${opts.dir}\n`,
    );
    return 1;
  }
  const workspace = createWorkspace(root);
  const ctx: McpContext = {
    root: workspace.root,
    workspace,
    transport: "stdio",
    log: (line) => io.stderr(`[@voicethere/agent mcp] ${line}\n`),
  };
  const server = createVoiceThereMcpServer(ctx);
  await server.connect(new StdioServerTransport());
  return 0;
}
