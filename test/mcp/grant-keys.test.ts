import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GrantError } from "../../src/mcp/http/grant.js";
import {
  GrantKeysError,
  KEYS_FETCH_TIMEOUT_MS,
  createGrantKeySource,
} from "../../src/mcp/http/grant-keys.js";
import { runMcpCommand } from "../../src/mcp/index.js";
import {
  type Harness,
  ORIGIN,
  START_MS,
  startHarness,
} from "./fixtures/http-harness.js";

let h: Harness;
afterEach(async () => {
  await h.close();
});

async function status(
  grant: string,
): Promise<{ status: number; code: unknown }> {
  const s = await h.post("/pair/start", {
    projectId: "11111111-1111-4111-8111-111111111111",
  });
  const pairingId = s.json.pairingId as string;
  const r = await h.post("/pair/grant", { pairingId, grant });
  return { status: r.status, code: r.json.code };
}

describe("grant public keys", () => {
  beforeEach(async () => {
    h = await startHarness({ keysTimeoutMs: 400 });
  });

  it("fetches once and serves later verifications from the cache", async () => {
    await h.pair();
    await h.pair();
    expect(h.keysRequests()).toBe(1);
  });

  it("refuses with 503 GRANT_KEYS_UNAVAILABLE when the keys server hangs", async () => {
    h.setKeysMode("hang");
    const s = await h.post("/pair/start", {
      projectId: "11111111-1111-4111-8111-111111111111",
    });
    const r = await h.post("/pair/grant", {
      pairingId: s.json.pairingId,
      grant: h.mintGrant({ nonce: s.json.challenge }),
    });
    expect(r.status).toBe(503);
    expect(r.json.code).toBe("GRANT_KEYS_UNAVAILABLE");
    expect(h.events.some((e) => e.event === "pairing_code")).toBe(false);
  });

  it("uses a 5000 ms fetch bound by default", async () => {
    expect(KEYS_FETCH_TIMEOUT_MS).toBe(5000);
    const spy = vi.spyOn(AbortSignal, "timeout");
    try {
      const src = createGrantKeySource({
        pinned: new Map([[ORIGIN, "http://127.0.0.1:1/keys"]]),
      });
      await expect(src.getKey(ORIGIN, "k")).rejects.toBeInstanceOf(
        GrantKeysError,
      );
      expect(spy).toHaveBeenCalledWith(KEYS_FETCH_TIMEOUT_MS);
    } finally {
      spy.mockRestore();
    }
  });

  it.each(["500", "redirect", "html", "private"] as const)(
    "fails closed when the keys response is %s",
    async (mode) => {
      h.setKeysMode(mode);
      const s = await h.post("/pair/start", {
        projectId: "11111111-1111-4111-8111-111111111111",
      });
      const r = await h.post("/pair/grant", {
        pairingId: s.json.pairingId,
        grant: h.mintGrant({ nonce: s.json.challenge }),
      });
      expect(r.status).toBe(503);
      expect(r.json.code).toBe("GRANT_KEYS_UNAVAILABLE");
      expect(h.events.some((e) => e.event === "pairing_code")).toBe(false);
    },
  );

  it("refetches an unknown kid once per 30 s, then answers kid", async () => {
    await h.pair();
    expect(h.keysRequests()).toBe(1);
    const unknown = h.mintGrant({}, { kid: "nope" });
    h.clock.t += 31_000;
    expect((await status(unknown)).status).toBe(401);
    expect(h.keysRequests()).toBe(2);
    expect((await status(unknown)).status).toBe(401);
    expect(h.keysRequests()).toBe(2);
    h.clock.t += 31_000;
    await status(unknown);
    expect(h.keysRequests()).toBe(3);
  });
});

describe("grant key source configuration", () => {
  beforeEach(async () => {
    h = await startHarness({ noKeySource: true });
  });

  it("answers 503 GRANT_KEYS_UNCONFIGURED for an allowed origin without a key source", async () => {
    const s = await h.post("/pair/start", {
      projectId: "11111111-1111-4111-8111-111111111111",
    });
    const r = await h.post("/pair/grant", {
      pairingId: s.json.pairingId,
      grant: h.mintGrant({ nonce: s.json.challenge }),
    });
    expect(r.status).toBe(503);
    expect(r.json.code).toBe("GRANT_KEYS_UNCONFIGURED");
  });

  it("the key source itself throws the typed errors and never skips verification", async () => {
    const src = createGrantKeySource({
      pinned: new Map(),
      now: () => START_MS,
    });
    await expect(src.getKey(ORIGIN, "k")).rejects.toBeInstanceOf(
      GrantKeysError,
    );
    const down = createGrantKeySource({
      pinned: new Map([[ORIGIN, "http://127.0.0.1:1/keys"]]),
      timeoutMs: 300,
    });
    await expect(down.getKey(ORIGIN, "k")).rejects.toMatchObject({
      code: "GRANT_KEYS_UNAVAILABLE",
    });
    expect(GrantError).toBeDefined();
  });

  it("exits 2 for a non-https keys URL that is not loopback, and for an origin not allowed", async () => {
    const run = async (
      args: string[],
    ): Promise<{ code: number; err: string }> => {
      let err = "";
      const code = await runMcpCommand(
        [h.root, "--http", "--port", "0", ...args],
        {
          stderr: (t) => {
            err += t;
          },
        },
      );
      return { code, err };
    };
    const bad = await run([
      "--grant-keys-url",
      `${ORIGIN}=http://evil.example/keys`,
    ]);
    expect(bad.code).toBe(2);
    expect(bad.err).toContain("--grant-keys-url");
    const notAllowed = await run([
      "--grant-keys-url",
      "https://other.example=https://other.example/keys",
    ]);
    expect(notAllowed.code).toBe(2);
    const missingFile = await run([
      "--allow-origin",
      ORIGIN,
      "--grant-public-key",
      `${ORIGIN}=/nonexistent/keys.json`,
    ]);
    expect(missingFile.code).toBe(2);
    expect(missingFile.err).toContain("key");
    const badOrigin = await run(["--allow-origin", "https://x.example/path"]);
    expect(badOrigin.code).toBe(2);
  });
});
