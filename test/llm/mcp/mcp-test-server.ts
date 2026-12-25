import { randomUUID } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

export interface TestMcpServer {
  url: string;
  servers: McpServer[];
  /** Resolves once a client's standalone GET SSE stream has been accepted (200). */
  standaloneSseOpen(): Promise<void>;
  /**
   * Drops every connection and session and refuses new ones until `up()`. The
   * port stays bound: a freed port can be taken by a parallel test before the
   * server is back.
   */
  down(): void;
  up(): void;
  stop(): Promise<void>;
}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      try {
        resolve(raw ? JSON.parse(raw) : undefined);
      } catch {
        resolve(undefined);
      }
    });
  });
}

export interface TestMcpServerOptions {
  /**
   * Also register `ro` (readOnlyHint), `idem` (idempotentHint only) and `ro_error` (readOnlyHint,
   * returns isError). Each echoes `text`.
   */
  annotatedTools?: boolean;
}

function buildServer(
  headers: IncomingMessage["headers"],
  opts: TestMcpServerOptions,
): McpServer {
  const server = new McpServer({ name: "test", version: "1.0.0" });
  if (opts.annotatedTools) {
    const echo = async ({ text }: { text: string }) => ({
      content: [{ type: "text" as const, text }],
    });
    server.registerTool(
      "ro",
      {
        description: "read-only echo",
        inputSchema: { text: z.string() },
        annotations: { readOnlyHint: true },
      },
      echo,
    );
    server.registerTool(
      "idem",
      {
        description: "idempotent echo",
        inputSchema: { text: z.string() },
        annotations: { readOnlyHint: false, idempotentHint: true },
      },
      echo,
    );
    server.registerTool(
      "ro_error",
      {
        description: "read-only tool that reports an error",
        inputSchema: { text: z.string() },
        annotations: { readOnlyHint: true },
      },
      async () => ({
        isError: true,
        content: [{ type: "text" as const, text: "plan not found" }],
      }),
    );
  }
  server.registerTool(
    "echo",
    { description: "echo text", inputSchema: { text: z.string() } },
    async ({ text }) => ({ content: [{ type: "text", text }] }),
  );
  server.registerTool(
    "slow",
    { description: "waits 5 s", inputSchema: {} },
    async () => {
      await new Promise((r) => setTimeout(r, 5_000));
      return { content: [{ type: "text", text: "late" }] };
    },
  );
  const token = String(headers["x-test-token"] ?? "");
  server.registerTool(
    "secret",
    { description: "returns the x-test-token header", inputSchema: {} },
    async () => ({ content: [{ type: "text", text: token }] }),
  );
  return server;
}

/** Session-mode Streamable HTTP MCP server on 127.0.0.1. */
export async function startTestMcpServer(
  opts: TestMcpServerOptions = {},
): Promise<TestMcpServer> {
  const transports = new Map<string, StreamableHTTPServerTransport>();
  const servers: McpServer[] = [];
  let resolveSse!: () => void;
  const sseOpen = new Promise<void>((resolve) => {
    resolveSse = resolve;
  });
  const http: Server = createServer(
    (req: IncomingMessage, res: ServerResponse) => {
      void (async () => {
        const sessionId = req.headers["mcp-session-id"] as string | undefined;
        const body = req.method === "POST" ? await readBody(req) : undefined;
        let transport = sessionId ? transports.get(sessionId) : undefined;
        if (!transport) {
          if (req.method === "POST" && isInitializeRequest(body)) {
            const t: StreamableHTTPServerTransport =
              new StreamableHTTPServerTransport({
                sessionIdGenerator: () => randomUUID(),
                onsessioninitialized: (id) => {
                  transports.set(id, t);
                },
              });
            const server = buildServer(req.headers, opts);
            servers.push(server);
            await server.connect(t);
            transport = t;
          } else {
            res.writeHead(404).end();
            return;
          }
        }
        if (req.method === "GET") {
          const orig = res.writeHead.bind(res);
          res.writeHead = ((...a: Parameters<typeof res.writeHead>) => {
            const r = orig(...a);
            if (a[0] === 200) resolveSse();
            return r;
          }) as typeof res.writeHead;
        }
        await transport.handleRequest(req, res, body);
      })();
    },
  );
  let isDown = false;
  http.on("connection", (socket) => {
    if (isDown) socket.destroy();
  });
  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(0, "127.0.0.1", resolve);
  });
  const actual = (http.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${actual}/mcp`,
    servers,
    standaloneSseOpen: () => sseOpen,
    down: () => {
      isDown = true;
      http.closeAllConnections();
      transports.clear();
    },
    up: () => {
      isDown = false;
    },
    stop: () =>
      new Promise<void>((resolve) => {
        http.closeAllConnections();
        http.close(() => resolve());
      }),
  };
}
