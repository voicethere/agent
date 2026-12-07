import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  GrantError,
  type GrantKeyLookup,
  verifyPairingGrant,
} from "../../src/mcp/http/grant.js";
import { parseKeySet } from "../../src/mcp/http/grant-keys.js";

const FILE = join(__dirname, "fixtures/pairing-grant-vectors.json");
const VECTORS_SHA256 =
  "073c9fd4a4cb9bc58cd46b488857a05c9a3ce351a704ccb23bf51c162c7a31f2";

interface Vector {
  name: string;
  grant: string;
  now: number;
  challenge: string;
  origin: string;
  expect: string;
}
const data = JSON.parse(readFileSync(FILE, "utf8")) as {
  public_jwks: unknown[];
  vectors: Vector[];
};
const set = parseKeySet({ keys: data.public_jwks });
const keys: GrantKeyLookup = {
  async getKey(_origin, kid) {
    const k = set.get(kid);
    if (!k) throw new GrantError("kid");
    return k;
  },
};

async function run(
  v: Vector,
  seen = new Map<string, number>(),
): Promise<string> {
  try {
    await verifyPairingGrant(v.grant, {
      origin: v.origin,
      challenge: v.challenge,
      keys,
      now: v.now,
      seenJti: seen,
    });
    return "ok";
  } catch (err) {
    if (err instanceof GrantError) return err.reason;
    throw err;
  }
}

describe("pairing grant vectors shared with the platform", () => {
  it("is byte-identical to the platform's vectors file", () => {
    const sha = createHash("sha256").update(readFileSync(FILE)).digest("hex");
    expect(sha).toBe(VECTORS_SHA256);
  });

  it.each(data.vectors.map((v) => [v.name, v] as const))(
    "vector %s gives its expected verdict",
    async (_name, v) => {
      expect(await run(v)).toBe(v.expect);
    },
  );

  it("refuses the same valid grant twice with replay", async () => {
    const v = data.vectors.find((x) => x.name === "valid")!;
    const seen = new Map<string, number>();
    expect(await run(v, seen)).toBe("ok");
    expect(await run(v, seen)).toBe("replay");
  });

  it("forgets a jti once its grant has expired", async () => {
    const v = data.vectors.find((x) => x.name === "valid")!;
    const seen = new Map<string, number>([["old", v.now - 100]]);
    expect(await run(v, seen)).toBe("ok");
    expect(seen.has("old")).toBe(false);
    expect(seen.has("jti-valid")).toBe(true);
  });

  it("refuses malformed input as claims without throwing", async () => {
    const v = data.vectors.find((x) => x.name === "valid")!;
    for (const grant of [
      "",
      "a.b",
      "not base64url.x.y",
      "a".repeat(5 * 1024),
      "..",
      "a.b.c.d",
    ]) {
      expect(await run({ ...v, grant })).toBe("claims");
    }
  });
});
