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
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readBundleToolNames } from "../src/build-bundle.js";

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
});
