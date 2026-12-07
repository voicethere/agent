import type { Server } from "node:http";
import type { AgentHost } from "../../../src/mcp/host/agent-host.js";
import type { VoiceBridge } from "../../../src/mcp/host/ipc-table.js";
import type { VoiceStack } from "../../../src/mcp/voice/load-nwr.js";

export interface FakePod {
  options: Record<string, unknown> & {
    signalingUrl: string;
    voiceHandler: Record<string, (...a: unknown[]) => unknown>;
  };
  sessions: string[];
  closed: boolean;
}

/**
 * A stand-in for the nwr stack: records what the voice host builds. The fake
 * SignalingServer answers upgrades on the attached server with 101 and echoes bytes.
 */
export function fakeStack(o: { podClose?: () => Promise<void> } = {}): {
  stack: VoiceStack;
  pods: FakePod[];
  signaling: {
    listened: number;
    closed: number;
    options: Array<{ server?: Server; path?: string }>;
    delivered: string[];
  };
} {
  const pods: FakePod[] = [];
  const signaling = {
    listened: 0,
    closed: 0,
    options: [] as Array<{ server?: Server; path?: string }>,
    delivered: [] as string[],
  };
  class SignalingServer {
    constructor(readonly options: { server?: Server; path?: string } = {}) {
      signaling.options.push(options);
      options.server?.on("upgrade", (req, socket, head: Buffer) => {
        signaling.delivered.push(String(req.url));
        socket.write(
          "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
        );
        if (head.length) socket.write(head);
        socket.pipe(socket);
      });
    }
    get port(): number {
      return 0;
    }
    async listen(): Promise<void> {
      signaling.listened++;
    }
    async close(): Promise<void> {
      signaling.closed++;
    }
  }
  class SessionPod implements FakePod {
    sessions: string[] = [];
    closed = false;
    constructor(
      _sig: unknown,
      readonly options: FakePod["options"],
    ) {
      pods.push(this);
    }
    async ensureSession(id: string): Promise<void> {
      this.sessions.push(id);
    }
    async disconnectPeer(): Promise<void> {}
    async close() {
      if (o.podClose) await o.podClose();
      this.closed = true;
      return { recycleRequired: false, quarantined: 0, failures: [] };
    }
  }
  const stack = {
    helpers: { SessionPod },
    signaling: { SignalingServer },
    catalog: { validateVoiceCatalogChoice: () => null },
    sdkVersion: "0.23.5",
  } as unknown as VoiceStack;
  return { stack, pods, signaling };
}

export const MOCK_RESOLVE = () => ({
  config: {
    stt: { provider: "mock" as const },
    tts: { provider: "mock" as const },
  },
  missing: { models: [], secrets: [] },
});

/** An agent host that spawns nothing; `stop` ends the session like a child exit would. */
export function fakeAgentHost(
  opts: { liveChat?: boolean; parkStop?: Promise<void> } = {},
): AgentHost & {
  stops: string[];
  starts: string[];
  forwarded: unknown[];
  bridge(): VoiceBridge | undefined;
} {
  let live = opts.liveChat ?? false;
  let kind: "chat" | "voice" = "chat";
  let bridge: VoiceBridge | undefined;
  let n = 0;
  let sid: string | null = live ? "chat-1" : null;
  const stops: string[] = [];
  const starts: string[] = [];
  const forwarded: unknown[] = [];
  return {
    stops,
    starts,
    forwarded,
    bridge: () => bridge,
    get live() {
      return live;
    },
    get sessionId() {
      return live ? sid : null;
    },
    get kind() {
      return kind;
    },
    async start(k, _who, _owner, b) {
      if (live) throw new Error("SESSION_ACTIVE");
      live = true;
      kind = k;
      bridge = b;
      sid = `local-fake-${++n}`;
      starts.push(k);
      return { sessionId: sid, ready: true, entryPath: "agent.ts" };
    },
    sendChat: () => 0,
    forward: (m) => {
      forwarded.push(m);
    },
    events: () => [],
    lastSeq: () => 0,
    waitForEvents: async () => ({ events: [], waitedMs: 0 }),
    async stop(reason) {
      if (!live) return;
      if (opts.parkStop && kind === "chat") await opts.parkStop;
      stops.push(reason);
      live = false;
      const b = bridge;
      bridge = undefined;
      b?.onEnd(reason);
    },
    assertOwner: () => undefined,
    stopIfOwner: async () => undefined,
    killNow: () => undefined,
  };
}
