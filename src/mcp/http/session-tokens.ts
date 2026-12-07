import { createHash, randomBytes } from "node:crypto";

export const TOKEN_TTL_MS = 60 * 60 * 1000;
export const PAIRING_MAX_LIFE_MS = 12 * 60 * 60 * 1000;
export const MAX_TOKENS_PER_PAIRING = 2;

/** What a token proves: a completed pairing. */
export interface PairedSession {
  pairingId: string;
  origin: string;
  projectId: string;
  userId: string;
  orgId: string;
  userEmail: string;
  orgName: string;
  projectName: string;
  createdAt: number;
}

interface TokenEntry {
  hash: string;
  session: PairedSession;
  expiresAt: number;
}

const sha = (s: string): string => createHash("sha256").update(s).digest("hex");

/** In-memory session tokens. Only the sha256 is kept; nothing touches disk. */
export class SessionTokens {
  private readonly byHash = new Map<string, TokenEntry>();
  private readonly hooks: Array<(pairingId: string) => void> = [];

  constructor(private readonly now: () => number = Date.now) {}

  onRevoke(hook: (pairingId: string) => void): void {
    this.hooks.push(hook);
  }

  issue(session: PairedSession): { token: string; expiresAt: number } {
    const live = [...this.byHash.values()]
      .filter((e) => e.session.pairingId === session.pairingId)
      .sort((a, b) => a.expiresAt - b.expiresAt);
    while (live.length >= MAX_TOKENS_PER_PAIRING) {
      this.byHash.delete(live.shift()!.hash);
    }
    const token = randomBytes(32).toString("base64url");
    const hash = sha(token);
    const expiresAt = Math.min(
      this.now() + TOKEN_TTL_MS,
      session.createdAt + PAIRING_MAX_LIFE_MS,
    );
    this.byHash.set(hash, { hash, session, expiresAt });
    return { token, expiresAt };
  }

  verify(
    token: string,
    origin: string | undefined,
    projectHeader: string | undefined,
  ): PairedSession | null {
    if (!token || origin === undefined || projectHeader === undefined) {
      return null;
    }
    const e = this.byHash.get(sha(token));
    if (!e) return null;
    if (this.now() >= e.expiresAt) {
      this.byHash.delete(e.hash);
      return null;
    }
    if (e.session.origin !== origin) return null;
    if (e.session.projectId !== projectHeader) return null;
    return e.session;
  }

  /** New token; the old one stays valid until its own expiry. */
  refresh(
    token: string,
    origin: string | undefined,
    projectHeader: string | undefined,
  ): { token: string; expiresAt: number } | null {
    const session = this.verify(token, origin, projectHeader);
    return session ? this.issue(session) : null;
  }

  revoke(pairingId: string): void {
    for (const [h, e] of this.byHash) {
      if (e.session.pairingId === pairingId) this.byHash.delete(h);
    }
    for (const hook of this.hooks) hook(pairingId);
  }

  pairingIds(): string[] {
    const t = this.now();
    return [
      ...new Set(
        [...this.byHash.values()]
          .filter((e) => t < e.expiresAt)
          .map((e) => e.session.pairingId),
      ),
    ];
  }
}
