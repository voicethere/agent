import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { type Socket, connect } from "node:net";
import type { Duplex } from "node:stream";
import { checkRequest } from "../http/guard.js";

export const SIGNAL_PATH = "/voice/signal";
/** A voice ticket lives until its session stops, at most this long. */
export const VOICE_TICKET_TTL_MS = 30 * 60_000;
/** Bound of the TCP connect to the internal signaling server (`net.connect-stall-no-timeout`). */
export const SIGNAL_CONNECT_TIMEOUT_MS = 5_000;

export interface VoiceTicket {
  pairingId: string;
  sessionId: string;
  upstreamPort: number;
  expiresAt: number;
  /** The one live proxied socket pair, if any. */
  live?: { client: Duplex; upstream?: Socket };
}

const sha = (s: string): string => createHash("sha256").update(s).digest("hex");

/** Reusable (reconnect) but one live socket at a time; only the sha256 is kept. */
export class VoiceTickets {
  private readonly byHash = new Map<string, VoiceTicket>();

  constructor(private readonly now: () => number = Date.now) {}

  issue(t: { pairingId: string; sessionId: string; upstreamPort: number }): {
    ticket: string;
    expiresAt: number;
  } {
    const ticket = randomBytes(32).toString("base64url");
    const expiresAt = this.now() + VOICE_TICKET_TTL_MS;
    this.byHash.set(sha(ticket), { ...t, expiresAt });
    return { ticket, expiresAt };
  }

  find(ticket: string): VoiceTicket | null {
    if (!ticket) return null;
    const hash = sha(ticket);
    const e = this.byHash.get(hash);
    if (!e) return null;
    if (this.now() >= e.expiresAt) {
      this.drop(hash, e);
      return null;
    }
    return e;
  }

  /** Revokes the session's ticket and closes its proxied sockets. */
  revokeSession(sessionId: string): void {
    for (const [h, e] of [...this.byHash]) {
      if (e.sessionId === sessionId) this.drop(h, e);
    }
  }

  revokePairing(pairingId: string): void {
    for (const [h, e] of [...this.byHash]) {
      if (e.pairingId === pairingId) this.drop(h, e);
    }
  }

  revokeAll(): void {
    for (const [h, e] of [...this.byHash]) this.drop(h, e);
  }

  liveSockets(): number {
    return [...this.byHash.values()].filter((e) => e.live).length;
  }

  size(): number {
    return this.byHash.size;
  }

  private drop(hash: string, e: VoiceTicket): void {
    this.byHash.delete(hash);
    e.live?.client.destroy();
    e.live?.upstream?.destroy();
    e.live = undefined;
  }
}

/** Shared by the voice host (issue, revoke) and the HTTP server (proxy). */
export const voiceTickets = new VoiceTickets();

export interface SignalProxyOptions {
  port: () => number;
  allowedOrigins: readonly string[];
  tickets: VoiceTickets;
  /** True while the pairing has a live (unexpired, unrevoked) session token. */
  isPairingLive(pairingId: string): boolean;
  /** The Origin the pairing was completed from. */
  pairingOrigin(pairingId: string): string | undefined;
  connectTimeoutMs?: number;
  log(line: string): void;
}

function reject(socket: Duplex, status: string): void {
  try {
    socket.write(
      `HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
    );
  } catch {
    // already gone
  }
  socket.destroy();
}

/**
 * Handles an HTTP upgrade. `/voice/signal?token=<ticket>` passes the Host/Origin guard,
 * the ticket and the pairing checks, then is proxied byte for byte to the internal
 * signaling server. Everything else is refused.
 */
export function handleSignalUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  opts: SignalProxyOptions,
): void {
  socket.on("error", () => socket.destroy());
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (url.pathname !== SIGNAL_PATH) return reject(socket, "404 Not Found");
  const g = checkRequest(req, {
    port: opts.port(),
    allowedOrigins: opts.allowedOrigins,
  });
  if (!g.ok) return reject(socket, "403 Forbidden");
  const ticket = opts.tickets.find(url.searchParams.get("token") ?? "");
  if (
    !ticket ||
    ticket.live ||
    !opts.isPairingLive(ticket.pairingId) ||
    g.origin === undefined ||
    opts.pairingOrigin(ticket.pairingId) !== g.origin
  ) {
    return reject(socket, "401 Unauthorized");
  }
  const live: { client: Duplex; upstream?: Socket } = { client: socket };
  ticket.live = live;
  const started = Date.now();
  const upstream = connect(ticket.upstreamPort, "127.0.0.1");
  live.upstream = upstream;
  let closed = false;
  const closeBoth = (): void => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    socket.destroy();
    upstream.destroy();
    if (ticket.live === live) ticket.live = undefined;
  };
  const timer = setTimeout(() => {
    opts.log(
      `[mcp] voice signaling: upstream connect timed out waitedMs=${Date.now() - started}`,
    );
    closeBoth();
  }, opts.connectTimeoutMs ?? SIGNAL_CONNECT_TIMEOUT_MS);
  upstream.on("error", closeBoth);
  upstream.on("close", closeBoth);
  socket.on("close", closeBoth);
  socket.on("error", closeBoth);
  upstream.once("connect", () => {
    clearTimeout(timer);
    opts.log(
      `[mcp] voice signaling connected waitedMs=${Date.now() - started}`,
    );
    url.searchParams.delete("token");
    const lines = [`GET /ws${url.search} HTTP/1.1`];
    const raw = req.rawHeaders;
    for (let i = 0; i + 1 < raw.length; i += 2) {
      const name = raw[i]!;
      const value =
        name.toLowerCase() === "host"
          ? `127.0.0.1:${ticket.upstreamPort}`
          : raw[i + 1]!;
      lines.push(`${name}: ${value}`);
    }
    upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
    if (head.length > 0) upstream.write(head);
    socket.pipe(upstream);
    upstream.pipe(socket);
  });
}
