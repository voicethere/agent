import { request } from "node:http";
import { createRequire } from "node:module";
import { connect } from "node:net";
import type { Socket } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSecretsStore } from "../../src/mcp/settings/secrets-store.js";
import { createWorkspace } from "../../src/mcp/workspace.js";
import { loadVoiceStack } from "../../src/mcp/voice/load-nwr.js";
import {
  type SignalTarget,
  podSecrets,
  voiceTickets,
} from "../../src/mcp/voice/signal-proxy.js";
import {
  closeAllVoiceHosts,
  createVoiceHost,
  voiceHostFor,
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
let upstreamRequests: string[];
/** Stand-in for the internal signaling server: answers 101, then echoes every byte. */
let echo: SignalTarget;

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

const revokeHeaders = (token: string) => ({
  authorization: `Bearer ${token}`,
  origin: ORIGIN,
  "x-voicethere-project": PROJECT,
});

const hostCtx = () => ({
  root: h.root,
  workspace: createWorkspace(h.root),
  transport: "http" as const,
  log: () => undefined,
});

beforeEach(async () => {
  h = await startHarness({ allowedOrigins: [ORIGIN, OTHER] });
  upstreamRequests = [];
  echo = {
    deliver(req, socket, head) {
      upstreamRequests.push(`${req.method} ${req.url}`);
      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
      );
      if (head.length) socket.write(head);
      socket.pipe(socket);
    },
  };
});

afterEach(async () => {
  voiceTickets.revokeAll();
  await closeAllVoiceHosts();
  await h.close();
});

describe("voice signaling proxy", () => {
  it("hands an authenticated upgrade to the signaling server without the token", async () => {
    const { pairingId } = await h.pair();
    const t = voiceTickets.issue({ pairingId, sessionId: "s1", target: echo });
    const u = await upgrade(`/voice/signal?token=${t.ticket}&v=1`);
    expect(u.kind).toBe("upgraded");
    const socket = (u as { socket: Socket }).socket;
    expect(await echoOnce(socket, "ping")).toBe("ping");
    expect(upstreamRequests).toEqual(["GET /ws?v=1"]);
    socket.destroy();
  });

  it("refuses a missing or wrong ticket with 401", async () => {
    const { pairingId } = await h.pair();
    voiceTickets.issue({ pairingId, sessionId: "s1", target: echo });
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
    const t = voiceTickets.issue({ pairingId, sessionId: "s1", target: echo });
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
    expect(upstreamRequests).toEqual([]);
  });

  it("answers 404 for any other upgrade path", async () => {
    expect(await upgrade("/mcp")).toEqual({ kind: "status", status: 404 });
  });

  it("allows one live socket per ticket, and a reconnect after it closes", async () => {
    const { pairingId } = await h.pair();
    const t = voiceTickets.issue({ pairingId, sessionId: "s1", target: echo });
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
    const t = voiceTickets.issue({ pairingId, sessionId: "s1", target: echo });
    const path = `/voice/signal?token=${t.ticket}`;
    const u = (await upgrade(path)) as { socket: Socket };
    voiceTickets.revokeSession("s1");
    await closed(u.socket);
    expect(await upgrade(path)).toEqual({ kind: "status", status: 401 });
  });

  it("closes the client socket when the hand-over fails", async () => {
    const { pairingId } = await h.pair();
    const broken: SignalTarget = {
      deliver() {
        throw new Error("gone");
      },
    };
    const t = voiceTickets.issue({
      pairingId,
      sessionId: "s1",
      target: broken,
    });
    expect(await upgrade(`/voice/signal?token=${t.ticket}`)).toEqual({
      kind: "closed",
    });
  });

  it("lets the pod's server peer in with its secret, without an Origin, and strips the secret", async () => {
    const secret = podSecrets.create(echo);
    try {
      const u = await upgrade(`/voice/signal?pod=${secret}&x=1`, null);
      expect(u.kind).toBe("upgraded");
      (u as { socket: Socket }).socket.destroy();
      expect(upstreamRequests).toEqual(["GET /ws?x=1"]);
      expect(await upgrade("/voice/signal?pod=wrong", null)).toEqual({
        kind: "status",
        status: 401,
      });
      expect(
        await upgrade(
          `/voice/signal?pod=${secret}`,
          "https://evil.example.test",
        ),
      ).toEqual({
        kind: "status",
        status: 403,
      });
    } finally {
      podSecrets.remove(echo);
    }
    expect(await upgrade(`/voice/signal?pod=${secret}`, null)).toEqual({
      kind: "status",
      status: 401,
    });
  });

  it("refuses the ticket once the pairing's tokens expired", async () => {
    const { pairingId } = await h.pair();
    const t = voiceTickets.issue({ pairingId, sessionId: "s1", target: echo });
    h.clock.t += 61 * 60_000;
    expect(await upgrade(`/voice/signal?token=${t.ticket}`)).toEqual({
      kind: "status",
      status: 401,
    });
  });
});

describe("voice host behind the proxy", () => {
  it("voice start opens no extra listening port: signaling is attached to a pipe and reached in-process", async () => {
    const { pairingId } = await h.pair();
    const f = fakeStack();
    const voice = createVoiceHost(
      hostCtx(),
      fakeAgentHost(),
      createSecretsStore(h.root),
      {
        loadStack: async () => f.stack,
        resolveOverride: MOCK_RESOLVE,
      },
    );
    const s = await voice.start(
      { id: pairingId, transport: "http", pairingId },
      {},
    );
    const opts = f.signaling.options[0]!;
    expect(opts.path).toBe("/ws");
    // The attached server listens on a socket path, not on a TCP port.
    const address = opts.server!.address();
    expect(typeof address).toBe("string");
    expect(voice.signalingAddress()).toBe(address);
    // The pod's server peer joins through the authenticated endpoint on the MCP port.
    expect(f.pods[0]!.options.signalingUrl).toMatch(
      new RegExp(
        `^ws://127\\.0\\.0\\.1:${h.port}/voice/signal\\?pod=[A-Za-z0-9_-]{43}$`,
      ),
    );
    // A direct connection to the socket path is dropped at once.
    const direct = connect(address as string);
    direct.on("error", () => undefined);
    await closed(direct as Socket);
    // The browser path still works, handed over in-process.
    const u = await upgrade(`/voice/signal?token=${s.joinToken}`);
    expect(u.kind).toBe("upgraded");
    expect(await echoOnce((u as { socket: Socket }).socket, "hi")).toBe("hi");
    expect(f.signaling.delivered).toEqual(["/ws"]);
    await voice.close("shutdown");
    expect(voice.signalingAddress()).toBeNull();
  });

  it("closes the proxied socket and stops the voice session on pairing revoke", async () => {
    const { token, pairingId } = await h.pair();
    const agent = fakeAgentHost();
    const voice = voiceHostFor(hostCtx(), agent, createSecretsStore(h.root), {
      loadStack: async () => fakeStack().stack,
      resolveOverride: MOCK_RESOLVE,
    });
    const s = await voice.start(
      { id: pairingId, transport: "http", pairingId },
      {},
    );
    const up = await upgrade(`/voice/signal?token=${s.joinToken}`);
    expect(up.kind).toBe("upgraded");
    const r = await h.post("/pair/revoke", {}, revokeHeaders(token));
    expect(r.status).toBe(200);
    await closed((up as { socket: Socket }).socket);
    await expect.poll(() => voice.live).toBe(false);
    expect(agent.stops).toEqual(["pairing_revoked"]);
    expect(voiceTickets.size()).toBe(0);
  });

  it("stops the voice session on token expiry when the sweep runs", async () => {
    const { pairingId } = await h.pair();
    const agent = fakeAgentHost();
    const voice = voiceHostFor(hostCtx(), agent, createSecretsStore(h.root), {
      loadStack: async () => fakeStack().stack,
      resolveOverride: MOCK_RESOLVE,
    });
    await voice.start({ id: pairingId, transport: "http", pairingId }, {});
    await h.http.sweep();
    expect(voice.live).toBe(true);
    h.clock.t += 61 * 60_000;
    await h.http.sweep();
    expect(voice.live).toBe(false);
    expect(agent.stops).toEqual(["pairing_expired"]);
    expect(voiceTickets.size()).toBe(0);
  });

  it("server close stops voice with shutdown and closes the proxied socket", async () => {
    const { pairingId } = await h.pair();
    const agent = fakeAgentHost();
    const voice = voiceHostFor(hostCtx(), agent, createSecretsStore(h.root), {
      loadStack: async () => fakeStack().stack,
      resolveOverride: MOCK_RESOLVE,
    });
    const s = await voice.start(
      { id: pairingId, transport: "http", pairingId },
      {},
    );
    const u = await upgrade(`/voice/signal?token=${s.joinToken}`);
    expect(u.kind).toBe("upgraded");
    await h.http.close();
    await closed((u as { socket: Socket }).socket);
    expect(agent.stops).toEqual(["shutdown"]);
    expect(voiceTickets.size()).toBe(0);
    expect(voice.live).toBe(false);
  });
});

describe("pod secret and the real signaling server", () => {
  const podOf = (url: string): string => new URL(url).searchParams.get("pod")!;

  it("the pod secret is per session and refused after the session stops", async () => {
    const { pairingId } = await h.pair();
    const f = fakeStack();
    const voice = createVoiceHost(
      hostCtx(),
      fakeAgentHost(),
      createSecretsStore(h.root),
      {
        loadStack: async () => f.stack,
        resolveOverride: MOCK_RESOLVE,
      },
    );
    const caller = { id: pairingId, transport: "http" as const, pairingId };
    const first = await voice.start(caller, {});
    const old = podOf(f.pods[0]!.options.signalingUrl);
    const live = await upgrade(`/voice/signal?pod=${old}`, null);
    expect(live.kind).toBe("upgraded");
    (live as { socket: Socket }).socket.destroy();
    await voice.stop(pairingId, first.sessionId, "user_stop");
    expect(await upgrade(`/voice/signal?pod=${old}`, null)).toEqual({
      kind: "status",
      status: 401,
    });
    await voice.start(caller, {});
    const next = podOf(f.pods[1]!.options.signalingUrl);
    expect(next).not.toBe(old);
    expect(await upgrade(`/voice/signal?pod=${old}`, null)).toEqual({
      kind: "status",
      status: 401,
    });
    await voice.close("shutdown");
  });

  it("real SignalingServer on the pipe binds no TCP port and accepts the in-process upgrade", async () => {
    const { pairingId } = await h.pair();
    const real = await loadVoiceStack(h.root);
    const voice = createVoiceHost(
      hostCtx(),
      fakeAgentHost(),
      createSecretsStore(h.root),
      {
        loadStack: async () => ({
          ...real,
          helpers: fakeStack().stack.helpers,
        }),
        resolveOverride: MOCK_RESOLVE,
      },
    );
    const s = await voice.start(
      { id: pairingId, transport: "http", pairingId },
      {},
    );
    expect(typeof voice.signalingAddress()).toBe("string");
    const req = createRequire(require.resolve("@node-webrtc-rust/signaling"));
    // `ws` comes with @node-webrtc-rust/signaling; only the calls used here are typed.
    type Ws = {
      once(e: "open" | "close", f: () => void): void;
      once(e: "error", f: (err: unknown) => void): void;
      close(): void;
    };
    const WebSocket = req("ws") as new (
      url: string,
      o: { origin: string },
    ) => Ws;
    const ws = new WebSocket(`${s.signalingUrl}?token=${s.joinToken}`, {
      origin: ORIGIN,
    });
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    const wsClosed = new Promise<void>((resolve) =>
      ws.once("close", () => resolve()),
    );
    await voice.close("shutdown");
    await wsClosed;
    expect(voice.signalingAddress()).toBeNull();
  });
});
