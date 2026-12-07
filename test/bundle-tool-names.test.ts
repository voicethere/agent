import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fork } from "node:child_process";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { readBundleToolNames } from "../src/build-bundle.js";
import { readBundleToolNamesWith } from "../src/build/bundle-tool-names.js";

const HOOK = 'globalThis[Symbol.for("voicethere.flowToolCapture")]';
/** A bound far below the default; the child that never answers is killed at it. */
const SHORT_BOUND_MS = 400;

let dir: string;
let logs: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "vt-bundle-tool-names-"));
  logs = [];
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

function bundle(name: string, source: string): string {
  const path = join(dir, name);
  writeFileSync(path, source);
  return path;
}

/** Commands of the live processes that mention this test's unique directory. */
function liveChildrenOf(marker: string): string[] {
  const out = execFileSync("ps", ["-axo", "command"], { encoding: "utf8" });
  return out
    .split("\n")
    .filter((l) => l.includes(marker) && !l.includes("vitest"));
}

describe("readBundleToolNames", () => {
  it("returns the names of a bundle with 2 tools, sorted and unique", async () => {
    const path = bundle(
      "agent.mjs",
      `${HOOK}(["lookup_order", "cancel_order", "lookup_order"]);\n`,
    );
    const res = await readBundleToolNames(path, { log: (l) => logs.push(l) });
    expect(res).toEqual({ names: ["cancel_order", "lookup_order"] });
    expect(logs).toEqual([]);
  });

  it("resolves a relative path against opts.cwd and reads a .js ESM bundle", async () => {
    bundle("agent.js", `${HOOK}(["a_tool"]);\n`);
    const res = await readBundleToolNames("agent.js", { cwd: dir });
    expect(res).toEqual({ names: ["a_tool"] });
  });

  it("reports load_failed for a bundle that throws on import", async () => {
    const path = bundle("agent.mjs", 'throw new Error("boom");\n');
    const res = await readBundleToolNames(path, { log: (l) => logs.push(l) });
    expect(res).toEqual({ names: null, reason: "load_failed" });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/load_failed waitedMs=\d+/);
    expect(logs[0]).not.toContain("boom");
  });

  it("reports load_failed when the names have an unexpected shape", async () => {
    const path = bundle("agent.mjs", `${HOOK}([42]);\n`);
    const res = await readBundleToolNames(path, { log: () => {} });
    expect(res).toEqual({ names: null, reason: "load_failed" });
  });

  it("reports load_failed for a bundle that does not exist", async () => {
    const res = await readBundleToolNames(join(dir, "missing.mjs"), {
      log: () => {},
    });
    expect(res).toEqual({ names: null, reason: "load_failed" });
  });

  it("reports no_tools when the agent registers an empty tool list", async () => {
    const path = bundle("agent.mjs", `${HOOK}([]);\n`);
    const res = await readBundleToolNames(path, { log: () => {} });
    expect(res).toEqual({ names: null, reason: "no_tools" });
  });

  it("reports no_tools when the bundle never reaches the capture hook", async () => {
    const path = bundle("agent.mjs", "export const x = 1;\n");
    const res = await readBundleToolNames(path, { log: () => {} });
    expect(res).toEqual({ names: null, reason: "no_tools" });
  });

  it("reports timeout for a bundle that never answers, and leaves no child or wrapper behind", async () => {
    const path = bundle(
      "agent.mjs",
      "setInterval(() => {}, 1000);\nawait new Promise(() => {});\n",
    );
    const res = await readBundleToolNames(path, {
      timeoutMs: SHORT_BOUND_MS,
      log: (l) => logs.push(l),
    });
    expect(res).toEqual({ names: null, reason: "timeout" });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/timeout waitedMs=\d+/);
    // The child is gone by the time the promise settled.
    expect(liveChildrenOf(basename(dir))).toEqual([]);
    // The wrapper is removed.
    expect(readdirSync(dir).filter((f) => f.startsWith("tool-names-"))).toEqual(
      [],
    );
    expect(existsSync(path)).toBe(true);
  });

  it("does not print a warning the bundle emits", async () => {
    const path = bundle(
      "agent.mjs",
      `process.emitWarning("cust-warning-text");\nawait new Promise((r) => setImmediate(r));\n${HOOK}(["a_tool"]);\n`,
    );
    const writes: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation(((chunk: unknown) => {
      writes.push(String(chunk));
      return true;
    }) as typeof process.stderr.write);
    const res = await readBundleToolNames(path, { log: () => {} });
    expect(res).toEqual({ names: ["a_tool"] });
    expect(writes.some((w) => w.includes("cust-warning-text"))).toBe(false);
  });

  it("reports load_failed, without throwing, when the child cannot be spawned", async () => {
    const path = bundle("agent.mjs", `${HOOK}(["a_tool"]);\n`);
    const forkFn = (() => {
      const fake = new EventEmitter() as EventEmitter & {
        kill: () => boolean;
        connected: boolean;
        stderr: null;
      };
      fake.kill = () => false;
      fake.connected = false;
      fake.stderr = null;
      setImmediate(() => fake.emit("error", new Error("spawn EAGAIN")));
      return fake;
    }) as unknown as typeof fork;
    const res = await readBundleToolNamesWith(
      path,
      { log: (l) => logs.push(l) },
      { forkFn },
    );
    expect(res).toEqual({ names: null, reason: "load_failed" });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/load_failed waitedMs=\d+/);
    expect(logs[0]).not.toContain("EAGAIN");
  });

  it("starts the child with stdout ignored", async () => {
    const path = bundle("agent.mjs", `${HOOK}(["a_tool"]);\n`);
    const recorded: unknown[] = [];
    const forkFn = ((...args: Parameters<typeof fork>) => {
      recorded.push((args[2] as { stdio?: unknown } | undefined)?.stdio);
      return fork(...args);
    }) as typeof fork;
    const res = await readBundleToolNamesWith(
      path,
      { log: () => {} },
      { forkFn },
    );
    expect(res).toEqual({ names: ["a_tool"] });
    expect(recorded).toHaveLength(1);
    expect((recorded[0] as unknown[])[1]).toBe("ignore");
  });
  it("the bundle cannot open a network connection", async () => {
    let connections = 0;
    const server = createServer((sock) => {
      connections += 1;
      sock.destroy();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    try {
      const path = bundle(
        "agent.mjs",
        `import net from "node:net";
await new Promise((done) => {
  try {
    const s = net.connect(${port}, "127.0.0.1");
    s.on("connect", () => { s.destroy(); done(); });
    s.on("error", () => done());
  } catch {
    done();
  }
});
${HOOK}(["a_tool"]);
`,
      );
      const argvs: string[][] = [];
      const forkFn = ((...args: Parameters<typeof fork>) => {
        argvs.push([...((args[2] as { execArgv?: string[] }).execArgv ?? [])]);
        return fork(...args);
      }) as typeof fork;
      const res = await readBundleToolNamesWith(
        path,
        { log: (l) => logs.push(l) },
        { forkFn },
      );
      expect(res).toEqual({ names: ["a_tool"] });
      expect(connections).toBe(0);
      expect(argvs).toHaveLength(1);
      expect(argvs[0]).toContain("--permission");
      expect(argvs[0].some((a) => a.startsWith("--allow-net"))).toBe(false);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});
