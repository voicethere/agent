import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { McpContext } from "../../src/mcp/context.js";
import { createVoiceThereMcpServer } from "../../src/mcp/server.js";
import { createWorkspace } from "../../src/mcp/workspace.js";

const TEMPLATE = join(__dirname, "../../templates/flow-agent");

let root: string;
let client: Client;
let wsRef: ReturnType<typeof createWorkspace>;

async function connect(dir: string): Promise<void> {
  const workspace = createWorkspace(dir);
  wsRef = workspace;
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

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vt-proj-"));
});
afterEach(async () => {
  await client?.close();
  rmSync(root, { recursive: true, force: true });
});

describe("project tools", () => {
  it("lists exactly the seven project_ tools", async () => {
    await connect(root);
    const { tools } = await client.listTools();
    expect(
      tools
        .map((t) => t.name)
        .filter((n) => n.startsWith("project_"))
        .sort(),
    ).toEqual(
      [
        "project_apply_workspace",
        "project_delete_file",
        "project_export_workspace",
        "project_info",
        "project_list_files",
        "project_read_file",
        "project_write_file",
      ].sort(),
    );
  });

  it("detects a flow project from the flow-agent template", async () => {
    cpSync(TEMPLATE, root, { recursive: true });
    await connect(root);
    const res = await client.callTool({ name: "project_info", arguments: {} });
    expect(res.isError).toBeFalsy();
    const info = res.structuredContent as {
      kind: string;
      entryPath: string;
      unsupported: string[];
      link: unknown;
    };
    expect(info.kind).toBe("flow");
    expect(info.entryPath).toBe("agent.ts");
    expect(info.unsupported).toEqual([]);
    expect(info.link).toBeNull();
  });

  it("flags game-sync projects as unsupported", async () => {
    writeFileSync(
      join(root, "agent.ts"),
      'import "@voicethere/agent/templates/game-sync/sim";\n',
    );
    await connect(root);
    const res = await client.callTool({ name: "project_info", arguments: {} });
    expect(
      (res.structuredContent as { unsupported: string[] }).unsupported,
    ).toEqual(["GAME_SYNC"]);
  });

  it("answers PATH_DENIED as a tool error for .env", async () => {
    writeFileSync(join(root, ".env"), "SECRET=canary-value");
    await connect(root);
    const res = await client.callTool({
      name: "project_read_file",
      arguments: { path: ".env" },
    });
    expect(res.isError).toBe(true);
    const text = (res.content as Array<{ text: string }>)[0]!.text;
    expect(JSON.parse(text).code).toBe("PATH_DENIED");
    expect(text).not.toContain("canary-value");
  });

  it("denies a differently cased .VOICETHERE/secrets.env as a tool error", async () => {
    mkdirSync(join(root, ".voicethere"));
    writeFileSync(join(root, ".voicethere", "secrets.env"), "K=canary-xyz");
    await connect(root);
    const res = await client.callTool({
      name: "project_read_file",
      arguments: { path: ".VOICETHERE/secrets.env" },
    });
    expect(res.isError).toBe(true);
    const text = (res.content as Array<{ text: string }>)[0]!.text;
    expect(JSON.parse(text).code).toBe("PATH_DENIED");
    expect(text).not.toContain("canary-xyz");
  });

  it("computes the revision once for project_info on 300 files", async () => {
    for (let i = 0; i < 300; i += 1) {
      writeFileSync(join(root, `f${i}.txt`), "x");
    }
    writeFileSync(join(root, "agent.ts"), "defineAgent(x)");
    await connect(root);
    const before = wsRef.stats.revisionComputations;
    await client.callTool({ name: "project_info", arguments: {} });
    expect(wsRef.stats.revisionComputations - before).toBe(1);
  });

  it("writes, reads, conflicts and deletes through the tools", async () => {
    await connect(root);
    const list0 = await client.callTool({
      name: "project_list_files",
      arguments: {},
    });
    const rev0 = (list0.structuredContent as { revision: number }).revision;
    const w = await client.callTool({
      name: "project_write_file",
      arguments: { path: "a.txt", content: "hi", expectedRevision: rev0 },
    });
    const rev1 = (w.structuredContent as { revision: number }).revision;
    expect(rev1).toBe(rev0 + 1);
    const stale = await client.callTool({
      name: "project_write_file",
      arguments: { path: "a.txt", content: "x", expectedRevision: rev0 },
    });
    expect(stale.isError).toBe(true);
    expect(
      JSON.parse((stale.content as Array<{ text: string }>)[0]!.text).code,
    ).toBe("CONFLICT");
    const exp = await client.callTool({
      name: "project_export_workspace",
      arguments: {},
    });
    expect(exp.structuredContent).toMatchObject({
      revision: rev1,
      files: [{ path: "a.txt", content: "hi" }],
    });
    const del = await client.callTool({
      name: "project_delete_file",
      arguments: { path: "a.txt", expectedRevision: rev1 },
    });
    expect(del.isError).toBeFalsy();
  });
});
