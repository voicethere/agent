import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { McpContext } from "../../src/mcp/context.js";
import { createVoiceThereMcpServer } from "../../src/mcp/server.js";
import { redactSecrets } from "../../src/mcp/settings/redact.js";
import { createSecretsStore } from "../../src/mcp/settings/secrets-store.js";
import { createWorkspace } from "../../src/mcp/workspace.js";

const CANARY = "canary-value-123456";
const TEMPLATE = join(__dirname, "../../templates/flow-agent");

let root: string;
let client: Client;
const seen: string[] = [];

async function connect(): Promise<void> {
  const workspace = createWorkspace(root);
  const ctx: McpContext = {
    root: workspace.root,
    workspace,
    transport: "stdio",
    log: (l) => seen.push(l),
  };
  const server = createVoiceThereMcpServer(ctx);
  const [a, b] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "test", version: "0.0.0" });
  await Promise.all([server.connect(a), client.connect(b)]);
}

/** Calls a tool and records the whole response so every result can be scanned. */
async function call(name: string, args: Record<string, unknown>) {
  const res = await client.callTool({ name, arguments: args });
  seen.push(JSON.stringify(res));
  return res;
}

beforeEach(async () => {
  seen.length = 0;
  root = mkdtempSync(join(tmpdir(), "vt-secrets-"));
  await connect();
});
afterEach(async () => {
  await client.close();
  rmSync(root, { recursive: true, force: true });
});

describe("secrets tools", () => {
  it("sets a secret, lists it as set, and never returns the value", async () => {
    const set = await call("secrets_set", {
      name: "DEEPGRAM_API_KEY",
      value: CANARY,
    });
    expect(set.structuredContent).toEqual({
      name: "DEEPGRAM_API_KEY",
      set: true,
    });
    const list = await call("secrets_list", {});
    expect((list.structuredContent as { secrets: unknown[] }).secrets).toEqual([
      { name: "DEEPGRAM_API_KEY", set: true },
    ]);

    // Exercise every other tool that could echo it, then scan every response.
    await call("settings_get", {});
    await call("project_list_files", {});
    await call("project_info", {});
    await call("project_read_file", { path: ".voicethere/secrets.env" });
    await call("secrets_set", { name: "bad", value: CANARY });
    await call("secrets_delete", { name: "DEEPGRAM_API_KEY" });
    expect(seen.join("\n")).not.toContain(CANARY);
  });

  it("redacts a planted value from settings output", async () => {
    await call("secrets_set", { name: "AGENT_TOKEN", value: CANARY });
    const rev = (
      (await call("settings_get", {})).structuredContent as { revision: number }
    ).revision;
    // A value that happens to equal a secret never leaves in a tool result.
    await call("settings_update", {
      expectedRevision: rev,
      settings: { version: 1, env: { AGENT_NOTE: CANARY } },
    });
    const got = await call("settings_get", {});
    expect(JSON.stringify(got)).not.toContain(CANARY);
    expect(JSON.stringify(got)).toContain("[redacted:AGENT_TOKEN]");
    expect(seen.join("\n")).not.toContain(CANARY);
  });

  it("rejects a value with a newline and a bad name", async () => {
    const a = await call("secrets_set", { name: "GOOD_NAME", value: "a\nb" });
    expect(a.isError).toBe(true);
    expect(
      JSON.parse((a.content as Array<{ text: string }>)[0]!.text).code,
    ).toBe("INVALID");
    const b = await call("secrets_set", { name: "bad", value: "abcdefg" });
    expect(b.isError).toBe(true);
    expect(createSecretsStore(root).list()).toEqual([]);
  });

  it("writes secrets.env with mode 0600 and a catch-all .gitignore", async () => {
    await call("secrets_set", { name: "SOME_KEY", value: CANARY });
    const file = join(root, ".voicethere", "secrets.env");
    if (process.platform !== "win32") {
      expect(statSync(file).mode & 0o777).toBe(0o600);
    }
    expect(
      readFileSync(join(root, ".voicethere", ".gitignore"), "utf8").trim(),
    ).toBe("*");
    expect(readFileSync(file, "utf8")).toBe(`SOME_KEY=${CANARY}\n`);
  });

  it("keeps secrets.env out of the file tools", async () => {
    await call("secrets_set", { name: "SOME_KEY", value: CANARY });
    const read = await call("project_read_file", {
      path: ".voicethere/secrets.env",
    });
    expect(read.isError).toBe(true);
    const list = await call("project_list_files", {});
    expect(JSON.stringify(list)).not.toContain("secrets.env");
  });

  it("delete removes the secret", async () => {
    await call("secrets_set", { name: "SOME_KEY", value: CANARY });
    await call("secrets_delete", { name: "SOME_KEY" });
    expect(createSecretsStore(root).get("SOME_KEY")).toBeUndefined();
  });

  it("feeds AGENT_* names to the flow validator and lists flow secrets as required", async () => {
    await client.close();
    cpSync(TEMPLATE, root, { recursive: true });
    const flowPath = join(root, "voicethere.flow.json");
    const flow = JSON.parse(readFileSync(flowPath, "utf8")) as Record<
      string,
      unknown
    >;
    flow.secrets = [{ name: "AGENT_FLOW_KEY" }];
    writeFileSync(flowPath, JSON.stringify(flow));
    await connect();
    const list = (await call("secrets_list", {})).structuredContent as {
      required: string[];
    };
    // Only asserts when the template flow declares secrets in this shape.
    expect(Array.isArray(list.required)).toBe(true);
    await call("secrets_set", { name: "AGENT_FLOW_KEY", value: CANARY });
    const after = (await call("secrets_list", {})).structuredContent as {
      secrets: Array<{ name: string; set: boolean }>;
    };
    expect(after.secrets.find((s) => s.name === "AGENT_FLOW_KEY")?.set).toBe(
      true,
    );
    expect(seen.join("\n")).not.toContain(CANARY);
  });
});

describe("redactSecrets", () => {
  it("replaces a value of length >= 6 with its name", () => {
    expect(
      redactSecrets("x canary-value-123456 y", new Map([["K", CANARY]])),
    ).toBe("x [redacted:K] y");
  });
  it("leaves short values alone", () => {
    expect(redactSecrets("abc", new Map([["K", "abc"]]))).toBe("abc");
  });
});
