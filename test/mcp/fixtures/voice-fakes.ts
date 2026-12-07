import type { AgentHost } from "../../../src/mcp/host/agent-host.js";
import type { VoiceBridge } from "../../../src/mcp/host/ipc-table.js";
import type { VoiceStack } from "../../../src/mcp/voice/load-nwr.js";

export const FAKE_SIGNAL_PORT = 45_678;

export interface FakePod {
  options: Record<string, unknown> & {
    voiceHandler: Record<string, (...a: unknown[]) => unknown>;
  };
  sessions: string[];
  closed: boolean;
}

/** A stand-in for the nwr stack: records what the voice host builds, opens no socket. */
export function fakeStack(port = FAKE_SIGNAL_PORT): {
  stack: VoiceStack;
  pods: FakePod[];
  signaling: { listened: number; closed: number };
} {
  const pods: FakePod[] = [];
  const signaling = { listened: 0, closed: 0 };
  class SignalingServer {
    port = 0;
    async listen(): Promise<void> {
      signaling.listened++;
      this.port = port;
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
export function fakeAgentHost(opts: { liveChat?: boolean } = {}): AgentHost & {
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
