import { type Server, createServer, request } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSecretsStore } from "../../src/mcp/settings/secrets-store.js";
import { createWorkspace } from "../../src/mcp/workspace.js";
import { voiceTickets } from "../../src/mcp/voice/signal-proxy.js";
import {
  closeAllVoiceHosts,
  createVoiceHost,
} from "../../src/mcp/voice/voice-host.js";
import {
  type Harness,
  ORIGIN,
  PROJECT,
  startHarness,
} from "./fixtures/http-harness.js";
import {
  MOCK_RESOLVE,
  fakeAgentHost,
  fakeStack,
} from "./fixtures/voice-fakes.js";

const OTHER = "https://other.example.test";

let h: Harness;
let echo: Server;
let echoPort: number;
let upstreamRequests: string[];

type Upgrade =
  | { kind: "upgraded"; socket: Socket }
  | { kind: "status"; status: number }
  | { kind: "closed" };

function upgrade(
  path: string,
  origin: string | null = ORIGIN,
  host?: string,
): Promise<Upgrade> {
  return new Promise((resolve) => {
    const req = request({
      host: "127.0.0.1",
      port: h.port,
      path,
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        ...(origin ? { Origin: origin } : {}),
        ...(host ? { Host: host } : {}),
      },
    });
    req.on("upgrade", (_res, socket) => resolve({ kind: "upgraded", socket }));
    req.on("response", (res) => {
      res.resume();
      resolve({ kind: "status", status: res.statusCode ?? 0 });
    });
    req.on("error", () => resolve({ kind: "closed" }));
    req.end();
  });
}

const echoOnce = (socket: Socket, text: string): Promise<string> =>
  new Promise((resolve) => {
    socket.once("data", (d: Buffer) => resolve(d.toString("utf8")));
    socket.write(text);
  });

const closed = (socket: Socket): Promise<void> =>
  new Promise((resolve) => {
    if (socket.destroyed) return resolve();
    socket.once("close", () => resolve());
  });

beforeEach(async () => {
  h = await startHarness({ allowedOrigins: [ORIGIN, OTHER] });
  upstreamRequests = [];
  // Stub of the internal signaling server: answers 101, then echoes every byte.
  echo = createServer();
  echo.on("upgrade", (req, socket, head) => {
    upstreamRequests.push(`${req.method} ${req.url} host=${req.headers.host}`);
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
    );
    if (head.length) socket.write(head);
    socket.pipe(socket);
  });
  await new Promise<void>((r) => echo.listen(0, "127.0.0.1", r));
  echoPort = (echo.address() as AddressInfo).port;
});

afterEach(async () => {
  voiceTickets.revokeAll();
  await closeAllVoiceHosts();
  await h.close();
  echo.closeAllConnections();
  await new Promise<void>((r) => echo.close(() => r()));
});

describe("voice signaling proxy", () => {
  it("proxies an authenticated upgrade to the internal server without the token", async () => {
    const { pairingId } = await h.pair();
    const t = voiceTickets.issue({
      pairingId,
      sessionId: "s1",
      upstreamPort: echoPort,
    });
    const u = await upgrade(`/voice/signal?token=${t.ticket}&v=1`);
    expect(u.kind).toBe("upgraded");
    const socket = (u as { socket: Socket }).socket;
    expect(await echoOnce(socket, "ping")).toBe("ping");
    expect(upstreamRequests).toEqual([
      `GET /ws?v=1 host=127.0.0.1:${echoPort}`,
    ]);
    socket.destroy();
  });

  it("refuses a missing or wrong ticket with 401", async () => {
    const { pairingId } = await h.pair();
    voiceTickets.issue({ pairingId, sessionId: "s1", upstreamPort: echoPort });
    expect(await upgrade("/voice/signal")).toEqual({
      kind: "status",
      status: 401,
    });
    expect(await upgrade("/voice/signal?token=wrong")).toEqual({
      kind: "status",
      status: 401,
    });
    expect(upstreamRequests).toEqual([]);
  });

  it("refuses a foreign Origin (403), a bad Host (403) and another allowed Origin than the pairing's (401)", async () => {
    const { pairingId } = await h.pair();
    const t = voiceTickets.issue({
      pairingId,
      sessionId: "s1",
      upstreamPort: echoPort,
    });
    const path = `/voice/signal?token=${t.ticket}`;
    expect(await upgrade(path, "https://evil.example.test")).toEqual({
      kind: "status",
      status: 403,
    });
    expect(await upgrade(path, ORIGIN, "evil.example.test")).toEqual({
      kind: "status",
      status: 403,
    });
    expect(await upgrade(path, OTHER)).toEqual({ kind: "status", status: 401 });
    expect(await upgrade(path, null)).toEqual({ kind: "status", status: 401 });
  });

  it("answers 404 for any other upgrade path", async () => {
    expect(await upgrade("/mcp")).toEqual({ kind: "status", status: 404 });
  });

  it("allows one live socket per ticket, and a reconnect after it closes", async () => {
    const { pairingId } = await h.pair();
    const t = voiceTickets.issue({
      pairingId,
      sessionId: "s1",
      upstreamPort: echoPort,
    });
    const path = `/voice/signal?token=${t.ticket}`;
    const first = (await upgrade(path)) as { socket: Socket };
    expect(await echoOnce(first.socket, "a")).toBe("a");
    expect(await upgrade(path)).toEqual({ kind: "status", status: 401 });
    first.socket.destroy();
    await closed(first.socket);
    await expect.poll(() => voiceTickets.liveSockets()).toBe(0);
    const again = await upgrade(path);
    expect(again.kind).toBe("upgraded");
    (again as { socket: Socket }).socket.destroy();
  });

  it("closes the socket and refuses the ticket once the session's ticket is revoked", async () => {
    const { pairingId } = await h.pair();
    const t = voiceTickets.issue({
      pairingId,
      sessionId: "s1",
      upstreamPort: echoPort,
    });
    const path = `/voice/signal?token=${t.ticket}`;
    const u = (await upgrade(path)) as { socket: Socket };
    voiceTickets.revokeSession("s1");
    await closed(u.socket);
    expect(await upgrade(path)).toEqual({ kind: "status", status: 401 });
  });

  it("closes the client socket when the internal server refuses connections", async () => {
    const { pairingId } = await h.pair();
    const gone = createServer();
    await new Promise<void>((r) => gone.listen(0, "127.0.0.1", r));
    const deadPort = (gone.address() as AddressInfo).port;
    await new Promise<void>((r) => gone.close(() => r()));
    const t = voiceTickets.issue({
      pairingId,
      sessionId: "s1",
      upstreamPort: deadPort,
    });
    expect(await upgrade(`/voice/signal?token=${t.ticket}`)).toEqual({
      kind: "closed",
    });
  });

  it("closes the proxied socket and stops the voice session on pairing revoke", async () => {
    const { token, pairingId } = await h.pair();
    const agent = fakeAgentHost();
    const voice = createVoiceHost(
      {
        root: h.root,
        workspace: createWorkspace(h.root),
        transport: "http",
        log: () => undefined,
      },
      agent,
      createSecretsStore(h.root),
      {
        loadStack: async () => fakeStack(echoPort).stack,
        resolveOverride: MOCK_RESOLVE,
      },
    );
    const s = await voice.start(
      { id: pairingId, transport: "http", pairingId },
      {},
    );
    const up = await upgrade(
      new URL(s.signalingUrl).pathname + `?token=${s.joinToken}`,
    );
    expect(up.kind).toBe("upgraded");
    const u = up as { socket: Socket };
    const r = await h.post(
      "/pair/revoke",
      {},
      {
        authorization: `Bearer ${token}`,
        origin: ORIGIN,
        "x-voicethere-project": PROJECT,
      },
    );
    expect(r.status).toBe(200);
    await closed(u.socket);
    expect(voiceTickets.size()).toBe(0);
    // Not registered with the shared registry: stop it as the revoke hook would.
    await voice.stopForPairing(pairingId, "pairing_revoked");
    expect(agent.stops).toEqual(["pairing_revoked"]);
    expect(voice.live).toBe(false);
  });

  it("refuses the ticket once the pairing's tokens expired", async () => {
    const { pairingId } = await h.pair();
    const t = voiceTickets.issue({
      pairingId,
      sessionId: "s1",
      upstreamPort: echoPort,
    });
    h.clock.t += 61 * 60_000;
    expect(await upgrade(`/voice/signal?token=${t.ticket}`)).toEqual({
      kind: "status",
      status: 401,
    });
  });
});

describe("voice stop on revoke and expiry (shared registry)", () => {
  async function liveVoice(pairingId: string) {
    const { voiceHostFor } = await import("../../src/mcp/voice/voice-host.js");
    const agent = fakeAgentHost();
    const store = createSecretsStore(h.root);
    const ctx = {
      root: h.root,
      workspace: createWorkspace(h.root),
      transport: "http" as const,
      log: () => undefined,
    };
    // The registry is keyed by root; the agent host is the fake, so nothing is spawned.
    const voice = voiceHostFor(ctx, agent, store, {
      loadStack: async () => fakeStack().stack,
      resolveOverride: MOCK_RESOLVE,
    });
    await voice.start({ id: pairingId, transport: "http", pairingId }, {});
    return { voice, agent };
  }

  it("stops the voice session when the pairing is revoked", async () => {
    const { token, pairingId } = await h.pair();
    const { voice, agent } = await liveVoice(pairingId);
    await h.post(
      "/pair/revoke",
      {},
      {
        authorization: `Bearer ${token}`,
        origin: ORIGIN,
        "x-voicethere-project": PROJECT,
      },
    );
    await expect.poll(() => voice.live).toBe(false);
    expect(agent.stops).toEqual(["pairing_revoked"]);
  });

  it("stops the voice session on token expiry when the sweep runs", async () => {
    const { pairingId } = await h.pair();
    const { voice, agent } = await liveVoice(pairingId);
    await h.http.sweep();
    expect(voice.live).toBe(true);
    h.clock.t += 61 * 60_000;
    await h.http.sweep();
    expect(voice.live).toBe(false);
    expect(agent.stops).toEqual(["pairing_expired"]);
    expect(voiceTickets.size()).toBe(0);
  });
});
