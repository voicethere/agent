import { type KeyObject, timingSafeEqual, verify } from "node:crypto";
import { z } from "zod";
import { cleanLabel } from "./terminal.js";

export const GRANT_AUDIENCE = "voicethere-local-mcp";
export const GRANT_TYP = "vt-local-pairing+jwt";
export const GRANT_MAX_LIFETIME_S = 300;
export const GRANT_SKEW_S = 30;
const MAX_GRANT_CHARS = 4096;

export type GrantReason =
  | "signature"
  | "kid"
  | "alg"
  | "expired"
  | "origin"
  | "nonce"
  | "replay"
  | "claims";

export class GrantError extends Error {
  constructor(readonly reason: GrantReason) {
    super(`grant refused: ${reason}`);
    this.name = "GrantError";
  }
}

export interface GrantKeyLookup {
  /** Throws GrantError("kid") for an unknown kid, GrantKeysError when keys are unavailable. */
  getKey(origin: string, kid: string): Promise<KeyObject>;
}

export interface VerifiedGrant {
  userId: string;
  orgId: string;
  projectId: string;
  origin: string;
  userEmail: string;
  orgName: string;
  projectName: string;
  jti: string;
  exp: number;
}

const headerSchema = z.object({
  alg: z.string(),
  typ: z.string().optional(),
  kid: z.string().min(1).max(128).optional(),
});

/** Display labels: control characters removed, then cut to 256 chars. The signature still covers the full value. */
const label = z
  .string()
  .max(2048)
  .transform((s) => cleanLabel(s).slice(0, 256));
const claimsSchema = z.object({
  iss: z.string().min(1).max(256),
  aud: z.literal(GRANT_AUDIENCE),
  sub: z.string().min(1).max(256),
  org_id: z.string().min(1).max(256),
  project_id: z.string().min(1).max(256),
  origin: z.string().min(1).max(256),
  nonce: z.string().min(1).max(256),
  iat: z.number().int(),
  exp: z.number().int(),
  jti: z.string().min(1).max(128),
  user_email: label,
  org_name: label,
  project_name: label,
});

const B64URL = /^[A-Za-z0-9_-]*$/;

function decodeJson(part: string): unknown {
  try {
    return JSON.parse(
      Buffer.from(part, "base64url").toString("utf8"),
    ) as unknown;
  } catch {
    throw new GrantError("claims");
  }
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Verifies a platform-signed pairing grant. Order: shape, alg (exactly
 * EdDSA), typ, kid, signature, claims, aud, expiry, origin, nonce, replay.
 * `now` is in seconds. `seenJti` maps jti to its exp and is pruned here.
 */
export async function verifyPairingGrant(
  jws: string,
  opts: {
    origin: string;
    challenge: string;
    keys: GrantKeyLookup;
    now: number;
    seenJti: Map<string, number>;
  },
): Promise<VerifiedGrant> {
  if (typeof jws !== "string" || jws.length > MAX_GRANT_CHARS) {
    throw new GrantError("claims");
  }
  const parts = jws.split(".");
  if (parts.length !== 3 || !parts.every((p) => B64URL.test(p))) {
    throw new GrantError("claims");
  }
  const [h, p, s] = parts as [string, string, string];
  const header = headerSchema.safeParse(decodeJson(h));
  if (!header.success) throw new GrantError("claims");
  if (header.data.alg !== "EdDSA") throw new GrantError("alg");
  if (header.data.typ !== GRANT_TYP) throw new GrantError("claims");
  if (!header.data.kid) throw new GrantError("kid");

  const key = await opts.keys.getKey(opts.origin, header.data.kid);
  const sig = Buffer.from(s, "base64url");
  let valid = false;
  try {
    valid =
      sig.length === 64 && verify(null, Buffer.from(`${h}.${p}`), key, sig);
  } catch {
    valid = false;
  }
  if (!valid) throw new GrantError("signature");

  const parsed = claimsSchema.safeParse(decodeJson(p));
  if (!parsed.success) throw new GrantError("claims");
  const c = parsed.data;
  if (c.exp - c.iat > GRANT_MAX_LIFETIME_S || c.iat > opts.now + GRANT_SKEW_S) {
    throw new GrantError("claims");
  }
  if (opts.now > c.exp + GRANT_SKEW_S) throw new GrantError("expired");
  if (c.origin !== opts.origin || c.iss !== opts.origin) {
    throw new GrantError("origin");
  }
  if (!safeEqual(c.nonce, opts.challenge)) throw new GrantError("nonce");

  for (const [jti, exp] of opts.seenJti) {
    if (opts.now > exp + GRANT_SKEW_S) opts.seenJti.delete(jti);
  }
  if (opts.seenJti.has(c.jti)) throw new GrantError("replay");
  opts.seenJti.set(c.jti, c.exp);

  return {
    userId: c.sub,
    orgId: c.org_id,
    projectId: c.project_id,
    origin: c.origin,
    userEmail: c.user_email,
    orgName: c.org_name,
    projectName: c.project_name,
    jti: c.jti,
    exp: c.exp,
  };
}
