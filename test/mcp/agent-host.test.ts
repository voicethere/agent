import { ChildProcess, execFileSync } from "node:child_process";
import {
  cpSync,
  utimesSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { McpContext } from "../../src/mcp/context.js";
import {
  TERM_AFTER_MS,
  liveAgentHostCount,
  stopAllAgentHosts,
} from "../../src/mcp/host/agent-host.js";
import {
  CHILD_HANDLERS,
  type HandlerMap,
} from "../../src/mcp/host/ipc-table.js";
import { createVoiceThereMcpServer } from "../../src/mcp/server.js";
import { createSecretsStore } from "../../src/mcp/settings/secrets-store.js";
import { createWorkspace } from "../../src/mcp/workspace.js";

const FIXTURES = join(__dirname, "fixtures");
const TEMPLATES = join(__dirname, "../../templates");
const SECRET_VALUE = "canary-value-123456";

let root: string;
let client: Client;
let logs: string[];
const roots: string[] = [];

async function connectClient(
  dir: string,
  extra: Partial<McpContext> = {},
): Promise<Client> {
  const workspace = createWorkspace(dir);
  const ctx: McpContext = {
    root: workspace.root,
    workspace,
    transport: "stdio",
    log: (m) => {
      logs.push(m);
    },
    ...extra,
  };
  const server = createVoiceThereMcpServer(ctx);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const c = new Client({ name: "test", version: "0.0.0" });
  await Promise.all([server.connect(a), c.connect(b)]);
  return c;
}

async function connect(
  dir: string,
  extra: Partial<McpContext> = {},
): Promise<void> {
  client = await connectClient(dir, extra);
}

async function call(
  name: string,
  args: Record<string, unknown> = {},
  who: Client = client,
): Promise<{ isError: boolean; out: any }> {
  const res = (await who.callTool({ name, arguments: args })) as {
    isError?: boolean;
    structuredContent?: unknown;
    content: Array<{ type: string; text: string }>;
  };
  const out = res.structuredContent ?? JSON.parse(res.content[0]!.text);
  return { isError: res.isError === true, out };
}

function linkAgentPackage(dir: string): void {
  mkdirSync(join(dir, "node_modules", "@voicethere"), { recursive: true });
  symlinkSync(
    join(__dirname, "../.."),
    join(dir, "node_modules", "@voicethere", "agent"),
  );
}

function useFixture(name: string): void {
  cpSync(join(FIXTURES, name), root, { recursive: true });
  linkAgentPackage(root);
}

/** Pids of agent children started from the temp roots of this suite. */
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

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vt-host-"));
  roots.push(root);
  logs = [];
});
afterEach(async () => {
  await stopAllAgentHosts();
  await client?.close();
  rmSync(root, { recursive: true, force: true });
});

describe("agent host chat", () => {
  it("answers a chat message from the echo agent", async () => {
    useFixture("echo-chat");
    await connect(root);
    const started = await call("chat_start");
    expect(started.isError).toBe(false);
    expect(started.out.ready).toBe(true);
    const sent = await call("chat_send", { text: "hi", waitMs: 20_000 });
    const reply = sent.out.events.find((e: any) => e.text === "echo:hi");
    expect(reply.type).toBe("client_message");
    const stopped = await call("chat_stop");
    expect(stopped.out.stopped).toBe(true);
    const events = await call("chat_events");
    expect(events.out.events.at(-1)).toMatchObject({
      type: "end",
      reason: "user_stop",
    });
    expect(events.out.live).toBe(false);
  });

  it("refuses a second start while a session is live", async () => {
    useFixture("echo-chat");
    await connect(root);
    await call("chat_start");
    const second = await call("chat_start");
    expect(second.isError).toBe(true);
    expect(second.out.code).toBe("SESSION_ACTIVE");
  });

  it("reports a build error with file and line", async () => {
    useFixture("echo-chat");
    writeFileSync(
      join(root, "agent.ts"),
      'import { defineAgent } from "@voicethere/agent";\ndefineAgent({ onSessionStart( });\n',
    );
    await connect(root);
    const r = await call("chat_start");
    expect(r.isError).toBe(true);
    expect(r.out.code).toBe("BUILD_FAILED");
    expect(r.out.issues[0]).toMatchObject({ line: 2 });
    expect(r.out.issues[0].file).toContain("agent.ts");
    expect(liveAgentHostCount()).toBe(0);
  });

  it("names the missing key when the flow agent has none, without a value", async () => {
    cpSync(join(TEMPLATES, "flow-agent"), root, { recursive: true });
    linkAgentPackage(root);
    await connect(root);
    await call("chat_start");
    await call("chat_send", { text: "hello", waitMs: 20_000 });
    const events = await call("chat_events");
    const failure = events.out.events.find(
      (e: any) => e.type === "agent_error",
    );
    expect(failure.text).toContain("AGENT_OPENROUTER_API_KEY");
  });

  it("a stopped agent exits by itself: no SIGTERM, and the stop reason stays", async () => {
    useFixture("echo-chat");
    await connect(root);
    await call("chat_start");
    const kill = vi.spyOn(ChildProcess.prototype, "kill");
    try {
      const stopped = await call("chat_stop");
      expect(stopped.out.stopped).toBe(true);
      expect(kill).not.toHaveBeenCalled();
    } finally {
      kill.mockRestore();
    }
    const events = await call("chat_events");
    expect(events.out.events.filter((e: any) => e.type === "end")).toEqual([
      expect.objectContaining({ type: "end", reason: "user_stop" }),
    ]);
  });

  it("a child that hangs in onSessionEnd gets SIGTERM after TERM_AFTER_MS", async () => {
    useFixture("hang-end");
    await connect(root);
    await call("chat_start");
    const kill = vi.spyOn(ChildProcess.prototype, "kill");
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const stopping = stopAllAgentHosts("user_stop");
      await vi.advanceTimersByTimeAsync(TERM_AFTER_MS - 1);
      expect(kill).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(kill).toHaveBeenCalledWith("SIGTERM");
      await stopping;
    } finally {
      vi.useRealTimers();
      kill.mockRestore();
    }
    const events = await call("chat_events");
    expect(events.out.events.at(-1)).toMatchObject({
      type: "end",
      reason: "user_stop",
    });
  });

  it("ends with agent_crash when the agent exits", async () => {
    useFixture("crash-chat");
    await connect(root);
    await call("chat_start");
    await call("chat_send", { text: "boom", waitMs: 20_000 });
    const events = await call("chat_events");
    expect(events.out.events.at(-1)).toMatchObject({
      type: "end",
      reason: "agent_crash",
    });
    expect(events.out.live).toBe(false);
    // The slot is free again.
    const again = await call("chat_start");
    expect(again.isError).toBe(false);
  });

  it("returns a stored secret value as [redacted:NAME] in a chat reply and a log line", async () => {
    useFixture("echo-chat");
    createSecretsStore(root).set("AGENT_X", SECRET_VALUE);
    await connect(root);
    await call("chat_start");
    const sent = await call("chat_send", {
      text: SECRET_VALUE,
      waitMs: 20_000,
    });
    const reply = sent.out.events.find(
      (e: any) => e.type === "client_message" && e.text !== undefined,
    );
    expect(reply.text).toBe("echo:[redacted:AGENT_X]");
    const events = await call("chat_events");
    expect(JSON.stringify(events.out)).not.toContain(SECRET_VALUE);
    expect(
      events.out.events.some((e: any) =>
        String(e.text).includes("AGENT_X is [redacted:AGENT_X]"),
      ),
    ).toBe(true);
  });

  it("kills the child when the MCP session closes", async () => {
    useFixture("echo-chat");
    await connect(root);
    await call("chat_start");
    expect(liveAgentHostCount()).toBe(1);
    await client.close();
    for (let i = 0; i < 200 && liveAgentHostCount() > 0; i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(liveAgentHostCount()).toBe(0);
  });

  it("has a function for every child message type", () => {
    const keys = Object.keys(CHILD_HANDLERS);
    expect(keys.length).toBeGreaterThanOrEqual(31);
    for (const k of keys) {
      expect(typeof (CHILD_HANDLERS as Record<string, unknown>)[k]).toBe(
        "function",
      );
    }
  });

  it("leaves no agent process behind", async () => {
    await stopAllAgentHosts();
    expect(leftoverPids()).toBe("");
  });
});

describe("agent host hardening", () => {
  it("records a chat reply once and does not speak it again", async () => {
    useFixture("record-chat");
    await connect(root);
    await call("chat_start");
    const sent = await call("chat_send", { text: "hi", waitMs: 20_000 });
    const replies = sent.out.events.filter((e: any) => e.text === "r:hi");
    expect(replies).toHaveLength(1);
    expect(replies[0].payload.recorded).toBe(true);
    expect(sent.out.events.some((e: any) => e.type === "agent_text")).toBe(
      false,
    );
  });

  it("rebuilds when an imported file outside the revision changes", async () => {
    mkdirSync(join(root, "node_modules", "local-dep"), { recursive: true });
    writeFileSync(
      join(root, "node_modules", "local-dep", "package.json"),
      '{"name":"local-dep","main":"index.js"}',
    );
    const dep = join(root, "node_modules", "local-dep", "index.js");
    writeFileSync(dep, 'module.exports = "a";\n');
    writeFileSync(
      join(root, "agent.ts"),
      `import dep from "local-dep";
import { defineAgent, parseChatText, sendToClient } from "@voicethere/agent";
defineAgent({
  onDataChannelMessage(ctx) {
    const t = parseChatText(ctx.message);
    if (t) sendToClient(ctx.sessionId, { type: "chat_reply", text: dep + ":" + t });
  },
});
`,
    );
    linkAgentPackage(root);
    // Age every input so the first build is cacheable.
    const old = new Date(Date.now() - 60_000);
    for (const f of [dep, join(root, "agent.ts")]) utimesSync(f, old, old);
    await connect(root);
    await call("chat_start");
    const first = await call("chat_send", { text: "x", waitMs: 20_000 });
    expect(first.out.events.map((e: any) => e.text)).toContain("a:x");
    await call("chat_stop");
    writeFileSync(dep, 'module.exports = "b";\n');
    const later = new Date(old.getTime() + 2000);
    utimesSync(dep, later, later);
    await call("chat_start");
    const second = await call("chat_send", { text: "x", waitMs: 20_000 });
    expect(second.out.events.map((e: any) => e.text)).toContain("b:x");
  });

  it("caps event text at 4 KiB and drops a client message over 64 KiB", async () => {
    useFixture("echo-chat");
    await connect(root);
    await call("chat_start");
    const big = await call("chat_send", { text: "big", waitMs: 20_000 });
    const bigEvent = big.out.events.find(
      (e: any) => e.type === "client_message",
    );
    expect(bigEvent.text.length).toBe(4096);
    const huge = await call("chat_send", { text: "huge", waitMs: 20_000 });
    const texts = huge.out.events.map((e: any) => e.text ?? "");
    expect(texts).toContain("after-huge");
    expect(texts.some((t: string) => t.startsWith("yyyy"))).toBe(false);
    expect(texts.some((t: string) => t.includes("dropped"))).toBe(true);
  });

  it("answers a play request with play_ack unsupported", () => {
    const sent: unknown[] = [];
    (CHILD_HANDLERS.play as any)(
      { type: "play", requestId: "r1", url: "u" },
      { reply: (m: unknown) => sent.push(m) },
    );
    expect(sent).toEqual([
      { type: "play_ack", requestId: "r1", ok: false, reason: "unsupported" },
    ]);
  });

  it("returns START_TIMEOUT and registers start_timeout when the ack never comes", async () => {
    // The runtime acks only after onSessionStart resolves; this one never does.
    useFixture("hold-ack");
    await connect(root, { startAckTimeoutMs: 200 });
    const r = await call("chat_start");
    expect(r.isError).toBe(true);
    expect(r.out.code).toBe("START_TIMEOUT");
    const events = await call("chat_events");
    expect(events.out.events.at(-1)).toMatchObject({
      type: "end",
      reason: "start_timeout",
    });
    expect(events.out.live).toBe(false);
  });

  it("returns BUILD_TIMEOUT when the build is too slow", async () => {
    // Cannot race: esbuild answers over a child pipe, in a later poll phase than a 1 ms timer.
    useFixture("echo-chat");
    await connect(root, { buildTimeoutMs: 1 });
    const r = await call("chat_start");
    expect(r.isError).toBe(true);
    expect(r.out.code).toBe("BUILD_TIMEOUT");
    expect(liveAgentHostCount()).toBe(0);
  });

  it("does not let another session read, send to or stop the chat", async () => {
    useFixture("echo-chat");
    await connect(root, { pairingId: "pair-a" });
    const other = await connectClient(root, { pairingId: "pair-b" });
    await call("chat_start");
    for (const [name, args] of [
      ["chat_events", {}],
      ["chat_send", { text: "hi" }],
      ["chat_stop", {}],
    ] as const) {
      const r = await call(name, { ...args }, other);
      expect(r.isError).toBe(true);
      expect(r.out.code).toBe("SESSION_NOT_OWNED");
    }
    expect(liveAgentHostCount()).toBe(1);
    const sent = await call("chat_send", { text: "hi", waitMs: 20_000 });
    expect(sent.out.events.map((e: any) => e.text)).toContain("echo:hi");
    await other.close();
  });

  it("a new owner does not see the previous chat's events", async () => {
    useFixture("echo-chat");
    await connect(root, { pairingId: "pair-a" });
    await call("chat_start");
    await call("chat_send", { text: "hi", waitMs: 20_000 });
    await call("chat_stop");
    const lastA = (await call("chat_events")).out.lastSeq;
    const b = await connectClient(root, { pairingId: "pair-b" });
    await call("chat_start", {}, b);
    const seen = await call("chat_events", {}, b);
    expect(seen.isError).toBe(false);
    expect(seen.out.events.some((e: any) => e.text === "echo:hi")).toBe(false);
    for (const e of seen.out.events) expect(e.seq).toBeGreaterThan(lastA);
    await b.close();
  });

  it("stops an idle chat with reason idle", async () => {
    useFixture("echo-chat");
    await connect(root, { chatIdleTimeoutMs: 300 });
    await call("chat_start");
    // Counted loop, no clock reads: the idle timer fires inside it.
    for (let i = 0; i < 400 && liveAgentHostCount() > 0; i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(liveAgentHostCount()).toBe(0);
    const events = await call("chat_events");
    expect(events.out.events.at(-1)).toMatchObject({
      type: "end",
      reason: "idle",
    });
    expect(events.out.live).toBe(false);
  });

  it("waits for a reply that comes after the quiet window", async () => {
    useFixture("echo-chat");
    await connect(root);
    await call("chat_start");
    const sent = await call("chat_send", { text: "slow", waitMs: 20_000 });
    expect(sent.out.events.map((e: any) => e.text)).toContain("late");
  });
});

// Typecheck only: a table missing handler keys does not satisfy HandlerMap.
// @ts-expect-error missing handler keys
export const incomplete: HandlerMap = { log: () => {} };
