import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type Harness,
  ORIGIN,
  PROJECT,
  startHarness,
} from "./fixtures/http-harness.js";

let h: Harness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(async () => {
  await h.close();
});

async function start(origin = ORIGIN, projectId = PROJECT) {
  const r = await h.post("/pair/start", { projectId }, { origin });
  return r;
}
const codeEvents = (): unknown[] =>
  h.events.filter((e) => e.event === "pairing_code");

describe("pairing", () => {
  it("runs start, signed grant, terminal code, complete and prints the verified claims", async () => {
    const { token } = await h.pair();
    expect(token.length).toBeGreaterThan(30);
    const ev = codeEvents()[0] as Record<string, unknown>;
    expect(ev).toMatchObject({
      origin: ORIGIN,
      projectId: PROJECT,
      userId: "user-1",
    });
    expect(String(ev.code)).toMatch(/^\d{8}$/);
    const printed = h.lines.find((l) => l.startsWith("Pairing request from"))!;
    expect(printed).toContain("dev@example.test, org Org, project Proj");
    expect(printed).toMatch(/Code: \d{4}-\d{4} \(expires in 5 minutes\)/);
    expect(h.lines.join("\n")).not.toContain(token);
  });

  it("start prints nothing and no code exists; complete before a grant is 409", async () => {
    const s = await start();
    expect(s.status).toBe(200);
    expect(h.lines.filter((l) => l.includes("Code:"))).toEqual([]);
    expect(codeEvents()).toEqual([]);
    const r = await h.post("/pair/complete", {
      pairingId: s.json.pairingId,
      code: "00000000",
    });
    expect(r.status).toBe(409);
    expect(r.json.code).toBe("GRANT_REQUIRED");
  });

  it("a refused grant prints no code and deletes the pairing", async () => {
    const s = await start();
    const bad = h.mintGrant({ nonce: "other-challenge" });
    const r = await h.post("/pair/grant", {
      pairingId: s.json.pairingId,
      grant: bad,
    });
    expect(r.status).toBe(401);
    expect(r.json).toMatchObject({ code: "GRANT_INVALID", reason: "nonce" });
    expect(codeEvents()).toEqual([]);
    expect(
      h.events.some(
        (e) => e.event === "pairing_refused" && e.reason === "nonce",
      ),
    ).toBe(true);
    expect(
      h.lines.some((l) => l.startsWith("Refused a pairing request from")),
    ).toBe(true);
    expect(h.lines.join("\n")).not.toContain("dev@example.test");
    const again = await h.post("/pair/grant", {
      pairingId: s.json.pairingId,
      grant: h.mintGrant({ nonce: s.json.challenge }),
    });
    expect(again.status).toBe(404);
  });

  it("refuses a bad signature, wrong alg, wrong audience and a replayed grant", async () => {
    const cases: Array<[string, (c: string) => string]> = [
      ["alg", (c) => h.mintGrant({ nonce: c }, { alg: "none" })],
      ["claims", (c) => h.mintGrant({ nonce: c, aud: "someone-else" })],
      [
        "origin",
        (c) => h.mintGrant({ nonce: c, origin: "https://evil.example.test" }),
      ],
      [
        "expired",
        (c) =>
          h.mintGrant({ nonce: c, iat: 1_799_999_000, exp: 1_799_999_300 }),
      ],
      ["kid", (c) => h.mintGrant({ nonce: c }, { kid: "unknown" })],
      [
        "claims",
        (c) => {
          const T = Math.floor(h.clock.t / 1000);
          return h.mintGrant({ nonce: c, iat: T, exp: T + 301 });
        },
      ],
      [
        "claims",
        (c) => {
          const T = Math.floor(h.clock.t / 1000);
          return h.mintGrant({ nonce: c, iat: T + 120, exp: T + 300 });
        },
      ],
      ["claims", (c) => h.mintGrant({ nonce: c }, { typ: "JWT" })],
      [
        "origin",
        (c) => h.mintGrant({ nonce: c, iss: "https://evil.example.test" }),
      ],
    ];
    for (const [reason, make] of cases) {
      h.clock.t += 61_000; // stay under the start rate limit
      const s = await start();
      const r = await h.post("/pair/grant", {
        pairingId: s.json.pairingId,
        grant: make(s.json.challenge as string),
      });
      expect(r.status, reason).toBe(401);
      expect(r.json.reason, reason).toBe(reason);
    }
    expect(codeEvents()).toEqual([]);
    const tampered = (g: string): string => {
      const [a, b, c] = g.split(".");
      const bytes = Buffer.from(c!, "base64url");
      bytes[0] = bytes[0]! ^ 1;
      return `${a}.${b}.${bytes.toString("base64url")}`;
    };
    h.clock.t += 61_000;
    const s = await start();
    const t = await h.post("/pair/grant", {
      pairingId: s.json.pairingId,
      grant: tampered(h.mintGrant({ nonce: s.json.challenge })),
    });
    expect(t.json.reason).toBe("signature");

    h.clock.t += 61_000;
    const s1 = await start();
    const g = h.mintGrant({ nonce: s1.json.challenge, jti: "same" });
    expect(
      (await h.post("/pair/grant", { pairingId: s1.json.pairingId, grant: g }))
        .status,
    ).toBe(200);
    h.clock.t += 61_000;
    const s2 = await start();
    const replay = h.mintGrant({ nonce: s2.json.challenge, jti: "same" });
    const r2 = await h.post("/pair/grant", {
      pairingId: s2.json.pairingId,
      grant: replay,
    });
    expect(r2.json.reason).toBe("replay");
  });

  it("a grant for another project than start is refused as claims", async () => {
    const s = await start();
    const r = await h.post("/pair/grant", {
      pairingId: s.json.pairingId,
      grant: h.mintGrant({
        nonce: s.json.challenge,
        project_id: "22222222-2222-4222-8222-222222222222",
      }),
    });
    expect(r.status).toBe(401);
    expect(r.json.reason).toBe("claims");
  });

  it("a keys server outage answers 503 and does not count as an attacker failure", async () => {
    h.setKeysMode("500");
    for (let i = 0; i < 6; i += 1) {
      h.clock.t += 61_000;
      const s = await start();
      const r = await h.post("/pair/grant", {
        pairingId: s.json.pairingId,
        grant: h.mintGrant({ nonce: s.json.challenge }),
      });
      expect(r.status).toBe(503);
    }
    h.setKeysMode("ok");
    await expect(h.pair()).resolves.toBeDefined();
  });

  it("kills a pairing after 5 wrong codes, even when the 6th is right", async () => {
    const s = await start();
    const g = await h.post("/pair/grant", {
      pairingId: s.json.pairingId,
      grant: h.mintGrant({ nonce: s.json.challenge }),
    });
    expect(g.status).toBe(200);
    const right = (codeEvents()[0] as { code: string }).code;
    const wrong = right === "00000000" ? "11111111" : "00000000";
    for (let i = 0; i < 5; i += 1) {
      const r = await h.post("/pair/complete", {
        pairingId: s.json.pairingId,
        code: wrong,
      });
      expect(r.status).toBe(401);
      expect(r.json.code).toBe("CODE_INVALID");
    }
    const last = await h.post("/pair/complete", {
      pairingId: s.json.pairingId,
      code: right,
    });
    expect(last.status).toBe(404);
  });

  it("answers 429 for a 6th start within 60 s and recovers after the window", async () => {
    for (let i = 0; i < 5; i += 1) expect((await start()).status).toBe(200);
    const r = await start();
    expect(r.status).toBe(429);
    expect(r.json.code).toBe("RATE_LIMITED");
    h.clock.t += 61_000;
    expect((await start()).status).toBe(200);
  });

  it("refuses to complete from another origin", async () => {
    const h2 = await startHarness({
      allowedOrigins: [ORIGIN, "https://other.example.test"],
    });
    try {
      const s2 = await h2.post("/pair/start", { projectId: PROJECT });
      await h2.post("/pair/grant", {
        pairingId: s2.json.pairingId,
        grant: h2.mintGrant({ nonce: s2.json.challenge }),
      });
      const code = (
        h2.events.find((e) => e.event === "pairing_code") as { code: string }
      ).code;
      const r = await h2.post(
        "/pair/complete",
        { pairingId: s2.json.pairingId, code },
        { origin: "https://other.example.test" },
      );
      expect(r.status).toBe(401);
      expect(r.json.code).toBe("ORIGIN_MISMATCH");
    } finally {
      await h2.close();
    }
  });

  it("disables pairing with 423 after 25 failures until restart", async () => {
    for (let i = 0; i < 25; i += 1) {
      h.clock.t += 61_000;
      const s = await start();
      await h.post("/pair/grant", {
        pairingId: s.json.pairingId,
        grant: h.mintGrant({ nonce: "wrong" }),
      });
    }
    h.clock.t += 61_000;
    const r = await start();
    expect(r.status).toBe(423);
    expect(r.json.code).toBe("PAIRING_DISABLED");
  });

  it("an expired code (fake clock) is refused", async () => {
    const s = await start();
    await h.post("/pair/grant", {
      pairingId: s.json.pairingId,
      grant: h.mintGrant({ nonce: s.json.challenge }),
    });
    const right = (codeEvents()[0] as { code: string }).code;
    h.clock.t += 5 * 60_000 + 1000;
    const r = await h.post("/pair/complete", {
      pairingId: s.json.pairingId,
      code: right,
    });
    expect(r.status).toBe(404);
  });

  it("a pairing without a grant expires after 5 minutes", async () => {
    const s = await start();
    h.clock.t += 5 * 60_000 + 1000;
    const r = await h.post("/pair/grant", {
      pairingId: s.json.pairingId,
      grant: h.mintGrant({ nonce: s.json.challenge }),
    });
    expect(r.status).toBe(404);
  });

  it("a code cannot be completed twice", async () => {
    const { pairingId } = await h.pair();
    const code = (codeEvents()[0] as { code: string }).code;
    const r = await h.post("/pair/complete", { pairingId, code });
    expect(r.status).toBe(409);
  });

  it("refuses a grant posted from another origin than start", async () => {
    const other = "https://other.example.test";
    const h2 = await startHarness({ allowedOrigins: [ORIGIN, other] });
    try {
      const s = await h2.post("/pair/start", { projectId: PROJECT });
      const grant = h2.mintGrant({ nonce: s.json.challenge });
      const r = await h2.post(
        "/pair/grant",
        { pairingId: s.json.pairingId, grant },
        { origin: other },
      );
      expect(r.status).toBe(401);
      expect(r.json).toMatchObject({ code: "GRANT_INVALID", reason: "origin" });
      expect(h2.events.some((e) => e.event === "pairing_code")).toBe(false);
      const again = await h2.post("/pair/grant", {
        pairingId: s.json.pairingId,
        grant,
      });
      expect(again.status).toBe(404);
    } finally {
      await h2.close();
    }
  });

  it("a second grant for the same pairing is refused while the first is verifying and after it succeeds", async () => {
    const s = await start();
    const id = s.json.pairingId as string;
    const release = h.holdKeys();
    const first = h.post("/pair/grant", {
      pairingId: id,
      grant: h.mintGrant({ nonce: s.json.challenge }),
    });
    await vi.waitFor(() => expect(h.keysRequests()).toBe(1));
    const during = await h.post("/pair/grant", {
      pairingId: id,
      grant: h.mintGrant({ nonce: s.json.challenge }),
    });
    expect(during.status).toBe(409);
    expect(during.json.code).toBe("GRANT_ALREADY_USED");
    const early = await h.post("/pair/complete", {
      pairingId: id,
      code: "00000000",
    });
    expect(early.status).toBe(409);
    expect(early.json.code).toBe("GRANT_REQUIRED");
    release();
    expect((await first).status).toBe(200);
    expect(codeEvents()).toHaveLength(1);
    const after = await h.post("/pair/grant", {
      pairingId: id,
      grant: h.mintGrant({ nonce: s.json.challenge }),
    });
    expect(after.status).toBe(409);
    expect(after.json.code).toBe("GRANT_ALREADY_USED");
    expect(codeEvents()).toHaveLength(1);
  });

  it("a long org name is shown truncated and the grant is accepted", async () => {
    const s = await start();
    const r = await h.post("/pair/grant", {
      pairingId: s.json.pairingId,
      grant: h.mintGrant({
        nonce: s.json.challenge,
        org_name: `${"x".repeat(300)}\u001b[31m`,
      }),
    });
    expect(r.status).toBe(200);
    const line = h.lines.find((l) => l.startsWith("Pairing request from"))!;
    expect(line).toContain(`org ${"x".repeat(256)},`);
    expect(line).not.toContain("\u001b");
  });

  it("after a keys outage the same pairing accepts a fresh grant once keys are back", async () => {
    const s = await start();
    h.setKeysMode("500");
    const down = await h.post("/pair/grant", {
      pairingId: s.json.pairingId,
      grant: h.mintGrant({ nonce: s.json.challenge }),
    });
    expect(down.status).toBe(503);
    expect(down.json.code).toBe("GRANT_KEYS_UNAVAILABLE");
    h.setKeysMode("ok");
    h.clock.t += 31_000; // a failed fetch is not cached; allow the refetch
    const up = await h.post("/pair/grant", {
      pairingId: s.json.pairingId,
      grant: h.mintGrant({ nonce: s.json.challenge }),
    });
    expect(up.status).toBe(200);
    expect(codeEvents()).toHaveLength(1);
  });
});
