import { execFileSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { McpContext } from "../../src/mcp/context.js";
import {
  agentHostFor,
  createAgentHost,
  liveAgentHostCount,
  stopAllAgentHosts,
} from "../../src/mcp/host/agent-host.js";
import type { VoiceBridge } from "../../src/mcp/host/ipc-table.js";
import { createVoiceThereMcpServer } from "../../src/mcp/server.js";
import { createSecretsStore } from "../../src/mcp/settings/secrets-store.js";
import {
  VoiceDepsMissingError,
  loadVoiceStack,
} from "../../src/mcp/voice/load-nwr.js";
import { voiceTickets } from "../../src/mcp/voice/signal-proxy.js";
import {
  POD_CLOSE_TIMEOUT_MS,
  WEBRTC_DEBUG_WARNING,
  type VoiceHostDeps,
  closeAllVoiceHosts,
  createVoiceHost,
  voiceHostFor,
} from "../../src/mcp/voice/voice-host.js";
import { createWorkspace } from "../../src/mcp/workspace.js";
import { ORIGIN, startHarness } from "./fixtures/http-harness.js";
import {
  MOCK_RESOLVE,
  fakeAgentHost,
  fakeStack,
} from "./fixtures/voice-fakes.js";

const FIXTURES = join(__dirname, "fixtures");
let root: string;
let logs: string[];
const roots: string[] = [];

function useFixture(name: string, dir = root): void {
  cpSync(join(FIXTURES, name), dir, { recursive: true });
  mkdirSync(join(dir, "node_modules", "@voicethere"), { recursive: true });
  symlinkSync(
    join(__dirname, "../.."),
    join(dir, "node_modules", "@voicethere", "agent"),
  );
}

function ctxFor(dir: string, extra: Partial<McpContext> = {}): McpContext {
  const workspace = createWorkspace(dir);
  return {
    root: workspace.root,
    workspace,
    transport: "http",
    pairingId: "pair-a",
    log: (m) => logs.push(m),
    ...extra,
  };
}

async function connect(ctx: McpContext, deps?: VoiceHostDeps) {
  const server = createVoiceThereMcpServer(ctx, deps);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const c = new Client({ name: "test", version: "0.0.0" });
  await Promise.all([server.connect(a), c.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res = (await c.callTool({ name, arguments: args })) as {
      isError?: boolean;
      structuredContent?: unknown;
      content: Array<{ text: string }>;
    };
    return {
      isError: res.isError === true,
      out: (res.structuredContent ?? JSON.parse(res.content[0]!.text)) as any,
    };
  };
  return { c, call };
}

function leftoverPids(): string {
  return roots
    .map((r) => {
      try {
        return execFileSync("pgrep", ["-f", `${r}/.voicethere/build/agent-`])
          .toString()
          .trim();
      } catch {
        return "";
      }
    })
    .join("");
}

function fakePeer(roomId: string) {
  const spoken: string[] = [];
  const sent: unknown[] = [];
  return {
    spoken,
    sent,
    ctx: {
      roomId,
      peerId: "client-1",
      speak: async (t: string) => {
        spoken.push(t);
      },
      sendToClient: (p: unknown) => sent.push(p),
      sendBinaryToClient: () => undefined,
    },
  };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vt-voice-"));
  roots.push(root);
  logs = [];
});
afterEach(async () => {
  await closeAllVoiceHosts();
  await stopAllAgentHosts();
  voiceTickets.revokeAll();
  rmSync(root, { recursive: true, force: true });
});

describe("voice host (fake agent host and stack)", () => {
  const caller = {
    id: "pair-a",
    transport: "http" as const,
    pairingId: "pair-a",
  };

  it("a second start while the first is stopping chat gets SESSION_ACTIVE and leaves the first running", async () => {
    let release!: () => void;
    const parkStop = new Promise<void>((r) => {
      release = r;
    });
    const agent = fakeAgentHost({ liveChat: true, parkStop });
    const voice = createVoiceHost(
      ctxFor(root),
      agent,
      createSecretsStore(root),
      {
        loadStack: async () => fakeStack().stack,
        resolveOverride: MOCK_RESOLVE,
      },
    );
    const a = voice.start(caller, {});
    await expect.poll(() => voice.live).toBe(true);
    const b = voice.start({ ...caller, id: "pair-b" }, {});
    await expect(b).rejects.toMatchObject({ code: "SESSION_ACTIVE" });
    release();
    await expect(a).resolves.toMatchObject({ iceServers: [] });
    expect(agent.stops).toEqual(["replaced_by_voice"]);
    expect(voice.live).toBe(true);
  });

  it.each([
    ["1", true],
    ["yes", true],
    [" TRUE ", true],
    ["0", false],
    [undefined, false],
  ])(
    "WEBRTC_DEBUG=%s logs the credential warning: %s",
    async (value, warned) => {
      const voice = createVoiceHost(
        ctxFor(root),
        fakeAgentHost(),
        createSecretsStore(root),
        {
          loadStack: async () => fakeStack().stack,
          resolveOverride: MOCK_RESOLVE,
          env: value === undefined ? {} : { WEBRTC_DEBUG: value },
        },
      );
      await voice.start(caller, {});
      expect(logs.filter((l) => l === WEBRTC_DEBUG_WARNING)).toHaveLength(
        warned ? 1 : 0,
      );
      await voice.close("shutdown");
    },
  );

  it("stop waits for the pod to close", async () => {
    let release!: () => void;
    const parked = new Promise<void>((r) => {
      release = r;
    });
    const f = fakeStack({ podClose: () => parked });
    const voice = createVoiceHost(
      ctxFor(root),
      fakeAgentHost(),
      createSecretsStore(root),
      {
        loadStack: async () => f.stack,
        resolveOverride: MOCK_RESOLVE,
      },
    );
    const s = await voice.start(caller, {});
    let stopped = false;
    const p = voice.stop("pair-a", s.sessionId, "user_stop").then(() => {
      stopped = true;
    });
    await expect.poll(() => f.pods[0]!.closed || stopped).toBe(false);
    await Promise.resolve();
    expect(stopped).toBe(false);
    release();
    await p;
    expect(stopped).toBe(true);
    expect(f.pods[0]!.closed).toBe(true);
  });

  it("a pod close that never resolves is bounded", async () => {
    const f = fakeStack({ podClose: () => new Promise<void>(() => {}) });
    const voice = createVoiceHost(
      ctxFor(root),
      fakeAgentHost(),
      createSecretsStore(root),
      {
        loadStack: async () => f.stack,
        resolveOverride: MOCK_RESOLVE,
      },
    );
    const s = await voice.start(caller, {});
    vi.useFakeTimers();
    try {
      const p = voice.stop("pair-a", s.sessionId, "user_stop");
      await vi.advanceTimersByTimeAsync(POD_CLOSE_TIMEOUT_MS);
      await expect(p).resolves.toBe(true);
    } finally {
      vi.useRealTimers();
    }
    expect(logs.some((l) => l.includes("pod close timed out waitedMs="))).toBe(
      true,
    );
    expect(voice.live).toBe(false);
  });

  it("stops a live chat with replaced_by_voice before the voice agent starts", async () => {
    const agent = fakeAgentHost({ liveChat: true });
    const voice = createVoiceHost(
      ctxFor(root),
      agent,
      createSecretsStore(root),
      {
        loadStack: async () => fakeStack().stack,
        resolveOverride: MOCK_RESOLVE,
      },
    );
    await voice.start(caller, {});
    expect(agent.stops).toEqual(["replaced_by_voice"]);
    expect(agent.starts).toEqual(["voice"]);
  });

  it("builds the pod with no ICE servers, voice mode and the internal signaling URL", async () => {
    const f = fakeStack();
    const voice = createVoiceHost(
      ctxFor(root),
      fakeAgentHost(),
      createSecretsStore(root),
      {
        loadStack: async () => f.stack,
        resolveOverride: MOCK_RESOLVE,
      },
    );
    const s = await voice.start(caller, {});
    expect(f.pods).toHaveLength(1);
    expect(f.pods[0]!.options).toMatchObject({
      iceServers: [],
      sessionMode: "voice",
      signalingUrl: expect.stringMatching(
        /^ws:\/\/127\.0\.0\.1:\d+\/voice\/signal\?pod=[A-Za-z0-9_-]{43}$/,
      ),
      syncChannel: { enabled: true },
      voiceConfig: MOCK_RESOLVE().config,
    });
    expect(f.pods[0]!.sessions).toEqual([s.sessionId]);
    expect(s.iceServers).toEqual([]);
    expect(s.signalingUrl).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/voice\/signal$/);
    expect(s.joinToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("allows one voice session, gates stop by owner, and tears everything down on stop", async () => {
    const f = fakeStack();
    const agent = fakeAgentHost();
    const voice = createVoiceHost(
      ctxFor(root),
      agent,
      createSecretsStore(root),
      {
        loadStack: async () => f.stack,
        resolveOverride: MOCK_RESOLVE,
      },
    );
    const s = await voice.start(caller, {});
    await expect(voice.start(caller, {})).rejects.toMatchObject({
      code: "SESSION_ACTIVE",
    });
    await expect(
      voice.stop("pair-b", s.sessionId, "user_stop"),
    ).rejects.toMatchObject({ code: "SESSION_NOT_OWNED" });
    expect(await voice.stop("pair-a", s.sessionId, "user_stop")).toBe(true);
    expect(agent.stops).toEqual(["user_stop"]);
    expect(voice.live).toBe(false);
    expect(f.pods[0]!.closed).toBe(true);
    expect(voiceTickets.size()).toBe(0);
    await voice.close("shutdown");
    expect(f.signaling.closed).toBe(1);
  });

  it("tears down without a pod when the start fails before the pod exists", async () => {
    const f = fakeStack();
    const agent = fakeAgentHost();
    agent.start = async () => {
      throw Object.assign(new Error("build failed"), { code: "BUILD_FAILED" });
    };
    const voice = createVoiceHost(
      ctxFor(root),
      agent,
      createSecretsStore(root),
      {
        loadStack: async () => f.stack,
        resolveOverride: MOCK_RESOLVE,
      },
    );
    await expect(voice.start(caller, {})).rejects.toThrow("build failed");
    expect(f.pods).toHaveLength(0);
    expect(voice.live).toBe(false);
  });

  it("drops client messages past the pre-join cap and logs it", async () => {
    const agent = fakeAgentHost();
    const f = fakeStack();
    const voice = createVoiceHost(
      ctxFor(root),
      agent,
      createSecretsStore(root),
      {
        loadStack: async () => f.stack,
        resolveOverride: MOCK_RESOLVE,
      },
    );
    const s = await voice.start(caller, {});
    const bridge = agent.bridge() as VoiceBridge;
    for (let i = 0; i < 70; i++) bridge.sendToClient({ n: i });
    const peer = fakePeer(s.sessionId);
    f.pods[0]!.options.voiceHandler.onPeerConnected!(peer.ctx);
    expect(peer.sent).toEqual(Array.from({ length: 64 }, (_, i) => ({ n: i })));
    expect(
      logs.filter((l) => /pre-join client messages over cap=64/.test(l)),
    ).toHaveLength(1);
    expect(
      logs.filter((l) => /pre-join dropped speaks=0 clientMessages=6/.test(l)),
    ).toHaveLength(1);
  });

  it("holds client messages until the peer connects and replays them in order with the speaks", async () => {
    const agent = fakeAgentHost();
    const f = fakeStack();
    const voice = createVoiceHost(
      ctxFor(root),
      agent,
      createSecretsStore(root),
      {
        loadStack: async () => f.stack,
        resolveOverride: MOCK_RESOLVE,
      },
    );
    const s = await voice.start(caller, {});
    const bridge = agent.bridge() as VoiceBridge;
    const delta = {
      type: "assistant_delta",
      turnId: "t1",
      text: "hello",
      spoken: true,
    };
    const done = {
      type: "assistant_done",
      turnId: "t1",
      text: "hello",
      spoken: true,
      status: "completed",
    };
    // The greeting: its caption and its audio arrive before the peer joined.
    bridge.sendToClient(delta);
    await bridge.speak("hello");
    bridge.sendToClient(done);
    const order: unknown[] = [];
    const peer = fakePeer(s.sessionId);
    peer.ctx.speak = async (t: string) => {
      order.push({ speak: t });
    };
    peer.ctx.sendToClient = (p: unknown) => order.push(p);
    f.pods[0]!.options.voiceHandler.onPeerConnected!(peer.ctx);
    expect(order).toEqual([delta, { speak: "hello" }, done]);
    // After the join, both go straight to the peer.
    bridge.sendToClient({ ...delta, turnId: "t2" });
    await bridge.speak("again");
    expect(order.slice(3)).toEqual([
      { ...delta, turnId: "t2" },
      { speak: "again" },
    ]);
  });

  it("queues speak until the peer connects, then routes speech and data to the agent", async () => {
    const agent = fakeAgentHost();
    const f = fakeStack();
    const voice = createVoiceHost(
      ctxFor(root),
      agent,
      createSecretsStore(root),
      {
        loadStack: async () => f.stack,
        resolveOverride: MOCK_RESOLVE,
      },
    );
    const s = await voice.start(caller, {});
    const bridge = agent.bridge() as VoiceBridge;
    await bridge.speak("hello");
    const peer = fakePeer(s.sessionId);
    const handler = f.pods[0]!.options.voiceHandler;
    handler.onPeerConnected!(fakePeer("other-room").ctx);
    expect(peer.spoken).toEqual([]);
    handler.onPeerConnected!(peer.ctx);
    expect(peer.spoken).toEqual(["hello"]);
    await bridge.speak("again");
    expect(peer.spoken).toEqual(["hello", "again"]);
    handler.onSpeechEvent!(peer.ctx, { type: "user_speech_final", text: "hi" });
    handler.onDataChannelMessage!(peer.ctx, '{"type":"chat","text":"x"}');
    expect(agent.forwarded).toEqual([
      {
        type: "speech_event",
        sessionId: s.sessionId,
        event: { type: "user_speech_final", text: "hi" },
      },
      {
        type: "data_channel_message",
        sessionId: s.sessionId,
        payload: '{"type":"chat","text":"x"}',
      },
    ]);
    handler.onPeerDisconnected!(peer.ctx);
    await expect.poll(() => voice.live).toBe(false);
    expect(agent.stops).toEqual(["client_disconnected"]);
  });
});

describe("voice tools", () => {
  it("registers exactly the three voice tools", async () => {
    const { c } = await connect(ctxFor(root));
    const { tools } = await c.listTools();
    expect(
      tools
        .map((t) => t.name)
        .filter((n) => n.startsWith("voice_"))
        .sort(),
    ).toEqual([
      "voice_config_get",
      "voice_session_start",
      "voice_session_stop",
    ]);
  });

  it("answers VOICE_HTTP_ONLY on stdio", async () => {
    const { call } = await connect(
      ctxFor(root, { transport: "stdio", pairingId: undefined }),
      {
        loadStack: async () => fakeStack().stack,
        resolveOverride: MOCK_RESOLVE,
      },
    );
    const r = await call("voice_session_start");
    expect(r).toEqual({
      isError: true,
      out: { code: "VOICE_HTTP_ONLY", message: expect.any(String) },
    });
  });

  it("answers VOICE_DEPS_MISSING and lists the packages in voice_config_get", async () => {
    const deps = {
      loadStack: async () => {
        throw new VoiceDepsMissingError(["@node-webrtc-rust/helpers"]);
      },
    };
    const { call } = await connect(ctxFor(root), deps);
    const r = await call("voice_session_start");
    expect(r.isError).toBe(true);
    expect(r.out).toMatchObject({
      code: "VOICE_DEPS_MISSING",
      missing: { packages: ["@node-webrtc-rust/helpers"] },
    });
    const cfg = await call("voice_config_get");
    expect(cfg.out).toMatchObject({
      ready: false,
      missing: { packages: ["@node-webrtc-rust/helpers"] },
    });
  });

  it("answers VOICE_NOT_READY with the missing model and secret, and never the key value", async () => {
    writeFileSync(
      join(root, "voicethere.project.json"),
      JSON.stringify({
        version: 1,
        voice: {
          stt: {
            provider: "deepgram",
            model: "nova-3",
            apiKeySecret: "DEEPGRAM_API_KEY",
          },
          tts: { provider: "local-sherpa", modelId: "tts-en" },
        },
      }),
    );
    const models = join(root, "models");
    const { call } = await connect(ctxFor(root, { modelsDir: models }), {
      loadStack: async () => fakeStack().stack,
    });
    const r = await call("voice_session_start");
    expect(r.out).toMatchObject({
      code: "VOICE_NOT_READY",
      missing: { models: ["tts-en"], secrets: ["DEEPGRAM_API_KEY"] },
    });
    const cfg = await call("voice_config_get");
    expect(cfg.out).toMatchObject({
      ready: false,
      stt: { provider: "deepgram", model: "nova-3" },
      tts: { provider: "local-sherpa" },
      missing: {
        models: ["tts-en"],
        secrets: ["DEEPGRAM_API_KEY"],
        packages: [],
      },
    });
  });

  it("runs the agent for a voice session and leaves nothing running after voice_session_stop", async () => {
    useFixture("speak-voice");
    const f = fakeStack();
    const { call } = await connect(ctxFor(root), {
      loadStack: async () => f.stack,
      resolveOverride: MOCK_RESOLVE,
    });
    const started = await call("voice_session_start");
    expect(started.isError).toBe(false);
    const sessionId = started.out.sessionId as string;
    // The greeting is spoken by the agent before the peer joined: it is queued.
    const peer = fakePeer(sessionId);
    const handler = f.pods[0]!.options.voiceHandler;
    await expect
      .poll(() => logs.some((l) => l.includes("agent ready=true")))
      .toBe(true);
    handler.onPeerConnected!(peer.ctx);
    await expect.poll(() => peer.spoken).toContain("hello");
    handler.onDataChannelMessage!(
      peer.ctx,
      JSON.stringify({ type: "chat", text: "x" }),
    );
    await expect.poll(() => peer.spoken).toContain("echo:x");
    const stopped = await call("voice_session_stop", { sessionId });
    expect(stopped.out).toEqual({ stopped: true });
    expect(liveAgentHostCount()).toBe(0);
    expect(f.pods[0]!.closed).toBe(true);
    expect(voiceTickets.size()).toBe(0);
    await expect.poll(() => leftoverPids()).toBe("");
  });
});

describe("agent host voice hooks", () => {
  const bridge = () => {
    const ends: string[] = [];
    const sent: unknown[] = [];
    const b: VoiceBridge = {
      speak: async () => undefined,
      sendToClient: (p) => sent.push(p),
      sendBinaryToClient: () => undefined,
      disconnect: () => undefined,
      onEnd: (r) => ends.push(r),
    };
    return { b, ends, sent };
  };

  it("buffers forwarded messages until the agent acks its start", async () => {
    useFixture("slow-ack-echo");
    const ctx = ctxFor(root);
    const host = createAgentHost(ctx, createSecretsStore(root));
    const { b, sent } = bridge();
    let resolved = false;
    const p = host.start("voice", "pair-a", {}, b).then((r) => {
      resolved = true;
      return r;
    });
    await expect.poll(() => host.sessionId !== null).toBe(true);
    host.forward({
      type: "data_channel_message",
      sessionId: host.sessionId!,
      payload: JSON.stringify({ type: "chat", text: "q" }),
    });
    expect(resolved).toBe(false);
    await p;
    await expect
      .poll(() => sent)
      .toContainEqual({ type: "chat_reply", text: "late:q" });
    await host.stop("user_stop");
  });

  it("calls onEnd with the reason registered at stop, even when the child dies right after", async () => {
    useFixture("speak-voice");
    const host = createAgentHost(ctxFor(root), createSecretsStore(root));
    const { b, ends } = bridge();
    await host.start("voice", "pair-a", {}, b);
    // The reason is registered synchronously; the kill races session_end.
    const done = host.stop("replaced_by_voice");
    host.killNow();
    await done;
    expect(ends).toEqual(["replaced_by_voice"]);
  });

  it("calls onEnd with agent_crash when the child exits on its own", async () => {
    useFixture("speak-voice");
    const host = createAgentHost(ctxFor(root), createSecretsStore(root));
    const { b, ends } = bridge();
    await host.start("voice", "pair-a", {}, b);
    host.killNow();
    await expect.poll(() => ends).toEqual(["agent_crash"]);
  });
});

/**
 * Native: real nwr SignalingServer and SessionPod with mock providers (no models, no network).
 * Gated by AGENT_NATIVE_VOICE_TEST=1: it loads the native binding and needs the voice packages.
 * onPeerConnected needs a WebRTC connection (voice-agent-session-host maybeNotifyPeerLifecycle:
 * pc connected and control channel open), so this test stops at the signaling join.
 */
const native = process.env.AGENT_NATIVE_VOICE_TEST === "1";
describe.skipIf(!native)(
  "native voice stack (AGENT_NATIVE_VOICE_TEST=1)",
  () => {
    it("starts the pod, joins the room through the proxy, and stops cleanly", async () => {
      await loadVoiceStack(root);
      const h = await startHarness();
      try {
        useFixture("speak-voice", h.root);
        const { pairingId } = await h.pair();
        const ctx: McpContext = {
          root: h.root,
          workspace: createWorkspace(h.root),
          transport: "http",
          log: (m) => logs.push(m),
        };
        roots.push(h.root);
        const store = createSecretsStore(h.root);
        const voice = voiceHostFor(ctx, agentHostFor(ctx, store), store, {
          resolveOverride: MOCK_RESOLVE,
        });
        const s = await voice.start(
          { id: pairingId, transport: "http", pairingId },
          {},
        );
        const req = createRequire(
          require.resolve("@node-webrtc-rust/signaling"),
        );
        // `ws` comes with @node-webrtc-rust/signaling; only the calls used here are typed.
        type Ws = {
          on(e: "message", f: (d: unknown) => void): void;
          once(e: "open" | "close", f: () => void): void;
          once(e: "error", f: (err: unknown) => void): void;
          send(data: string): void;
        };
        const WebSocket = req("ws") as new (
          url: string,
          o: { origin: string },
        ) => Ws;
        const ws = new WebSocket(`${s.signalingUrl}?token=${s.joinToken}`, {
          origin: ORIGIN,
        });
        const joined = new Promise<string>((resolve) => {
          ws.on("message", (d) => {
            const m = JSON.parse(String(d)) as {
              type?: string;
              peerId?: string;
            };
            if (m.type === "peer-joined" && m.peerId) resolve(m.peerId);
          });
        });
        await new Promise<void>((resolve, reject) => {
          ws.once("open", () => resolve());
          ws.once("error", reject);
        });
        ws.send(
          JSON.stringify({
            type: "join",
            room: s.roomId,
            peerId: "client-native",
          }),
        );
        expect(await joined).toBeTruthy();
        // The internal signaling server has no TCP port: it listens on a socket path.
        expect(typeof voice.signalingAddress()).toBe("string");
        const closed = new Promise<void>((resolve) =>
          ws.once("close", () => resolve()),
        );
        await voice.stop(pairingId, s.sessionId, "user_stop");
        await closed;
        expect(voice.live).toBe(false);
        expect(liveAgentHostCount()).toBe(0);
        await expect.poll(() => leftoverPids()).toBe("");
      } finally {
        await closeAllVoiceHosts();
        await h.close();
      }
    });
  },
);
