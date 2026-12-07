import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type Harness,
  ORIGIN,
  PROJECT,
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

const mcpHeaders = (
  token: string,
  extra: Record<string, string> = {},
): Record<string, string> => ({
  host: `127.0.0.1:${h.port}`,
  origin: ORIGIN,
  authorization: `Bearer ${token}`,
  "x-voicethere-project": PROJECT,
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
  ...extra,
});

const INIT = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "t", version: "0" },
  },
});

function client(
  token: string,
  extra: Record<string, string> = {},
): { c: Client; t: StreamableHTTPClientTransport } {
  const t = new StreamableHTTPClientTransport(
    new URL(`http://127.0.0.1:${h.port}/mcp`),
    {
      requestInit: {
        headers: {
          Authorization: `Bearer ${token}`,
          "X-VoiceThere-Project": PROJECT,
          Origin: ORIGIN,
          ...extra,
        },
      },
    },
  );
  return { c: new Client({ name: "t", version: "0" }), t };
}

describe("MCP over HTTP", () => {
  it("lists tools through the SDK client with a paired token", async () => {
    const { token } = await h.pair();
    const { c, t } = client(token);
    await c.connect(t);
    const tools = await c.listTools();
    expect(tools.tools.map((x) => x.name)).toContain("project_info");
    await c.close();
  });

  it("denies /mcp without a bearer token (401)", async () => {
    const r = await rawRequest(h.port, "/mcp", {
      method: "POST",
      headers: mcpHeaders("", { authorization: "" }),
      body: INIT,
    });
    expect(r.status).toBe(401);
    expect(r.json.code).toBe("UNAUTHORIZED");
  });

  it("denies a token used from a different Origin (401)", async () => {
    const h2 = await startHarness({
      allowedOrigins: [ORIGIN, "https://other.example.test"],
    });
    try {
      const { token } = await h2.pair();
      const r = await rawRequest(h2.port, "/mcp", {
        method: "POST",
        headers: {
          ...mcpHeaders(token, { origin: "https://other.example.test" }),
          host: `127.0.0.1:${h2.port}`,
        },
        body: INIT,
      });
      expect(r.status).toBe(401);
    } finally {
      await h2.close();
    }
  });

  it("denies a token with a different X-VoiceThere-Project (401)", async () => {
    const { token } = await h.pair();
    const r = await rawRequest(h.port, "/mcp", {
      method: "POST",
      headers: mcpHeaders(token, {
        "x-voicethere-project": "22222222-2222-4222-8222-222222222222",
      }),
      body: INIT,
    });
    expect(r.status).toBe(401);
  });

  it("denies a request with no Origin header even with a valid token", async () => {
    const { token } = await h.pair();
    const headers = mcpHeaders(token);
    delete (headers as Record<string, string | undefined>).origin;
    const r = await rawRequest(h.port, "/mcp", {
      method: "POST",
      headers,
      body: INIT,
    });
    expect(r.status).toBe(401);
  });

  it("denies a revoked token (401) and closes its MCP sessions", async () => {
    const { token } = await h.pair();
    const { c, t } = client(token);
    await c.connect(t);
    const rev = await h.post("/pair/revoke", {}, mcpHeaders(token));
    expect(rev.status).toBe(200);
    const r = await rawRequest(h.port, "/mcp", {
      method: "POST",
      headers: mcpHeaders(token),
      body: INIT,
    });
    expect(r.status).toBe(401);
    await expect(c.listTools()).rejects.toBeDefined();
    await c.close().catch(() => undefined);
  });

  it("refresh keeps the old token valid until its own TTL, then both follow their TTL", async () => {
    const { token } = await h.pair();
    h.clock.t += 30 * 60_000;
    const ref = await h.post("/pair/refresh", {}, mcpHeaders(token));
    expect(ref.status).toBe(200);
    const next = ref.json.token as string;
    expect(next).not.toBe(token);
    const ok = (tok: string): Promise<number> =>
      rawRequest(h.port, "/mcp", {
        method: "POST",
        headers: mcpHeaders(tok),
        body: INIT,
      }).then((r) => r.status);
    expect(await ok(token)).toBe(200);
    expect(await ok(next)).toBe(200);
    h.clock.t += 31 * 60_000; // old token past 60 min, new one at 31 min
    expect(await ok(token)).toBe(401);
    expect(await ok(next)).toBe(200);
    h.clock.t += 30 * 60_000;
    expect(await ok(next)).toBe(401);
  });

  it("drops the oldest token when a third is issued", async () => {
    const { token } = await h.pair();
    const t2 = (await h.post("/pair/refresh", {}, mcpHeaders(token))).json
      .token as string;
    const t3 = (await h.post("/pair/refresh", {}, mcpHeaders(t2))).json
      .token as string;
    const status = (tok: string): Promise<number> =>
      rawRequest(h.port, "/mcp", {
        method: "GET",
        headers: mcpHeaders(tok),
      }).then((r) => r.status);
    expect(await status(token)).toBe(401);
    expect(await status(t2)).not.toBe(401);
    expect(await status(t3)).not.toBe(401);
  });

  it("a session id from pairing A used with B's token is 404", async () => {
    const a = await h.pair();
    const ra = await rawRequest(h.port, "/mcp", {
      method: "POST",
      headers: mcpHeaders(a.token),
      body: INIT,
    });
    const sid = String(ra.headers["mcp-session-id"]);
    expect(sid.length).toBeGreaterThan(10);
    h.clock.t += 61_000;
    const b = await h.pair();
    const rb = await rawRequest(h.port, "/mcp", {
      method: "POST",
      headers: mcpHeaders(b.token, { "mcp-session-id": sid }),
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    expect(rb.status).toBe(404);
  });

  it("caps MCP sessions per pairing at 4 with 429", async () => {
    const { token } = await h.pair();
    for (let i = 0; i < 4; i += 1) {
      const r = await rawRequest(h.port, "/mcp", {
        method: "POST",
        headers: mcpHeaders(token),
        body: INIT,
      });
      expect(r.status).toBe(200);
    }
    const r = await rawRequest(h.port, "/mcp", {
      method: "POST",
      headers: mcpHeaders(token),
      body: INIT,
    });
    expect(r.status).toBe(429);
  });

  it("a non-initialize POST without a session id is 400", async () => {
    const { token } = await h.pair();
    const r = await rawRequest(h.port, "/mcp", {
      method: "POST",
      headers: mcpHeaders(token),
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    expect(r.status).toBe(400);
  });

  it("a failed initialize does not use up a session slot", async () => {
    const { token } = await h.pair();
    for (let i = 0; i < 10; i += 1) {
      // Without text/event-stream in Accept the transport answers 406.
      const r = await rawRequest(h.port, "/mcp", {
        method: "POST",
        headers: mcpHeaders(token, { accept: "application/json" }),
        body: INIT,
      });
      expect(r.status).toBe(406);
    }
    const ok = await rawRequest(h.port, "/mcp", {
      method: "POST",
      headers: mcpHeaders(token),
      body: INIT,
    });
    expect(ok.status).toBe(200);
  });

  it("sessions of a pairing whose tokens expired are swept before the limit", async () => {
    const open = async (token: string, n: number): Promise<number[]> => {
      const out: number[] = [];
      for (let i = 0; i < n; i += 1) {
        const r = await rawRequest(h.port, "/mcp", {
          method: "POST",
          headers: mcpHeaders(token),
          body: INIT,
        });
        out.push(r.status);
      }
      return out;
    };
    const a = await h.pair();
    expect(await open(a.token, 4)).toEqual([200, 200, 200, 200]);
    h.clock.t += 61_000;
    const b = await h.pair();
    expect(await open(b.token, 4)).toEqual([200, 200, 200, 200]);
    h.clock.t += 61 * 60_000;
    const c = await h.pair();
    expect(await open(c.token, 4)).toEqual([200, 200, 200, 200]);
  });

  it("the sweep closes the swept sessions' transports", async () => {
    const spy = vi.spyOn(StreamableHTTPServerTransport.prototype, "close");
    try {
      const a = await h.pair();
      for (let i = 0; i < 4; i += 1) {
        const r = await rawRequest(h.port, "/mcp", {
          method: "POST",
          headers: mcpHeaders(a.token),
          body: INIT,
        });
        expect(r.status).toBe(200);
      }
      h.clock.t += 61 * 60_000;
      const b = await h.pair();
      spy.mockClear();
      const r = await rawRequest(h.port, "/mcp", {
        method: "POST",
        headers: mcpHeaders(b.token),
        body: INIT,
      });
      expect(r.status).toBe(200);
      expect(spy.mock.calls.length).toBeGreaterThanOrEqual(4);
    } finally {
      spy.mockRestore();
    }
  });
});
