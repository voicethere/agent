import { type KeyObject, createPublicKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { GrantError, type GrantKeyLookup } from "./grant.js";

export const DEFAULT_GRANT_KEY_URLS: ReadonlyMap<string, string> = new Map([
  [
    "https://app.voicethere.io",
    "https://app.voicethere.io/api/v1/local-pairing/keys",
  ],
  [
    "https://app.voicethere.dev",
    "https://app.voicethere.dev/api/v1/local-pairing/keys",
  ],
]);

export const KEYS_FETCH_TIMEOUT_MS = 5000;
export const KEYS_MAX_BYTES = 64 * 1024;
export const KEYS_REFETCH_MIN_MS = 30_000;
const MIN_CACHE_S = 60;
const MAX_CACHE_S = 3600;

export class GrantKeysError extends Error {
  constructor(
    readonly code: "GRANT_KEYS_UNAVAILABLE" | "GRANT_KEYS_UNCONFIGURED",
    message?: string,
  ) {
    super(message ?? code);
    this.name = "GrantKeysError";
  }
}

const publicJwk = z.object({
  kty: z.literal("OKP"),
  crv: z.literal("Ed25519"),
  x: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  kid: z.string().min(1).max(128),
  alg: z.literal("EdDSA").optional(),
  use: z.literal("sig").optional(),
});
const keySet = z.object({ keys: z.array(publicJwk).min(1).max(8) });

/** Parses a JWK set. Any private member (`d`) rejects the whole set. */
export function parseKeySet(raw: unknown): Map<string, KeyObject> {
  const keys = (raw as { keys?: unknown } | null)?.keys;
  if (
    Array.isArray(keys) &&
    keys.some((k) => k && typeof k === "object" && "d" in k)
  ) {
    throw new Error("key set contains a private member");
  }
  const parsed = keySet.parse(raw);
  const out = new Map<string, KeyObject>();
  for (const k of parsed.keys) {
    out.set(
      k.kid,
      createPublicKey({
        key: { kty: k.kty, crv: k.crv, x: k.x },
        format: "jwk",
      }),
    );
  }
  return out;
}

/** Reads a pinned JWK set file. Throws with a named message. */
export function loadKeyFile(path: string): Map<string, KeyObject> {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new Error(`cannot read key file ${path}`);
  }
  try {
    return parseKeySet(JSON.parse(text));
  } catch {
    throw new Error(`invalid public key set in ${path}`);
  }
}

interface Cached {
  keys: Map<string, KeyObject>;
  expiresAt: number;
  fetchedAt: number;
}

async function readCapped(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > KEYS_MAX_BYTES) {
      await reader.cancel();
      throw new Error("keys response too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function createGrantKeySource(opts: {
  pinned?: ReadonlyMap<string, string>;
  /** `--grant-keys-url`: replaces the pinned URL for an origin. */
  overrides?: ReadonlyMap<string, string>;
  /** `--grant-public-key`: pinned key sets, never fetched. */
  keyFiles?: ReadonlyMap<string, Map<string, KeyObject>>;
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}): GrantKeyLookup {
  const doFetch = opts.fetch ?? fetch;
  const now = opts.now ?? Date.now;
  const timeoutMs = opts.timeoutMs ?? KEYS_FETCH_TIMEOUT_MS;
  const cache = new Map<string, Cached>();
  const lastAttempt = new Map<string, number>();
  const inflight = new Map<string, Promise<Cached>>();

  const urlFor = (origin: string): string | undefined =>
    opts.overrides?.get(origin) ??
    (opts.pinned ?? DEFAULT_GRANT_KEY_URLS).get(origin);

  async function fetchSet(origin: string, url: string): Promise<Cached> {
    lastAttempt.set(origin, now());
    try {
      const res = await doFetch(url, {
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
        headers: { accept: "application/json" },
      });
      if (res.status !== 200) throw new Error(`status ${res.status}`);
      const ct = (res.headers.get("content-type") ?? "").toLowerCase();
      if (ct.split(";")[0]!.trim() !== "application/json") {
        throw new Error("content-type");
      }
      const keys = parseKeySet(JSON.parse(await readCapped(res)));
      const m = /max-age=(\d+)/.exec(res.headers.get("cache-control") ?? "");
      const ttl = Math.min(
        MAX_CACHE_S,
        Math.max(MIN_CACHE_S, m ? Number(m[1]) : MIN_CACHE_S),
      );
      const entry = { keys, expiresAt: now() + ttl * 1000, fetchedAt: now() };
      cache.set(origin, entry);
      return entry;
    } catch {
      throw new GrantKeysError("GRANT_KEYS_UNAVAILABLE");
    }
  }

  function refresh(origin: string, url: string): Promise<Cached> {
    let p = inflight.get(origin);
    if (!p) {
      p = fetchSet(origin, url).finally(() => inflight.delete(origin));
      inflight.set(origin, p);
    }
    return p;
  }

  return {
    async getKey(origin, kid) {
      const pinned = opts.keyFiles?.get(origin);
      if (pinned) {
        const k = pinned.get(kid);
        if (!k) throw new GrantError("kid");
        return k;
      }
      const url = urlFor(origin);
      if (!url) throw new GrantKeysError("GRANT_KEYS_UNCONFIGURED");
      let entry = cache.get(origin);
      if (!entry || now() >= entry.expiresAt) {
        entry = await refresh(origin, url);
      }
      let key = entry.keys.get(kid);
      if (key) return key;
      const last = lastAttempt.get(origin) ?? 0;
      if (now() - last >= KEYS_REFETCH_MIN_MS) {
        entry = await refresh(origin, url);
        key = entry.keys.get(kid);
        if (key) return key;
      }
      throw new GrantError("kid");
    },
  };
}
