import { execFileSync } from "node:child_process";
import {
  cpSync,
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
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { McpContext } from "../../src/mcp/context.js";
import {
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

async function connect(dir: string): Promise<void> {
  const workspace = createWorkspace(dir);
  const ctx: McpContext = {
    root: workspace.root,
    workspace,
    transport: "stdio",
    log: (m) => {
      logs.push(m);
    },
  };
  const server = createVoiceThereMcpServer(ctx);
  const [a, b] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "test", version: "0.0.0" });
  await Promise.all([server.connect(a), client.connect(b)]);
}

async function call(
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ isError: boolean; out: any }> {
  const res = (await client.callTool({ name, arguments: args })) as {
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
        return execFileSync("pgrep", ["-f", `${r}/.voicethere/build/agent.js`])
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

// Typecheck only: a table missing handler keys does not satisfy HandlerMap.
// @ts-expect-error missing handler keys
export const incomplete: HandlerMap = { log: () => {} };
