import { randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import {
  GrantError,
  type GrantKeyLookup,
  type VerifiedGrant,
  verifyPairingGrant,
} from "./grant.js";
import { GrantKeysError } from "./grant-keys.js";
import { HttpError } from "./guard.js";
import { PAIRING_MAX_LIFE_MS, type PairedSession } from "./session-tokens.js";
import {
  type PairingSummary,
  type Terminal,
  cleanLabel,
  formatCode,
} from "./terminal.js";

export const CODE_TTL_MS = 5 * 60 * 1000;
export const NO_GRANT_TTL_MS = 5 * 60 * 1000;
export const MAX_STARTS_PER_MINUTE = 5;
export const MAX_CODE_FAILURES = 5;
export const MAX_PROCESS_FAILURES = 25;

interface Pairing {
  id: string;
  origin: string;
  projectId: string;
  challenge: string;
  createdAt: number;
  expiresAt: number;
  state: "new" | "verifying" | "granted" | "paired";
  codeFails: number;
  code?: string;
  grant?: VerifiedGrant;
}

export class PairingManager {
  private readonly pairings = new Map<string, Pairing>();
  private readonly starts: number[] = [];
  private failures = 0;
  private readonly seenJti = new Map<string, number>();

  constructor(
    private readonly deps: {
      terminal: Terminal;
      keys: GrantKeyLookup;
      now?: () => number;
    },
  ) {}

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private disabledCheck(): void {
    if (this.failures >= MAX_PROCESS_FAILURES) {
      throw new HttpError(
        423,
        "PAIRING_DISABLED",
        "Pairing is disabled until the server restarts",
      );
    }
  }

  private fail(id: string, remove: boolean): void {
    this.failures += 1;
    if (remove) this.pairings.delete(id);
  }

  private get(id: string): Pairing {
    const p = this.pairings.get(id);
    if (!p || this.now() >= p.expiresAt) {
      this.pairings.delete(id);
      throw new HttpError(
        404,
        "PAIRING_NOT_FOUND",
        "Unknown or expired pairing",
      );
    }
    return p;
  }

  start(
    origin: string | undefined,
    projectId: string,
  ): { pairingId: string; challenge: string } {
    this.disabledCheck();
    if (origin === undefined) {
      throw new HttpError(
        403,
        "ORIGIN_DENIED",
        "Pairing needs an Origin header",
      );
    }
    const t = this.now();
    while (this.starts.length > 0 && t - this.starts[0]! >= 60_000)
      this.starts.shift();
    if (this.starts.length >= MAX_STARTS_PER_MINUTE) {
      throw new HttpError(429, "RATE_LIMITED", "Too many pairing requests");
    }
    this.starts.push(t);
    for (const [id, p] of this.pairings) {
      if (t >= p.expiresAt) this.pairings.delete(id);
    }
    const id = randomBytes(16).toString("base64url");
    const challenge = randomBytes(32).toString("base64url");
    this.pairings.set(id, {
      id,
      origin,
      projectId,
      challenge,
      createdAt: t,
      expiresAt: t + NO_GRANT_TTL_MS,
      state: "new",
      codeFails: 0,
    });
    return { pairingId: id, challenge };
  }

  async attachGrant(
    pairingId: string,
    grant: string,
    origin: string | undefined,
  ): Promise<{ expiresAt: number }> {
    this.disabledCheck();
    const p = this.get(pairingId);
    if (p.state !== "new") {
      throw new HttpError(
        409,
        "GRANT_ALREADY_USED",
        "This pairing already has a grant",
      );
    }
    p.state = "verifying";
    const refuse = (reason: string): never => {
      this.fail(p.id, true);
      this.deps.terminal.print(
        `Refused a pairing request from ${cleanLabel(p.origin)}: ${reason}`,
      );
      this.deps.terminal.event({ event: "pairing_refused", reason });
      throw new HttpError(401, "GRANT_INVALID", "Grant refused", { reason });
    };
    if (origin !== p.origin) return refuse("origin");
    let verified: VerifiedGrant;
    try {
      verified = await verifyPairingGrant(grant, {
        origin: p.origin,
        challenge: p.challenge,
        keys: this.deps.keys,
        now: Math.floor(this.now() / 1000),
        seenJti: this.seenJti,
      });
    } catch (err) {
      if (err instanceof GrantKeysError) {
        // Not an attacker failure: the pairing stays so the user can retry.
        p.state = "new";
        this.deps.terminal.print(
          `Cannot verify a pairing request from ${cleanLabel(p.origin)}: ${err.code}`,
        );
        throw new HttpError(
          503,
          err.code,
          "Cannot verify the grant: signing keys are unavailable",
        );
      }
      return refuse(err instanceof GrantError ? err.reason : "claims");
    }
    if (verified.projectId !== p.projectId) return refuse("claims");

    const code = String(randomInt(0, 100_000_000)).padStart(8, "0");
    p.state = "granted";
    p.code = code;
    p.grant = verified;
    p.expiresAt = this.now() + CODE_TTL_MS;
    this.deps.terminal.print(
      `Pairing request from ${cleanLabel(p.origin)}: ${cleanLabel(verified.userEmail)}, org ${cleanLabel(verified.orgName)}, project ${cleanLabel(verified.projectName)} (${cleanLabel(verified.projectId)}). Code: ${formatCode(code)} (expires in 5 minutes)`,
    );
    this.deps.terminal.event({
      event: "pairing_code",
      pairingId: p.id,
      code,
      origin: p.origin,
      projectId: p.projectId,
      userId: verified.userId,
    });
    return { expiresAt: p.expiresAt };
  }

  /** Returns the paired session; the caller issues the token. */
  complete(
    pairingId: string,
    code: string,
    origin: string | undefined,
  ): PairedSession {
    this.disabledCheck();
    const p = this.get(pairingId);
    if (p.state === "new" || p.state === "verifying") {
      throw new HttpError(
        409,
        "GRANT_REQUIRED",
        "A verified grant is required first",
      );
    }
    if (p.state === "paired" || !p.code || !p.grant) {
      throw new HttpError(
        409,
        "ALREADY_PAIRED",
        "This pairing is already complete",
      );
    }
    if (origin !== p.origin) {
      this.fail(p.id, false);
      throw new HttpError(
        401,
        "ORIGIN_MISMATCH",
        "Origin does not match the pairing",
      );
    }
    const given = Buffer.from(code.replace(/-/g, ""));
    const want = Buffer.from(p.code);
    if (given.length !== want.length || !timingSafeEqual(given, want)) {
      p.codeFails += 1;
      this.fail(p.id, p.codeFails >= MAX_CODE_FAILURES);
      throw new HttpError(401, "CODE_INVALID", "Wrong code");
    }
    p.state = "paired";
    p.code = undefined;
    p.expiresAt = this.now() + PAIRING_MAX_LIFE_MS;
    const g = p.grant;
    return {
      pairingId: p.id,
      origin: p.origin,
      projectId: p.projectId,
      userId: g.userId,
      orgId: g.orgId,
      userEmail: g.userEmail,
      orgName: g.orgName,
      projectName: g.projectName,
      createdAt: this.now(),
    };
  }

  clearAll(): void {
    this.pairings.clear();
  }

  remove(pairingId: string): void {
    this.pairings.delete(pairingId);
  }

  list(): PairingSummary[] {
    return [...this.pairings.values()]
      .filter((p) => p.state === "paired")
      .map((p) => ({
        origin: p.origin,
        userEmail: p.grant?.userEmail ?? "",
        projectId: p.projectId,
        createdAt: p.createdAt,
        expiresAt: p.expiresAt,
      }));
  }
}
