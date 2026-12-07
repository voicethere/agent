import { execFileSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  readdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { McpContext } from "../../src/mcp/context.js";
import { createVoiceThereMcpServer } from "../../src/mcp/server.js";
import { liveFlowSimCount, stopAllFlowSims } from "../../src/mcp/tools/flow.js";
import { loadCustomToolNames } from "../../src/mcp/load-tool-names.js";
import { createWorkspace } from "../../src/mcp/workspace.js";

const realHttpCalls = vi.hoisted(() => ({ count: 0 }));
vi.mock("../../src/flow/testing/node.js", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../../src/flow/testing/node.js")>();
  return {
    ...original,
    // Counts the http nodes that ask for a real call; answers none, so the mock stays.
    realHttp: () => ({
      forNode: () => {
        realHttpCalls.count++;
        return undefined;
      },
    }),
  };
});

const bundleCalls = vi.hoisted(() => ({ count: 0 }));
vi.mock("../../src/build-bundle.js", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../../src/build-bundle.js")>();
  return {
    ...original,
    buildAgentBundle: (
      ...args: Parameters<typeof original.buildAgentBundle>
    ) => {
      bundleCalls.count++;
      return original.buildAgentBundle(...args);
    },
  };
});

const TEMPLATES = join(__dirname, "../../templates");

let root: string;
let client: Client;
let secrets: string[];
let logs: string[];

async function connect(
  dir: string,
  toolNamesTimeoutMs?: number,
): Promise<void> {
  const workspace = createWorkspace(dir);
  const ctx: McpContext = {
    root: workspace.root,
    workspace,
    transport: "stdio",
    log: (m: string) => {
      logs.push(m);
    },
    secretNames: () => secrets,
    ...(toolNamesTimeoutMs === undefined ? {} : { toolNamesTimeoutMs }),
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

/** Every node of the flow, sub-flows included. */
function allNodes(doc: any): any[] {
  return [
    ...doc.nodes,
    ...Object.values<any>(doc.subflows ?? {}).flatMap((s) => s.nodes),
  ];
}

function useTemplate(name: string): void {
  cpSync(join(TEMPLATES, name), root, { recursive: true });
  // The project resolves @voicethere/agent from the built package of this checkout.
  mkdirSync(join(root, "node_modules", "@voicethere"), { recursive: true });
  symlinkSync(
    join(__dirname, "../.."),
    join(root, "node_modules", "@voicethere", "agent"),
  );
}

const TOOL_SRC = (name: string): string =>
  `{ name: ${name}, description: "d", inputSchema: {}, handler: async () => "" }`;

beforeEach(() => {
  realHttpCalls.count = 0;
  root = mkdtempSync(join(tmpdir(), "vt-flow-"));
  secrets = [];
  logs = [];
  bundleCalls.count = 0;
});
afterEach(async () => {
  stopAllFlowSims();
  await client?.close();
  rmSync(root, { recursive: true, force: true });
});

describe("flow tools", () => {
  it("registers the flow and simulator tools", async () => {
    await connect(root);
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const n of [
      "flow_load",
      "flow_validate",
      "flow_save",
      "flow_run_tests",
      "flow_sim_start",
      "flow_sim_say",
      "flow_sim_silence",
      "flow_sim_stop",
      "tools_list_custom",
    ]) {
      expect(names).toContain(n);
    }
  });

  it("flow_load returns the document, files, revision and secret names", async () => {
    useTemplate("flow-agent");
    secrets = ["AGENT_OPENROUTER_API_KEY", "OTHER", "AGENT_A"];
    await connect(root);
    const { isError, out } = await call("flow_load");
    expect(isError).toBe(false);
    expect(out.doc.start).toBe("greet");
    expect(out.flowPath).toBe("voicethere.flow.json");
    expect(out.entryPath).toBe("agent.ts");
    expect(typeof out.revision).toBe("number");
    expect(out.secretNames).toEqual(["AGENT_A", "AGENT_OPENROUTER_API_KEY"]);
    expect(out.invalidJson).toBe(false);
  });

  it("flow_load without a flow is NOT_FOUND", async () => {
    await connect(root);
    const { isError, out } = await call("flow_load");
    expect(isError).toBe(true);
    expect(out.code).toBe("NOT_FOUND");
  });

  it("flow_save with a stale revision is a conflict and writes nothing", async () => {
    useTemplate("flow-agent");
    await connect(root);
    const { out: loaded } = await call("flow_load");
    const before = readFileSync(join(root, "voicethere.flow.json"), "utf8");
    const { out } = await call("flow_save", {
      expectedRevision: loaded.revision + 1,
      doc: loaded.doc,
    });
    expect(out).toMatchObject({
      ok: false,
      reason: "conflict",
      message: "The code changed since you opened this page.",
    });
    expect(readFileSync(join(root, "voicethere.flow.json"), "utf8")).toBe(
      before,
    );
  });

  it("flow_save of {nodes: 1} is invalid FLOW_NOT_AN_OBJECT", async () => {
    useTemplate("flow-agent");
    await connect(root);
    const { out: loaded } = await call("flow_load");
    const { out } = await call("flow_save", {
      expectedRevision: loaded.revision,
      doc: { nodes: 1 },
    });
    expect(out.ok).toBe(false);
    expect(out.reason).toBe("invalid");
    expect(out.errors[0].code).toBe("FLOW_NOT_AN_OBJECT");
  });

  it("flow_save rejects an invalid tests file with TESTS_INVALID and writes nothing", async () => {
    useTemplate("flow-agent");
    await connect(root);
    const { out: loaded } = await call("flow_load");
    const before = readFileSync(join(root, "voicethere.flow.json"), "utf8");
    const { out } = await call("flow_save", {
      expectedRevision: loaded.revision,
      doc: { ...loaded.doc, start: "greet" },
      tests: { version: 2, tests: "x" },
    });
    expect(out.ok).toBe(false);
    expect(out.errors[0]).toMatchObject({
      code: "TESTS_INVALID",
      path: "voicethere.flow.tests.json",
    });
    expect(readFileSync(join(root, "voicethere.flow.json"), "utf8")).toBe(
      before,
    );
  });

  it("flow_save of a valid edit changes the file and bumps the revision", async () => {
    useTemplate("flow-agent");
    secrets = ["AGENT_OPENROUTER_API_KEY"];
    await connect(root);
    const { out: loaded } = await call("flow_load");
    const doc = structuredClone(loaded.doc);
    doc.nodes[0].text = "Hello from the editor.";
    const { out } = await call("flow_save", {
      expectedRevision: loaded.revision,
      doc,
    });
    expect(out.ok).toBe(true);
    expect(out.errors).toEqual([]);
    expect(out.revision).not.toBe(loaded.revision);
    const written = readFileSync(join(root, "voicethere.flow.json"), "utf8");
    expect(written).toBe(`${JSON.stringify(doc, null, 2)}\n`);
    const { out: again } = await call("flow_load");
    expect(again.revision).toBe(out.revision);
    expect(again.doc.nodes[0].text).toBe("Hello from the editor.");
  });

  it("flow_save stores a draft with a validation error and returns the errors", async () => {
    useTemplate("flow-agent");
    await connect(root);
    const { out: loaded } = await call("flow_load");
    const doc = structuredClone(loaded.doc);
    doc.nodes[0].next = "does_not_exist";
    const { out } = await call("flow_save", {
      expectedRevision: loaded.revision,
      doc,
    });
    expect(out.ok).toBe(true);
    expect(out.errors.length).toBeGreaterThan(0);
    expect(
      JSON.parse(readFileSync(join(root, "voicethere.flow.json"), "utf8"))
        .nodes[0].next,
    ).toBe("does_not_exist");
  });

  it("flow_save writes the mocks and tests files in the same step", async () => {
    useTemplate("flow-agent");
    await connect(root);
    const { out: loaded } = await call("flow_load");
    const { out } = await call("flow_save", {
      expectedRevision: loaded.revision,
      doc: loaded.doc,
      mocks: loaded.mocks,
      tests: { version: 1, tests: [] },
    });
    expect(out.ok).toBe(true);
    expect(readFileSync(join(root, "voicethere.flow.tests.json"), "utf8")).toBe(
      `${JSON.stringify({ version: 1, tests: [] }, null, 2)}\n`,
    );
  });

  it("flow_run_tests on airline-support: every result has a passed field", async () => {
    useTemplate("airline-support");
    await connect(root);
    const { isError, out } = await call("flow_run_tests");
    expect(isError).toBe(false);
    expect(out.results.length).toBeGreaterThan(0);
    for (const r of out.results) {
      expect(typeof r.passed).toBe("boolean");
      expect(r.failures).toEqual(r.passed ? [] : r.failures);
    }
    expect(out.results.every((r: { passed: boolean }) => r.passed)).toBe(true);
    const filtered = await call("flow_run_tests", { filter: "en-baggage" });
    const names = filtered.out.results.map((r: { name: string }) => r.name);
    expect(names).toContain("en-baggage");
    expect(names.length).toBeLessThan(out.results.length);
    expect(names.every((n: string) => n.includes("en-baggage"))).toBe(true);
  });

  it("flow_sim_start and flow_sim_say on airline-support with mocks return replies", async () => {
    useTemplate("airline-support");
    await connect(root);
    const start = await call("flow_sim_start");
    expect(start.isError).toBe(false);
    expect(start.out.turn.replies.length).toBeGreaterThan(0);
    const said = await call("flow_sim_say", {
      simId: start.out.simId,
      text: "I have a question about my bag",
    });
    expect(said.isError).toBe(false);
    expect(said.out.turn.replies.length).toBeGreaterThan(0);
    expect(said.out.trace.length).toBeGreaterThan(0);
    const stop = await call("flow_sim_stop", { simId: start.out.simId });
    expect(stop.out.stopped).toBe(true);
    const after = await call("flow_sim_say", {
      simId: start.out.simId,
      text: "hello",
    });
    expect(after.isError).toBe(true);
    expect(after.out.code).toBe("SESSION_NOT_FOUND");
  });

  it("keeps at most four live simulators and stops the oldest", async () => {
    useTemplate("airline-support");
    await connect(root);
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      ids.push((await call("flow_sim_start")).out.simId);
    }
    expect(liveFlowSimCount()).toBe(4);
    const oldest = await call("flow_sim_say", { simId: ids[0], text: "hi" });
    expect(oldest.out.code).toBe("SESSION_NOT_FOUND");
    const newest = await call("flow_sim_say", { simId: ids[4], text: "hi" });
    expect(newest.isError).toBe(false);
  });

  it("flow_validate flags a tool node naming an unknown tool when the scan is complete", async () => {
    useTemplate("airline-support");
    await connect(root);
    const { out: loaded } = await call("flow_load");
    expect(loaded.customToolsComplete).toBe(true);
    secrets = ["AGENT_OPENROUTER_API_KEY"];
    const good = await call("flow_validate", { doc: loaded.doc });
    expect(good.out.ok).toBe(true);
    const doc = structuredClone(loaded.doc);
    allNodes(doc).find(
      (n) => n.type === "tool" && n.tool === "bag_status",
    ).tool = "nope";
    const { out } = await call("flow_validate", { doc });
    expect(out.ok).toBe(false);
    expect(out.errors.map((e: { code: string }) => e.code)).toContain(
      "FLOW_TOOL_NODE_UNKNOWN",
    );
  });

  it("loads the names of tools built by an imported helper in another file", async () => {
    useTemplate("airline-support");
    writeFileSync(
      join(root, "helper.ts"),
      `export const makeTools = () => ["zeta", "alpha"].map((n) => (${TOOL_SRC("n")}));\n`,
    );
    writeFileSync(
      join(root, "tools.ts"),
      'import { makeTools } from "./helper";\nexport const tools = makeTools();\n',
    );
    await connect(root);
    const { out } = await call("tools_list_custom");
    expect(out).toEqual({ names: ["alpha", "zeta"], complete: true });
  });

  const buildDirFiles = (): string[] => {
    try {
      return readdirSync(join(root, ".voicethere", "build")).filter((f) =>
        f.startsWith("tool-names-"),
      );
    } catch {
      return [];
    }
  };

  it("a build timeout leaves no file in .voicethere/build", async () => {
    useTemplate("airline-support");
    await connect(root, 5);
    const { out } = await call("tools_list_custom");
    expect(out).toMatchObject({ names: [], complete: false });
    for (let i = 0; i < 100 && buildDirFiles().length > 0; i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(buildDirFiles()).toEqual([]);
  });

  it("a successful load leaves no file in .voicethere/build", async () => {
    useTemplate("airline-support");
    await connect(root);
    const { out } = await call("tools_list_custom");
    expect(out.complete).toBe(true);
    expect(buildDirFiles()).toEqual([]);
  });

  it("a timeout in the child names the run phase", async () => {
    useTemplate("airline-support");
    writeFileSync(join(root, "tools.ts"), "for (;;) {}\n");
    await connect(root, 4000);
    await call("tools_list_custom");
    expect(
      logs.some((l) => /^\[mcp\] tool names: run failed waitedMs=\d+$/.test(l)),
    ).toBe(true);
    // The run phase is reached only when the build fit in the bound.
    const direct = await loadCustomToolNames(
      {
        root,
        workspace: createWorkspace(root),
        transport: "stdio",
        log: () => {},
      },
      { entryPath: "agent.ts", timeoutMs: 4000 },
    );
    expect(direct.error).toBe("Running the agent entry timed out.");
  }, 30_000);

  it("a build timeout names the build phase", async () => {
    useTemplate("airline-support");
    const result = await loadCustomToolNames(
      {
        root,
        workspace: createWorkspace(root),
        transport: "stdio",
        log: () => {},
      },
      { entryPath: "agent.ts", timeoutMs: 5 },
    );
    expect(result.error).toBe("Building the agent entry timed out.");
  });

  it("a tool without a string name makes the load incomplete", async () => {
    useTemplate("airline-support");
    writeFileSync(
      join(root, "tools.ts"),
      'export const tools = [{ description: "d", inputSchema: {}, handler: async () => "" }];\n',
    );
    await connect(root);
    const { out } = await call("tools_list_custom");
    expect(out).toEqual({ names: [], complete: false });
  });

  it("more than 500 tools makes the load incomplete", async () => {
    useTemplate("airline-support");
    writeFileSync(
      join(root, "tools.ts"),
      `export const tools = Array.from({ length: 501 }, (_, i) => (${TOOL_SRC("`t${i}`")}));\n`,
    );
    await connect(root);
    const { out } = await call("tools_list_custom");
    expect(out).toEqual({ names: [], complete: false });
  });

  /** Rewrites a file and bumps its mtime so the test does not depend on timestamp resolution. */
  const rewrite = (rel: string, content: string): void => {
    const p = join(root, rel);
    writeFileSync(p, content);
    const t = new Date(1_900_000_000_000 + 5000 * ++rewrites);
    utimesSync(p, t, t);
  };
  let rewrites = 0;
  const toolsFile = (name: string): string =>
    `export const tools = [${TOOL_SRC(JSON.stringify(name))}];\n`;

  it("an edit to an imported *.local.ts reloads the names", async () => {
    useTemplate("airline-support");
    writeFileSync(
      join(root, "tools.ts"),
      'export { tools } from "./tools.local";\n',
    );
    writeFileSync(join(root, "tools.local.ts"), toolsFile("first"));
    await connect(root);
    expect((await call("tools_list_custom")).out.names).toEqual(["first"]);
    rewrite("tools.local.ts", toolsFile("second"));
    expect((await call("tools_list_custom")).out.names).toEqual(["second"]);
  });

  it("an edit inside node_modules reloads the names", async () => {
    useTemplate("airline-support");
    const dir = join(root, "node_modules", "vt-test-tools");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      '{"name":"vt-test-tools","version":"1.0.0","main":"index.js"}',
    );
    writeFileSync(
      join(root, "tools.ts"),
      'export { tools } from "vt-test-tools";\n',
    );
    rewrite(
      "node_modules/vt-test-tools/index.js",
      toolsFile("first").replace("export const tools", "exports.tools"),
    );
    await connect(root);
    expect((await call("tools_list_custom")).out.names).toEqual(["first"]);
    rewrite(
      "node_modules/vt-test-tools/index.js",
      toolsFile("second").replace("export const tools", "exports.tools"),
    );
    expect((await call("tools_list_custom")).out.names).toEqual(["second"]);
  });

  it("an edit through a symlinked dir reloads the names", async () => {
    useTemplate("airline-support");
    const target = join(root, "real-shared");
    mkdirSync(target);
    symlinkSync(target, join(root, "shared"));
    writeFileSync(join(target, "tools.ts"), toolsFile("first"));
    writeFileSync(
      join(root, "tools.ts"),
      'export { tools } from "./shared/tools";\n',
    );
    await connect(root);
    expect((await call("tools_list_custom")).out.names).toEqual(["first"]);
    rewrite("real-shared/tools.ts", toolsFile("second"));
    expect((await call("tools_list_custom")).out.names).toEqual(["second"]);
  });

  it("an input modified after the load started is not cached", async () => {
    useTemplate("airline-support");
    writeFileSync(
      join(root, "tools.ts"),
      'export { tools } from "./tools.local";\n',
    );
    writeFileSync(join(root, "tools.local.ts"), toolsFile("first"));
    const future = new Date(4102444800000);
    utimesSync(join(root, "tools.local.ts"), future, future);
    await connect(root);
    await call("tools_list_custom");
    await call("tools_list_custom");
    expect(bundleCalls.count).toBe(2);
  });

  it("a second validate at the same revision reuses the loaded names", async () => {
    useTemplate("airline-support");
    // Inputs younger than the load are never cached, so age the copied files.
    const old = new Date(1_700_000_000_000);
    for (const f of readdirSync(root, { withFileTypes: true })) {
      if (f.isFile()) utimesSync(join(root, f.name), old, old);
    }
    await connect(root);
    const { out: loaded } = await call("flow_load");
    expect(loaded.customToolsComplete).toBe(true);
    expect(bundleCalls.count).toBe(1);
    await call("flow_validate", { doc: loaded.doc });
    await call("flow_validate", { doc: loaded.doc });
    expect(bundleCalls.count).toBe(1);
    writeFileSync(
      join(root, "tools.ts"),
      `${readFileSync(join(root, "tools.ts"), "utf8")}\n// edit\n`,
    );
    await call("flow_validate", { doc: loaded.doc });
    expect(bundleCalls.count).toBe(2);
  });

  it("a timeout is incomplete and leaves no child running", async () => {
    useTemplate("airline-support");
    writeFileSync(join(root, "tools.ts"), "for (;;) {}\n");
    await connect(root, 50);
    const quick = await call("tools_list_custom");
    expect(quick.out).toMatchObject({ names: [], complete: false });
    await client.close();
    await connect(root, 4000);
    const { out } = await call("tools_list_custom");
    expect(out).toMatchObject({ names: [], complete: false });
    await new Promise((r) => setTimeout(r, 300));
    const ps = execFileSync("ps", ["-axo", "command"], { encoding: "utf8" });
    expect(ps).not.toContain(root);
  }, 30_000);

  it("the entry cannot see the parent's AGENT_ secrets", async () => {
    useTemplate("airline-support");
    process.env.AGENT_SECRET_X = "hunter2";
    try {
      writeFileSync(
        join(root, "tools.ts"),
        `export const tools = [${TOOL_SRC("`env_${String(process.env.AGENT_SECRET_X)}`")}];\n`,
      );
      await connect(root);
      const { out } = await call("tools_list_custom");
      expect(out).toEqual({ names: ["env_undefined"], complete: true });
    } finally {
      delete process.env.AGENT_SECRET_X;
    }
  });

  it("flow_validate skips the tool check when the load is incomplete", async () => {
    useTemplate("airline-support");
    writeFileSync(join(root, "tools.ts"), 'throw new Error("boom");\n');
    await connect(root);
    const { out: loaded } = await call("flow_load");
    expect(loaded.customToolsComplete).toBe(false);
    const doc = structuredClone(loaded.doc);
    allNodes(doc).find(
      (n) => n.type === "tool" && n.tool === "bag_status",
    ).tool = "nope";
    const { out } = await call("flow_validate", { doc });
    expect(out.errors.map((e: { code: string }) => e.code)).not.toContain(
      "FLOW_TOOL_NODE_UNKNOWN",
    );
  });

  it("flow_validate skips the tool check when the flow declares an MCP tool source", async () => {
    useTemplate("airline-support");
    await connect(root);
    const { out: loaded } = await call("flow_load");
    const doc = structuredClone(loaded.doc);
    doc.tools = {
      ...(doc.tools ?? {}),
      toolSources: [
        { kind: "mcp", name: "svc", url: "https://example.com/mcp" },
      ],
    };
    allNodes(doc).find(
      (n) => n.type === "tool" && n.tool === "bag_status",
    ).tool = "nope";
    const { out } = await call("flow_validate", { doc });
    expect(out.errors.map((e: { code: string }) => e.code)).not.toContain(
      "FLOW_TOOL_NODE_UNKNOWN",
    );
  });

  it("tools_list_custom lists the defineTool names", async () => {
    useTemplate("airline-support");
    await connect(root);
    const { out } = await call("tools_list_custom");
    expect(out).toEqual({
      names: [
        "bag_status",
        "lookup_booking",
        "rebook_options",
        "refund_eligibility",
      ],
      complete: true,
    });
  });

  it("flow_run_tests uses mocks unless realHttp is true", async () => {
    useTemplate("flow-agent");
    await connect(root);
    const mocked = await call("flow_run_tests");
    expect(mocked.isError).toBe(false);
    expect(realHttpCalls.count).toBe(0);
    const real = await call("flow_run_tests", { realHttp: true });
    expect(real.isError).toBe(false);
    expect(realHttpCalls.count).toBeGreaterThanOrEqual(1);
  });

  it("flow_sim_start sends http to the network only with useMocks false", async () => {
    useTemplate("flow-agent");
    await connect(root);
    const a = await call("flow_sim_start");
    await call("flow_sim_say", { simId: a.out.simId, text: "billing" });
    expect(realHttpCalls.count).toBe(0);
    const b = await call("flow_sim_start", { useMocks: false });
    expect(b.isError).toBe(false);
    await call("flow_sim_say", { simId: b.out.simId, text: "billing" });
    expect(realHttpCalls.count).toBeGreaterThanOrEqual(1);
  });

  it("an idle simulator is stopped after 10 minutes and say resets the timer", async () => {
    useTemplate("airline-support");
    await connect(root);
    // The runner yields with setTimeout(0), so the fake clock also follows real time.
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout"],
      shouldAdvanceTime: true,
    });
    try {
      const start = await call("flow_sim_start");
      const simId = start.out.simId;
      const min = 60 * 1000;
      await vi.advanceTimersByTimeAsync(9 * min);
      const said = await call("flow_sim_say", { simId, text: "hello" });
      expect(said.isError).toBe(false);
      await vi.advanceTimersByTimeAsync(9 * min);
      expect(liveFlowSimCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(1 * min);
      expect(liveFlowSimCount()).toBe(0);
      const gone = await call("flow_sim_say", { simId, text: "hello" });
      expect(gone.isError).toBe(true);
      expect(gone.out.code).toBe("SESSION_NOT_FOUND");
    } finally {
      vi.useRealTimers();
    }
  });
});
