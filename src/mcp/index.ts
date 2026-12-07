import { statSync } from "node:fs";
import { basename, resolve } from "node:path";
import { optionalPeerLines, systemToolLines } from "./optional-peers.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { KeyObject } from "node:crypto";
import type { McpContext } from "./context.js";
import { createGrantKeySource, loadKeyFile } from "./http/grant-keys.js";
import { DEFAULT_ALLOWED_ORIGINS, parseAllowedOrigin } from "./http/guard.js";
import { startHttpServer } from "./http/server.js";
import {
  attachCommands,
  createTerminal,
  printBanner,
} from "./http/terminal.js";
import { stopAllAgentHosts } from "./host/agent-host.js";
import { createVoiceThereMcpServer } from "./server.js";
import { detect } from "./tools/project.js";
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
  /** `--grant-keys-url <origin>=<url>` values, raw. */
  grantKeysUrls: string[];
  /** `--grant-public-key <origin>=<file>` values, raw. */
  grantPublicKeys: string[];
}

const HELP = `Usage: npx @voicethere/agent mcp [dir] [options]

Runs a local MCP server for the project in [dir] (default: .). Stdio by default.

Options:
  --http                  Serve the dashboard over HTTP on 127.0.0.1
  --port <n>              HTTP port (default 4870)
  --allow-origin <o>      Extra allowed dashboard origin (repeatable)
  --models-dir <path>     Directory for downloaded models
  --pairing-output <fmt>  text | json (default text)
  --grant-keys-url <o>=<url>      Where to fetch the public grant keys for origin o
  --grant-public-key <o>=<file>   Pin a public JWK set file for origin o (no fetch)
  --help, -h              Show this help
`;

export function parseMcpArgs(argv: string[]): McpCliOptions | "help" {
  const o: McpCliOptions = {
    dir: ".",
    http: false,
    port: 4870,
    allowOrigins: [],
    pairingOutput: "text",
    grantKeysUrls: [],
    grantPublicKeys: [],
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
    } else if (a === "--grant-keys-url") {
      o.grantKeysUrls.push(value(i, a));
      i += 1;
    } else if (a === "--grant-public-key") {
      o.grantPublicKeys.push(value(i, a));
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
    ...(opts.modelsDir === undefined ? {} : { modelsDir: opts.modelsDir }),
    log: (line) => io.stderr(`[@voicethere/agent mcp] ${line}\n`),
  };
  for (const line of optionalPeerLines(ctx))
    ctx.log(`missing optional package: ${line}`);
  for (const line of systemToolLines()) ctx.log(line);
  if (opts.http) return runHttp(opts, ctx, io);
  const server = createVoiceThereMcpServer(ctx);
  await server.connect(new StdioServerTransport());
  // Nothing is left running when the stdio server ends.
  const stop = (): void => {
    void stopAllAgentHosts("shutdown").finally(() => process.exit(0));
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  process.stdin.once("end", stop);
  return 0;
}

class UsageError extends Error {}

function splitPair(raw: string, flag: string): [string, string] {
  const i = raw.indexOf("=");
  if (i <= 0 || i === raw.length - 1) {
    throw new UsageError(`${flag} expects <origin>=<value>`);
  }
  return [raw.slice(0, i), raw.slice(i + 1)];
}

function originFlag(raw: string, flag: string, allowed: string[]): string {
  const o = parseAllowedOrigin(raw);
  if (!o || !allowed.includes(o)) {
    throw new UsageError(`${flag}: ${raw} is not an allowed origin`);
  }
  return o;
}

async function runHttp(
  opts: McpCliOptions,
  ctx: McpContext,
  io: McpCliIo,
): Promise<number> {
  const allowed = [...DEFAULT_ALLOWED_ORIGINS];
  const overrides = new Map<string, string>();
  const keyFiles = new Map<string, Map<string, KeyObject>>();
  try {
    for (const raw of opts.allowOrigins) {
      const o = parseAllowedOrigin(raw);
      if (!o) {
        throw new UsageError(
          `--allow-origin: ${raw} must be an http(s) origin without a path`,
        );
      }
      if (!allowed.includes(o)) allowed.push(o);
    }
    for (const raw of opts.grantKeysUrls) {
      const [origin, url] = splitPair(raw, "--grant-keys-url");
      const o = originFlag(origin, "--grant-keys-url", allowed);
      let u: URL;
      try {
        u = new URL(url);
      } catch {
        throw new UsageError(`--grant-keys-url: ${url} is not a URL`);
      }
      const local = u.hostname === "127.0.0.1" || u.hostname === "localhost";
      if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) {
        throw new UsageError(
          "--grant-keys-url must be https (http only on 127.0.0.1 or localhost)",
        );
      }
      overrides.set(o, u.toString());
    }
    for (const raw of opts.grantPublicKeys) {
      const [origin, file] = splitPair(raw, "--grant-public-key");
      const o = originFlag(origin, "--grant-public-key", allowed);
      keyFiles.set(o, loadKeyFile(file));
    }
  } catch (err) {
    io.stderr(`[@voicethere/agent mcp] ${(err as Error).message}\n`);
    return 2;
  }

  const terminal = createTerminal(io.stderr, opts.pairingOutput === "json");
  const kind = detect(ctx).kind;
  let running;
  try {
    running = await startHttpServer({
      ctx,
      name: basename(ctx.root),
      kind,
      port: opts.port,
      allowedOrigins: allowed,
      keys: createGrantKeySource({ overrides, keyFiles }),
      terminal,
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EADDRINUSE") {
      io.stderr(
        `Port ${opts.port} is busy; pass --port 0 to pick a free port\n`,
      );
      return 1;
    }
    throw err;
  }
  printBanner(terminal, { dir: opts.dir, kind, port: running.port });
  attachCommands(process.stdin, terminal, {
    pairings: () => running.pairings.list(),
    revoke: () => running.revokeAll(),
  });
  const stop = (): void => {
    void running.close().then(() => process.exit(0));
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  return 0;
}
