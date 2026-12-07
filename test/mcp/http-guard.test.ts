import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type Harness,
  ORIGIN,
  rawRequest,
  startHarness,
} from "./fixtures/http-harness.js";

let h: Harness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(async () => {
  await h.close();
});

const hdr = (extra: Record<string, string> = {}): Record<string, string> => ({
  host: `127.0.0.1:${h.port}`,
  ...extra,
});

describe("HTTP guard", () => {
  it("serves /healthz with no secrets on an allowed Host", async () => {
    const r = await rawRequest(h.port, "/healthz", { headers: hdr() });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ ok: true, name: "proj", kind: "none" });
  });

  it("accepts the localhost Host name too", async () => {
    const r = await rawRequest(h.port, "/healthz", {
      headers: { host: `localhost:${h.port}` },
    });
    expect(r.status).toBe(200);
  });

  it("denies a foreign Host with 403 HOST_DENIED (DNS rebinding)", async () => {
    const r = await rawRequest(h.port, "/healthz", {
      headers: { host: `evil.com:${h.port}` },
    });
    expect(r.status).toBe(403);
    expect(r.json.code).toBe("HOST_DENIED");
  });

  it("denies a Host with the wrong port", async () => {
    const r = await rawRequest(h.port, "/healthz", {
      headers: { host: "127.0.0.1:1" },
    });
    expect(r.status).toBe(403);
  });

  it("denies a present but foreign Origin with 403 and no CORS headers", async () => {
    const r = await rawRequest(h.port, "/healthz", {
      headers: hdr({ origin: "https://evil.example" }),
    });
    expect(r.status).toBe(403);
    expect(r.json.code).toBe("ORIGIN_DENIED");
    expect(r.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("echoes the exact allowed origin, with Vary, never *", async () => {
    const r = await rawRequest(h.port, "/healthz", {
      headers: hdr({ origin: ORIGIN }),
    });
    expect(r.headers["access-control-allow-origin"]).toBe(ORIGIN);
    expect(r.headers.vary).toContain("Origin");
    const pre = await rawRequest(h.port, "/mcp", {
      method: "OPTIONS",
      headers: hdr({ origin: ORIGIN }),
    });
    expect(pre.status).toBe(204);
    expect(pre.headers["access-control-allow-origin"]).toBe(ORIGIN);
    expect(String(pre.headers["access-control-allow-headers"])).toContain(
      "authorization",
    );
    for (const reply of [r, pre]) {
      for (const v of Object.values(reply.headers)) expect(v).not.toBe("*");
    }
  });

  it("answers 413 for a 9 MiB body and keeps serving", async () => {
    const r = await rawRequest(h.port, "/pair/start", {
      method: "POST",
      headers: hdr({ origin: ORIGIN, "content-type": "application/json" }),
      body: Buffer.alloc(9 * 1024 * 1024, 0x20),
    });
    expect(r.status).toBe(413);
    const ok = await rawRequest(h.port, "/healthz", { headers: hdr() });
    expect(ok.status).toBe(200);
  });

  it("answers 415 for text/plain", async () => {
    const r = await rawRequest(h.port, "/pair/start", {
      method: "POST",
      headers: hdr({ origin: ORIGIN, "content-type": "text/plain" }),
      body: "{}",
    });
    expect(r.status).toBe(415);
  });

  it("answers 400 for a body that is not the expected shape and keeps serving", async () => {
    for (const body of ["[]", "null", "{", '{"projectId":5}']) {
      const r = await rawRequest(h.port, "/pair/start", {
        method: "POST",
        headers: hdr({ origin: ORIGIN, "content-type": "application/json" }),
        body,
      });
      expect(r.status).toBe(400);
    }
    const ok = await rawRequest(h.port, "/healthz", { headers: hdr() });
    expect(ok.status).toBe(200);
  });

  it("refuses pairing without an Origin header", async () => {
    const r = await rawRequest(h.port, "/pair/start", {
      method: "POST",
      headers: hdr({ "content-type": "application/json" }),
      body: JSON.stringify({
        projectId: "11111111-1111-4111-8111-111111111111",
      }),
    });
    expect(r.status).toBe(403);
  });

  it("binds to 127.0.0.1 only", () => {
    expect((h.http.server.address() as { address: string }).address).toBe(
      "127.0.0.1",
    );
  });
});
