import { spawn } from "node:child_process";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const CLI = join(__dirname, "../../dist/cli.js");
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "vt-stdio-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("mcp over stdio", () => {
  it("answers initialize and tools/list with JSON-RPC only on stdout", async () => {
    const child = spawn(process.execPath, [CLI, "mcp", dir], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d: string) => {
      out += d;
    });
    const send = (m: unknown): void => {
      child.stdin.write(JSON.stringify(m) + "\n");
    };
    const lines = (): string[] => out.split("\n").filter((l) => l.length > 0);
    const waitFor = async (id: number): Promise<void> => {
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        if (lines().some((l) => JSON.parse(l).id === id)) return;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error(`no response for id ${id}`);
    };
    try {
      send({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "t", version: "0" },
        },
      });
      await waitFor(1);
      send({ jsonrpc: "2.0", method: "notifications/initialized" });
      send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
      await waitFor(2);
    } finally {
      child.kill();
    }
    const parsed = lines().map((l) => JSON.parse(l) as Record<string, unknown>);
    for (const m of parsed) expect(m.jsonrpc).toBe("2.0");
    const list = parsed.find((m) => m.id === 2) as {
      result: { tools: Array<{ name: string }> };
    };
    expect(list.result.tools.map((t) => t.name)).toContain("project_info");
  });

  it("serves HTTP on loopback with --http, prints the banner, and exits 0 on SIGTERM", async () => {
    const child = spawn(
      process.execPath,
      [CLI, "mcp", dir, "--http", "--port", "0"],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    let err = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d: string) => {
      err += d;
    });
    const exited = new Promise<number | null>((r) => child.on("close", r));
    const deadline = Date.now() + 10_000;
    let port = 0;
    while (Date.now() < deadline && !port) {
      const m = /Listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(err);
      if (m) port = Number(m[1]);
      else await new Promise((r) => setTimeout(r, 25));
    }
    expect(port).toBeGreaterThan(0);
    expect(err).toContain("Connect local project");
    const res = await fetch(`http://127.0.0.1:${port}/healthz`);
    expect(res.status).toBe(200);
    child.kill("SIGTERM");
    expect(await exited).toBe(0);
  });

  it("SIGTERM on the stdio server stops the agent child", async () => {
    cpSync(join(__dirname, "fixtures/echo-chat"), dir, { recursive: true });
    mkdirSync(join(dir, "node_modules", "@voicethere"), { recursive: true });
    symlinkSync(
      join(__dirname, "../.."),
      join(dir, "node_modules", "@voicethere", "agent"),
    );
    const child = spawn(process.execPath, [CLI, "mcp", dir], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d: string) => {
      out += d;
    });
    const exited = new Promise<number | null>((resolve) =>
      child.on("exit", (code) => resolve(code)),
    );
    const send = (m: unknown): void => {
      child.stdin.write(JSON.stringify(m) + "\n");
    };
    const has = (id: number): boolean =>
      out.split("\n").some((l) => l.length > 0 && JSON.parse(l).id === id);
    const waitFor = async (id: number): Promise<void> => {
      for (let i = 0; i < 800 && !has(id); i++) {
        await new Promise((r) => setTimeout(r, 25));
      }
      if (!has(id)) throw new Error(`no response for id ${id}`);
    };
    const pgrep = (): string => {
      try {
        return execFileSync("pgrep", [
          "-f",
          `${dir}/.voicethere/build/agent.js`,
        ])
          .toString()
          .trim();
      } catch {
        return "";
      }
    };
    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "t", version: "0" },
      },
    });
    await waitFor(1);
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "chat_start", arguments: {} },
    });
    await waitFor(2);
    expect(pgrep()).not.toBe("");
    child.kill("SIGTERM");
    expect(await exited).toBe(0);
    let left = pgrep();
    for (let i = 0; i < 200 && left !== ""; i++) {
      await new Promise((r) => setTimeout(r, 50));
      left = pgrep();
    }
    expect(left).toBe("");
  });
});
