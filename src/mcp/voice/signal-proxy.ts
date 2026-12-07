import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { checkRequest } from "../http/guard.js";

export const SIGNAL_PATH = "/voice/signal";
/** A voice ticket lives until its session stops, at most this long. */
export const VOICE_TICKET_TTL_MS = 30 * 60_000;

/**
 * Where an authenticated upgrade goes: the voice host hands it in-process to its
 * internal SignalingServer, which has no TCP port of its own.
 */
export interface SignalTarget {
  deliver(req: IncomingMessage, socket: Duplex, head: Buffer): void;
}

export interface VoiceTicket {
  pairingId: string;
  sessionId: string;
  target: SignalTarget;
  expiresAt: number;
  /** The one live socket, if any. */
  live?: Duplex;
}

const sha = (s: string): Buffer => createHash("sha256").update(s).digest();

/** Reusable (reconnect) but one live socket at a time; only the sha256 is kept. */
export class VoiceTickets {
  private readonly byHash = new Map<string, VoiceTicket>();

  constructor(private readonly now: () => number = Date.now) {}

  issue(t: { pairingId: string; sessionId: string; target: SignalTarget }): {
    ticket: string;
    expiresAt: number;
  } {
    const ticket = randomBytes(32).toString("base64url");
    const expiresAt = this.now() + VOICE_TICKET_TTL_MS;
    this.byHash.set(sha(ticket).toString("hex"), { ...t, expiresAt });
    return { ticket, expiresAt };
  }

  find(ticket: string): VoiceTicket | null {
    if (!ticket) return null;
    const hash = sha(ticket).toString("hex");
    const e = this.byHash.get(hash);
    if (!e) return null;
    if (this.now() >= e.expiresAt) {
      this.drop(hash, e);
      return null;
    }
    return e;
  }

  /** Revokes the session's ticket and closes its socket. */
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
    e.live?.destroy();
    e.live = undefined;
  }
}

/**
 * The SessionPod's own server peer joins through the same endpoint with a per-host
 * 32-byte secret (`?pod=`). It never leaves the process: it is part of the URL the
 * host gives its SessionPod, and it is stripped before the request is handed on.
 */
export class PodSecrets {
  private readonly entries: Array<{ digest: Buffer; target: SignalTarget }> =
    [];

  create(target: SignalTarget): string {
    const secret = randomBytes(32).toString("base64url");
    this.entries.push({ digest: sha(secret), target });
    return secret;
  }

  remove(target: SignalTarget): void {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      if (this.entries[i]!.target === target) this.entries.splice(i, 1);
    }
  }

  /** Removes the entry for one secret (a session's pod secret at teardown). */
  revoke(secret: string): void {
    const d = sha(secret);
    for (let i = this.entries.length - 1; i >= 0; i--) {
      if (timingSafeEqual(d, this.entries[i]!.digest))
        this.entries.splice(i, 1);
    }
  }

  /** Constant-time compare of the digests. */
  match(secret: string): SignalTarget | null {
    const d = sha(secret);
    let found: SignalTarget | null = null;
    for (const e of this.entries) {
      if (timingSafeEqual(d, e.digest)) found = e.target;
    }
    return found;
  }
}

/** Shared by the voice host (issue, revoke) and the HTTP server (proxy). */
export const voiceTickets = new VoiceTickets();
export const podSecrets = new PodSecrets();

/** Removes a `pod=` secret from a line before it is logged. */
export function redactPodSecret(line: string): string {
  return line.replace(/([?&]pod=)[^&\s"']+/g, "$1[redacted]");
}

export interface SignalProxyOptions {
  port: () => number;
  allowedOrigins: readonly string[];
  tickets: VoiceTickets;
  pods: PodSecrets;
  /** True while the pairing has a live (unexpired, unrevoked) session token. */
  isPairingLive(pairingId: string): boolean;
  /** The Origin the pairing was completed from. */
  pairingOrigin(pairingId: string): string | undefined;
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

function handOver(
  target: SignalTarget,
  req: IncomingMessage,
  url: URL,
  socket: Duplex,
  head: Buffer,
  log: (line: string) => void,
): void {
  url.searchParams.delete("token");
  url.searchParams.delete("pod");
  // The secret never reaches the signaling server or a log line.
  req.url = `/ws${url.search}`;
  try {
    target.deliver(req, socket, head);
  } catch {
    log("[mcp] voice signaling: hand-over failed");
    socket.destroy();
  }
}

/**
 * Handles an HTTP upgrade. `/voice/signal?token=<ticket>` (the browser) or
 * `?pod=<secret>` (the pod's own server peer) passes the Host/Origin guard and the
 * credential checks, then is handed in-process to the session's signaling server.
 * Everything else is refused.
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
  const pod = url.searchParams.get("pod");
  if (pod !== null) {
    const target = opts.pods.match(pod);
    if (!target) return reject(socket, "401 Unauthorized");
    return handOver(target, req, url, socket, head, opts.log);
  }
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
  ticket.live = socket;
  socket.once("close", () => {
    if (ticket.live === socket) ticket.live = undefined;
  });
  handOver(ticket.target, req, url, socket, head, opts.log);
}
