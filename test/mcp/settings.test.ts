import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { McpContext } from "../../src/mcp/context.js";
import { createVoiceThereMcpServer } from "../../src/mcp/server.js";
import { createWorkspace } from "../../src/mcp/workspace.js";

let root: string;
let client: Client;

async function connect(): Promise<void> {
  const workspace = createWorkspace(root);
  const ctx: McpContext = {
    root: workspace.root,
    workspace,
    transport: "stdio",
    log: () => {},
  };
  const server = createVoiceThereMcpServer(ctx);
  const [a, b] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "test", version: "0.0.0" });
  await Promise.all([server.connect(a), client.connect(b)]);
}

async function call(name: string, args: Record<string, unknown>) {
  return client.callTool({ name, arguments: args });
}

function code(res: Awaited<ReturnType<typeof call>>): string {
  return JSON.parse((res.content as Array<{ text: string }>)[0]!.text).code;
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "vt-settings-"));
  await connect();
});
afterEach(async () => {
  await client.close();
  rmSync(root, { recursive: true, force: true });
});

const GOOD = {
  version: 1,
  voice: {
    stt: { provider: "local-sherpa", modelId: "en" },
    tts: { provider: "local-sherpa", modelId: "en" },
    languageId: { enabled: true, modelId: "lid", allowlist: ["en", "de"] },
  },
  env: { AGENT_GREETING: "hi" },
};

describe("settings tools", () => {
  it("round trips settings through settings_update and settings_get", async () => {
    const first = await call("settings_get", {});
    const rev = (first.structuredContent as { revision: number }).revision;
    const up = await call("settings_update", {
      expectedRevision: rev,
      settings: GOOD,
    });
    expect(up.isError).toBeFalsy();
    const got = await call("settings_get", {});
    const out = got.structuredContent as {
      settings: unknown;
      issues: unknown[];
    };
    expect(out.settings).toEqual(GOOD);
    expect(out.issues).toEqual([]);
  });

  it("rejects voice.stt.provider: 3 as INVALID and leaves the file unchanged", async () => {
    const file = join(root, "voicethere.project.json");
    writeFileSync(file, '{"version":1}\n');
    const rev = (
      (await call("settings_get", {})).structuredContent as { revision: number }
    ).revision;
    const res = await call("settings_update", {
      expectedRevision: rev,
      settings: {
        version: 1,
        voice: { stt: { provider: 3 }, tts: GOOD.voice.tts },
      },
    });
    expect(res.isError).toBe(true);
    expect(code(res)).toBe("INVALID");
    expect(readFileSync(file, "utf8")).toBe('{"version":1}\n');
  });

  it("rejects an apiKeySecret without the provider prefix", async () => {
    const rev = (
      (await call("settings_get", {})).structuredContent as { revision: number }
    ).revision;
    const res = await call("settings_update", {
      expectedRevision: rev,
      settings: {
        version: 1,
        voice: {
          stt: { provider: "deepgram", apiKeySecret: "ANTHROPIC_API_KEY" },
          tts: GOOD.voice.tts,
        },
      },
    });
    expect(res.isError).toBe(true);
    expect(code(res)).toBe("INVALID");
  });

  it("accepts an apiKeySecret with the provider prefix and lists it as required", async () => {
    const rev = (
      (await call("settings_get", {})).structuredContent as { revision: number }
    ).revision;
    const up = await call("settings_update", {
      expectedRevision: rev,
      settings: {
        version: 1,
        voice: {
          stt: { provider: "deepgram", apiKeySecret: "DEEPGRAM_API_KEY" },
          tts: GOOD.voice.tts,
        },
      },
    });
    expect(up.isError).toBeFalsy();
    const list = (await call("secrets_list", {})).structuredContent as {
      secrets: Array<{ name: string; set: boolean }>;
      required: string[];
    };
    expect(list.required).toEqual(["DEEPGRAM_API_KEY"]);
    expect(list.secrets).toEqual([{ name: "DEEPGRAM_API_KEY", set: false }]);
  });

  it("rejects a stale revision with CONFLICT", async () => {
    const res = await call("settings_update", {
      expectedRevision: 999999,
      settings: GOOD,
    });
    expect(res.isError).toBe(true);
    expect(code(res)).toBe("CONFLICT");
  });

  it("rejects an env key outside AGENT_ and a non-ISO language code", async () => {
    const rev = (
      (await call("settings_get", {})).structuredContent as { revision: number }
    ).revision;
    const a = await call("settings_update", {
      expectedRevision: rev,
      settings: { version: 1, env: { PATH: "x" } },
    });
    expect(code(a)).toBe("INVALID");
    const b = await call("settings_update", {
      expectedRevision: rev,
      settings: {
        ...GOOD,
        voice: {
          ...GOOD.voice,
          languageId: { enabled: true, modelId: "m", allowlist: ["eng"] },
        },
      },
    });
    expect(code(b)).toBe("INVALID");
  });

  it("rejects a reserved env key and an empty value, leaving the file unchanged", async () => {
    const file = join(root, "voicethere.project.json");
    writeFileSync(file, '{"version":1}\n');
    const rev = (
      (await call("settings_get", {})).structuredContent as { revision: number }
    ).revision;
    for (const env of [{ AGENT_BUNDLE_PATH: "x" }, { AGENT_X: "" }]) {
      const res = await call("settings_update", {
        expectedRevision: rev,
        settings: { version: 1, env },
      });
      expect(code(res)).toBe("INVALID");
    }
    expect(readFileSync(file, "utf8")).toBe('{"version":1}\n');
  });
});
