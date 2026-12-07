import {
  cpSync,
  existsSync,
  mkdirSync,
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
import { redactDeep, redactSecrets } from "../../src/mcp/settings/redact.js";
import { createSecretsStore } from "../../src/mcp/settings/secrets-store.js";
import { createWorkspace } from "../../src/mcp/workspace.js";

const CANARY = "canary-value-123456";
const TEMPLATE = join(__dirname, "../../templates/flow-agent");

let root: string;
let client: Client;
const seen: string[] = [];

async function connect(
  beforeConnect?: (
    server: ReturnType<typeof createVoiceThereMcpServer>,
  ) => void,
): Promise<void> {
  const workspace = createWorkspace(root);
  const ctx: McpContext = {
    root: workspace.root,
    workspace,
    transport: "stdio",
    log: (l) => seen.push(l),
  };
  const server = createVoiceThereMcpServer(ctx);
  beforeConnect?.(server);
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

  it("lists flow secrets (declared, model key, MCP auth) as required", async () => {
    await client.close();
    cpSync(TEMPLATE, root, { recursive: true });
    const flowPath = join(root, "voicethere.flow.json");
    const flow = JSON.parse(readFileSync(flowPath, "utf8")) as Record<
      string,
      unknown
    >;
    flow.secrets = ["AGENT_FLOW_KEY"];
    flow.tools = {
      toolSources: [
        {
          kind: "mcp",
          name: "docs",
          url: "https://example.com/mcp",
          auth: { type: "bearer", secret: "AGENT_MCP_TOKEN" },
        },
      ],
    };
    writeFileSync(flowPath, JSON.stringify(flow));
    await connect();
    type L = {
      secrets: Array<{ name: string; set: boolean }>;
      required: string[];
    };
    const before = (await call("secrets_list", {})).structuredContent as L;
    // The template's model also names AGENT_OPENROUTER_API_KEY.
    expect(before.required).toEqual([
      "AGENT_FLOW_KEY",
      "AGENT_MCP_TOKEN",
      "AGENT_OPENROUTER_API_KEY",
    ]);
    expect(before.secrets).toContainEqual({
      name: "AGENT_FLOW_KEY",
      set: false,
    });
    await call("secrets_set", { name: "AGENT_FLOW_KEY", value: CANARY });
    const after = (await call("secrets_list", {})).structuredContent as L;
    expect(after.secrets).toContainEqual({ name: "AGENT_FLOW_KEY", set: true });
    expect(seen.join("\n")).not.toContain(CANARY);
  });

  it("redacts a value with a quote, backslash or tab", async () => {
    const value = 'pa"ss\\wo\trd1';
    await call("secrets_set", { name: "SOME_KEY", value });
    const rev = (
      (await call("settings_get", {})).structuredContent as { revision: number }
    ).revision;
    await call("settings_update", {
      expectedRevision: rev,
      settings: { version: 1, env: { AGENT_NOTE: value } },
    });
    const got = await call("settings_get", {});
    const text = JSON.stringify(got);
    expect(text).not.toContain(value);
    expect(text).not.toContain(JSON.stringify(value).slice(1, -1));
    expect(text).toContain("[redacted:SOME_KEY]");
    expect(JSON.stringify(got.structuredContent)).toContain(
      "[redacted:SOME_KEY]",
    );
  });

  it("server-level redaction covers flow and project tools", async () => {
    await client.close();
    cpSync(TEMPLATE, root, { recursive: true });
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(
      join(root, "src", "leak.ts"),
      `export const k = "${CANARY}";\n`,
    );
    writeFileSync(
      join(root, "voicethere.flow.mocks.json"),
      JSON.stringify({ note: CANARY }),
    );
    await connect();
    await call("secrets_set", { name: "AGENT_X", value: CANARY });
    const load = await call("flow_load", {});
    const read = await call("project_read_file", { path: "src/leak.ts" });
    await call("flow_validate", {});
    await call("project_info", {});
    await call("project_list_files", {});
    expect(JSON.stringify(load)).toContain("[redacted:AGENT_X]");
    expect(JSON.stringify(read)).toContain("[redacted:AGENT_X]");
    expect(seen.join("\n")).not.toContain(CANARY);
  });

  it("redacts a tool that throws, registered after server creation", async () => {
    await client.close();
    await connect((server) => {
      server.registerTool(
        "late_throw",
        { description: "x", inputSchema: {} },
        async () => {
          throw new Error("boom " + CANARY);
        },
      );
    });
    await call("secrets_set", { name: "AGENT_X", value: CANARY });
    const res = await call("late_throw", {});
    expect(res.isError).toBe(true);
    expect((res.content as Array<{ text: string }>)[0]!.text).toBe(
      "boom [redacted:AGENT_X]",
    );
    expect(seen.join("\n")).not.toContain(CANARY);
  });

  it("refuses to write back a redacted placeholder", async () => {
    await call("secrets_set", { name: "AGENT_X", value: CANARY });
    const rev = (
      (await call("project_info", {})).structuredContent as { revision: number }
    ).revision;
    const res = await call("project_write_file", {
      path: "notes.txt",
      content: "key=[redacted:AGENT_X]",
      expectedRevision: rev,
    });
    expect(res.isError).toBe(true);
    expect(
      JSON.parse((res.content as Array<{ text: string }>)[0]!.text).code,
    ).toBe("INVALID");
    expect(existsSync(join(root, "notes.txt"))).toBe(false);
    // An unknown name is plain text and is allowed.
    const fine = await call("project_write_file", {
      path: "notes.txt",
      content: "[redacted:OTHER_NAME]",
      expectedRevision: rev,
    });
    expect(fine.isError).toBeFalsy();
  });
});

describe("redactSecrets", () => {
  it("redacts the JSON-escaped form", () => {
    const V = 'pa"ss\\wo\trd1';
    expect(redactSecrets(JSON.stringify({ m: V }), new Map([["K", V]]))).toBe(
      '{"m":"[redacted:K]"}',
    );
  });
  it("replaces a value of length >= 6 with its name", () => {
    expect(
      redactSecrets("x canary-value-123456 y", new Map([["K", CANARY]])),
    ).toBe("x [redacted:K] y");
  });
  it("leaves short values alone", () => {
    expect(redactSecrets("abc", new Map([["K", "abc"]]))).toBe("abc");
  });
});

describe("redactDeep", () => {
  it("leaves numbers alone", () => {
    expect(
      redactDeep(
        { revision: 1234567, s: "x123456" },
        new Map([["K", "123456"]]),
      ),
    ).toEqual({ revision: 1234567, s: "x[redacted:K]" });
  });
});
