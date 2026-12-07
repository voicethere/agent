import { randomUUID } from "node:crypto";
import {
  type IncomingMessage,
  type Server,
  type ServerResponse,
  createServer,
} from "node:http";
import type { AddressInfo } from "node:net";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { McpContext } from "../context.js";
import { createVoiceThereMcpServer } from "../server.js";
import type { GrantKeyLookup } from "./grant.js";
import {
  HttpError,
  checkRequest,
  cors,
  readJsonBody,
  sendJson,
} from "./guard.js";
import { PairingManager } from "./pairing.js";
import { type PairedSession, SessionTokens } from "./session-tokens.js";
import type { Terminal } from "./terminal.js";
import {
  handleSignalUpgrade,
  podSecrets,
  voiceTickets,
} from "../voice/signal-proxy.js";
import {
  closeAllVoiceHosts,
  liveVoicePairings,
  setVoiceSignalPort,
  stopVoiceForPairing,
} from "../voice/voice-host.js";

const SMALL_BODY = 4 * 1024;
const GRANT_BODY = 8 * 1024;
const MCP_BODY = 8 * 1024 * 1024;
const MAX_MCP_PER_PAIRING = 4;
const MAX_MCP_TOTAL = 8;
const CLOSE_BOUND_MS = 3000;
/** How often voice sessions of expired pairings are stopped. */
export const VOICE_SWEEP_MS = 30_000;

export interface HttpServerOptions {
  /** Base context; the transport and pairing id are set per MCP session. */
  ctx: McpContext;
  name: string;
  kind: string;
  port: number;
  allowedOrigins: readonly string[];
  keys: GrantKeyLookup;
  terminal: Terminal;
  now?: () => number;
}

export interface RunningHttpServer {
  server: Server;
  port: number;
  pairings: PairingManager;
  tokens: SessionTokens;
  revokeAll(): void;
  /** Stops voice sessions whose pairing has no live token (expiry). Runs every VOICE_SWEEP_MS. */
  sweep(): Promise<void>;
  close(): Promise<void>;
}

const startSchema = z.object({ projectId: z.string().uuid() });
const grantSchema = z.object({
  pairingId: z.string().min(1).max(64),
  grant: z.string().min(1).max(4096),
});
const completeSchema = z.object({
  pairingId: z.string().min(1).max(64),
  code: z.string().regex(/^\d{4}-?\d{4}$/),
});

interface McpEntry {
  pairingId: string;
  transport: StreamableHTTPServerTransport;
  sid?: string;
}

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body);
  if (!r.success)
    throw new HttpError(400, "BAD_REQUEST", "Invalid request body");
  return r.data;
}

function bearer(req: IncomingMessage): string {
  const h = req.headers.authorization;
  const m =
    typeof h === "string" ? /^Bearer ([A-Za-z0-9_-]{16,128})$/.exec(h) : null;
  return m ? m[1]! : "";
}

export async function startHttpServer(
  opts: HttpServerOptions,
): Promise<RunningHttpServer> {
  const now = opts.now ?? Date.now;
  const tokens = new SessionTokens(now);
  const pairings = new PairingManager({
    terminal: opts.terminal,
    keys: opts.keys,
    now,
  });
  const all = new Set<McpEntry>();
  const bySid = new Map<string, McpEntry>();
  let port = opts.port;
  /** The Origin each completed pairing came from (the signaling proxy checks it). */
  const pairingOrigins = new Map<string, string>();

  const dropEntry = (e: McpEntry): void => {
    all.delete(e);
    if (e.sid) bySid.delete(e.sid);
  };

  tokens.onRevoke((pairingId) => {
    pairings.remove(pairingId);
    pairingOrigins.delete(pairingId);
    voiceTickets.revokePairing(pairingId);
    void stopVoiceForPairing(pairingId, "pairing_revoked");
    for (const e of [...all]) {
      if (e.pairingId === pairingId) {
        dropEntry(e);
        void e.transport.close().catch(() => undefined);
      }
    }
  });

  const authenticate = (req: IncomingMessage): PairedSession => {
    const project = req.headers["x-voicethere-project"];
    const s = tokens.verify(
      bearer(req),
      typeof req.headers.origin === "string" ? req.headers.origin : undefined,
      typeof project === "string" ? project : undefined,
    );
    if (!s)
      throw new HttpError(
        401,
        "UNAUTHORIZED",
        "Missing, expired or unknown token",
      );
    return s;
  };

  const originOf = (req: IncomingMessage): string | undefined =>
    typeof req.headers.origin === "string" ? req.headers.origin : undefined;

  async function route(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    const method = req.method ?? "GET";
    const only = (m: string): void => {
      if (method !== m) throw new HttpError(405, "METHOD_NOT_ALLOWED");
    };

    if (path === "/healthz") {
      only("GET");
      sendJson(res, 200, { ok: true, name: opts.name, kind: opts.kind });
      return;
    }
    if (path === "/pair/start") {
      only("POST");
      const b = parseBody(startSchema, await readJsonBody(req, SMALL_BODY));
      sendJson(res, 200, pairings.start(originOf(req), b.projectId));
      return;
    }
    if (path === "/pair/grant") {
      only("POST");
      const b = parseBody(grantSchema, await readJsonBody(req, GRANT_BODY));
      const r = await pairings.attachGrant(b.pairingId, b.grant, originOf(req));
      sendJson(res, 200, {
        ok: true,
        expiresAt: new Date(r.expiresAt).toISOString(),
      });
      return;
    }
    if (path === "/pair/complete") {
      only("POST");
      const b = parseBody(completeSchema, await readJsonBody(req, SMALL_BODY));
      const session = pairings.complete(b.pairingId, b.code, originOf(req));
      const t = tokens.issue(session);
      pairingOrigins.set(session.pairingId, session.origin);
      sendJson(res, 200, {
        token: t.token,
        expiresAt: new Date(t.expiresAt).toISOString(),
        projectId: session.projectId,
      });
      return;
    }
    if (path === "/pair/refresh") {
      only("POST");
      req.resume();
      const project = req.headers["x-voicethere-project"];
      const t = tokens.refresh(
        bearer(req),
        originOf(req),
        typeof project === "string" ? project : undefined,
      );
      if (!t)
        throw new HttpError(
          401,
          "UNAUTHORIZED",
          "Missing, expired or unknown token",
        );
      sendJson(res, 200, {
        token: t.token,
        expiresAt: new Date(t.expiresAt).toISOString(),
      });
      return;
    }
    if (path === "/pair/revoke") {
      only("POST");
      req.resume();
      const s = authenticate(req);
      tokens.revoke(s.pairingId);
      sendJson(res, 200, { ok: true });
      return;
    }
    if (path === "/mcp") {
      if (method !== "POST" && method !== "GET" && method !== "DELETE") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED");
      }
      const session = authenticate(req);
      const sid = req.headers["mcp-session-id"];
      let entry: McpEntry | undefined;
      if (typeof sid === "string") {
        entry = bySid.get(sid);
        if (!entry || entry.pairingId !== session.pairingId) {
          throw new HttpError(404, "SESSION_NOT_FOUND", "Unknown MCP session");
        }
      }
      const body =
        method === "POST" ? await readJsonBody(req, MCP_BODY) : undefined;
      if (!entry) {
        if (method !== "POST" || !isInitializeRequest(body)) {
          throw new HttpError(400, "SESSION_REQUIRED", "Send initialize first");
        }
        const live = new Set(tokens.pairingIds());
        for (const e of [...all]) {
          if (!live.has(e.pairingId)) {
            dropEntry(e);
            void e.transport.close().catch(() => undefined);
          }
        }
        const mine = [...all].filter(
          (e) => e.pairingId === session.pairingId,
        ).length;
        if (mine >= MAX_MCP_PER_PAIRING || all.size >= MAX_MCP_TOTAL) {
          throw new HttpError(429, "RATE_LIMITED", "Too many MCP sessions");
        }
        const created: McpEntry = {
          pairingId: session.pairingId,
          transport: new StreamableHTTPServerTransport({
            sessionIdGenerator: randomUUID,
            onsessioninitialized: (id) => {
              created.sid = id;
              bySid.set(id, created);
            },
          }),
        };
        entry = created;
        all.add(created);
        created.transport.onclose = () => dropEntry(created);
        const mcp = createVoiceThereMcpServer({
          ...opts.ctx,
          transport: "http",
          pairingId: session.pairingId,
        });
        try {
          await mcp.connect(created.transport);
        } catch (err) {
          dropEntry(created);
          throw err;
        }
      }
      try {
        await entry.transport.handleRequest(req, res, body);
      } finally {
        // A failed initialize never got a session id; do not keep its slot.
        if (!entry.sid) {
          dropEntry(entry);
          void entry.transport.close().catch(() => undefined);
        }
      }
      return;
    }
    throw new HttpError(404, "NOT_FOUND", "Unknown route");
  }

  const server = createServer((req, res) => {
    void (async () => {
      try {
        const g = checkRequest(req, {
          port,
          allowedOrigins: opts.allowedOrigins,
        });
        if (!g.ok) {
          req.resume();
          sendJson(res, g.status, { code: g.code, message: "Request denied" });
          return;
        }
        cors(res, g.origin);
        if (req.method === "OPTIONS") {
          res.writeHead(204);
          res.end();
          return;
        }
        await route(req, res);
      } catch (err) {
        if (err instanceof HttpError) {
          sendJson(res, err.status, {
            code: err.code,
            message: err.message,
            ...err.extra,
          });
        } else {
          opts.ctx.log("internal error in the HTTP server");
          sendJson(res, 500, { code: "INTERNAL", message: "Internal error" });
        }
      }
    })();
  });

  server.on("upgrade", (req, socket, head) => {
    handleSignalUpgrade(req, socket, head, {
      port: () => port,
      allowedOrigins: opts.allowedOrigins,
      tickets: voiceTickets,
      pods: podSecrets,
      isPairingLive: (id) => tokens.pairingIds().includes(id),
      pairingOrigin: (id) => pairingOrigins.get(id),
      log: opts.ctx.log,
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  port = (server.address() as AddressInfo).port;
  setVoiceSignalPort(port);

  const sweep = async (): Promise<void> => {
    const live = new Set(tokens.pairingIds());
    for (const id of liveVoicePairings()) {
      if (!live.has(id)) {
        voiceTickets.revokePairing(id);
        await stopVoiceForPairing(id, "pairing_expired");
      }
    }
  };
  const sweeper = setInterval(() => void sweep(), VOICE_SWEEP_MS);
  sweeper.unref();

  const revokeAll = (): void => {
    for (const id of tokens.pairingIds()) tokens.revoke(id);
    pairings.clearAll();
    for (const e of [...all]) {
      dropEntry(e);
      void e.transport.close().catch(() => undefined);
    }
  };

  return {
    server,
    port,
    pairings,
    tokens,
    revokeAll,
    sweep,
    close: async () => {
      clearInterval(sweeper);
      // Shutdown is the decided reason: voice stops before the pairings are revoked.
      voiceTickets.revokeAll();
      await closeAllVoiceHosts("shutdown");
      revokeAll();
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          server.closeAllConnections();
        }, CLOSE_BOUND_MS);
        server.close(() => {
          clearTimeout(timer);
          resolve();
        });
        server.closeIdleConnections();
      });
    },
  };
}
