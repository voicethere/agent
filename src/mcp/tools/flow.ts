import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  migrateFlow,
  validateFlow,
  validateMocks,
} from "../../flow/core/index.js";
import type { FlowDocument, FlowMocks } from "../../flow/core/index.js";
import { realHttp } from "../../flow/testing/node.js";
import {
  FlowTestError,
  createFlowTestRun,
  runFlowTests,
  validateTestsFile,
} from "../../flow/testing/index.js";
import type { FlowTestRun } from "../../flow/testing/index.js";
import type { McpContext } from "../context.js";
import { McpToolError, toolError } from "../errors.js";
import { locateFlowFiles } from "../flow-locate.js";
import type { LocatedFlow } from "../flow-locate.js";
import { loadCustomToolNames } from "../load-tool-names.js";
import type { ToolNamesResult } from "../load-tool-names.js";

type ToolOut = Record<string, unknown>;

const CONFLICT_MESSAGE = "The code changed since you opened this page.";
const MAX_LIVE_SIMS = 4;
const SIM_IDLE_MS = 10 * 60 * 1000;
const MAX_TRACE_EVENTS = 2000;

function ok(out: ToolOut) {
  return {
    structuredContent: out,
    content: [{ type: "text" as const, text: JSON.stringify(out) }],
  };
}

function wrap<A>(ctx: McpContext, fn: (args: A) => ToolOut | Promise<ToolOut>) {
  return async (args: A) => {
    try {
      return ok(await fn(args));
    } catch (err) {
      if (err instanceof FlowTestError) {
        return toolError(
          new McpToolError("INVALID", `${err.code}: ${err.message}`),
        );
      }
      return toolError(err, ctx.log);
    }
  };
}

interface Issue {
  code: string;
  message: string;
  nodeId?: string;
  path?: string;
}

function toIssues(list: readonly Issue[]): Issue[] {
  return list.map(({ code, message, nodeId, path }) => ({
    code,
    message,
    ...(nodeId !== undefined ? { nodeId } : {}),
    ...(path !== undefined ? { path } : {}),
  }));
}

function locate(ctx: McpContext): LocatedFlow | null {
  const paths = ctx.workspace.list().map((f) => f.path);
  const files: Array<{ path: string; content: string }> = [];
  for (const p of paths) {
    if (p === "voicethere.flow.json" || p.endsWith("/voicethere.flow.json")) {
      files.push({ path: p, content: "" });
    } else if (p === "agent.ts" || p.endsWith("/agent.ts")) {
      try {
        files.push({ path: p, content: ctx.workspace.readContent(p) });
      } catch {
        // an unreadable agent.ts cannot confirm the flow
      }
    }
  }
  return locateFlowFiles(files);
}

function requireFlow(ctx: McpContext): LocatedFlow {
  const located = locate(ctx);
  if (!located) {
    throw new McpToolError(
      "NOT_FOUND",
      "No flow project: voicethere.flow.json with an agent.ts that uses it.",
    );
  }
  return located;
}

type ReadJson =
  { state: "missing" } | { state: "invalid" } | { state: "ok"; value: unknown };

function readJson(ctx: McpContext, path: string): ReadJson {
  if (!ctx.workspace.list().some((f) => f.path === path))
    return { state: "missing" };
  try {
    return { state: "ok", value: JSON.parse(ctx.workspace.readContent(path)) };
  } catch (err) {
    if (err instanceof McpToolError) throw err;
    return { state: "invalid" };
  }
}

// Latest complete load per root, keyed by workspace revision. Failures are never cached.
const toolNamesCache = new Map<
  string,
  { key: string; result: ToolNamesResult }
>();

/** True while every input the bundle was built from still has its mtime and size. */
function inputsUnchanged(result: ToolNamesResult): boolean {
  if (result.inputs === undefined) return false;
  try {
    return result.inputs.every((i) => {
      const st = statSync(i.abs);
      return st.mtimeMs === i.mtimeMs && st.size === i.size;
    });
  } catch {
    return false;
  }
}

/** Loads the tool names from the project's own entry. Incomplete when there is no flow project. */
async function scanProject(ctx: McpContext): Promise<ToolNamesResult> {
  const located = locate(ctx);
  if (!located) {
    return { names: [], complete: false, error: "No flow project." };
  }
  const key = `${ctx.root}:${ctx.workspace.revision()}`;
  const cached = toolNamesCache.get(ctx.root);
  if (cached?.key === key && inputsUnchanged(cached.result)) {
    return cached.result;
  }
  const result = await loadCustomToolNames(ctx, {
    entryPath: located.entryPath,
    ...(ctx.toolNamesTimeoutMs === undefined
      ? {}
      : { timeoutMs: ctx.toolNamesTimeoutMs }),
  });
  if (result.complete && result.inputs !== undefined) {
    toolNamesCache.set(ctx.root, { key, result });
  }
  return result;
}

function hasMcpSource(doc: unknown): boolean {
  const sources = (doc as { tools?: { toolSources?: unknown } } | null)?.tools
    ?.toolSources;
  if (!Array.isArray(sources)) return false;
  return sources.some((s) => (s as { kind?: unknown } | null)?.kind === "mcp");
}

/** Tool names for the validator, or null when the project's tool list is not fully known. */
function toolNamesFor(scan: ToolNamesResult, doc: unknown): string[] | null {
  // The local server has no MCP discovery, so any MCP source leaves the names unknown.
  if (!scan.complete || hasMcpSource(doc)) return null;
  return scan.names;
}

function secretNames(ctx: McpContext): string[] {
  const names = ctx.secretNames?.() ?? [];
  return names.filter((n) => n.startsWith("AGENT_")).sort();
}

function validationContext(
  ctx: McpContext,
  scan: ToolNamesResult,
  doc: unknown,
) {
  const toolNames = toolNamesFor(scan, doc);
  return toolNames === null
    ? { projectSecrets: secretNames(ctx) }
    : { projectSecrets: secretNames(ctx), toolNames };
}

async function runValidate(ctx: McpContext, doc: unknown) {
  const scan = await scanProject(ctx);
  const result = validateFlow(doc, validationContext(ctx, scan, doc));
  return {
    errors: result.ok ? [] : toIssues(result.errors),
    warnings: toIssues(result.warnings),
  };
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

interface Sim {
  run: FlowTestRun;
  timer: ReturnType<typeof setTimeout>;
}

// One registry per process: the limit of live simulators is per process, not per client.
const sims = new Map<string, Sim>();

function stopSim(id: string): void {
  const sim = sims.get(id);
  if (!sim) return;
  clearTimeout(sim.timer);
  sims.delete(id);
  try {
    sim.run.stop();
  } catch {
    // already stopped
  }
}

function armTimer(id: string): ReturnType<typeof setTimeout> {
  const timer = setTimeout(() => stopSim(id), SIM_IDLE_MS);
  timer.unref();
  return timer;
}

function touchSim(id: string): FlowTestRun {
  const sim = sims.get(id);
  if (!sim) {
    throw new McpToolError(
      "SESSION_NOT_FOUND",
      "No such simulator session (it may have been stopped).",
    );
  }
  clearTimeout(sim.timer);
  sim.timer = armTimer(id);
  return sim.run;
}

function traceOut(run: FlowTestRun): {
  trace: unknown[];
  traceTruncated: boolean;
} {
  const all = run.trace;
  const truncated = all.length > MAX_TRACE_EVENTS;
  return {
    trace: truncated ? all.slice(all.length - MAX_TRACE_EVENTS) : [...all],
    traceTruncated: truncated,
  };
}

/** Stops every live simulator (tests and shutdown). */
export function stopAllFlowSims(): void {
  for (const id of [...sims.keys()]) stopSim(id);
}

export function liveFlowSimCount(): number {
  return sims.size;
}

const turnShape = z.object({
  replies: z.array(z.string()),
  path: z.array(z.string()),
  ended: z.object({ reason: z.string() }).nullable(),
});

const issueShape = z.object({
  code: z.string(),
  message: z.string(),
  nodeId: z.string().optional(),
  path: z.string().optional(),
});

export function registerFlowTools(server: McpServer, ctx: McpContext): void {
  const ws = ctx.workspace;

  server.registerTool(
    "flow_load",
    {
      title: "Load the flow",
      description:
        "Read the flow, its mocks and tests, the revision, the AGENT_* secret names and the project's custom tool names.",
      inputSchema: {},
      outputSchema: {
        dir: z.string(),
        flowPath: z.string(),
        mocksPath: z.string(),
        testsPath: z.string(),
        entryPath: z.string(),
        doc: z.unknown(),
        mocks: z.unknown(),
        tests: z.unknown(),
        invalidJson: z.boolean(),
        invalidMocksJson: z.boolean(),
        invalidTestsJson: z.boolean(),
        migratedFrom: z.number().nullable(),
        revision: z.number(),
        secretNames: z.array(z.string()),
        customToolNames: z.array(z.string()),
        customToolsComplete: z.boolean(),
      },
      annotations: { readOnlyHint: true },
    },
    wrap(ctx, async () => {
      const located = requireFlow(ctx);
      const flow = readJson(ctx, located.flowPath);
      const mocks = readJson(ctx, located.mocksPath);
      const tests = readJson(ctx, located.testsPath);
      let doc: unknown = flow.state === "ok" ? flow.value : null;
      let migratedFrom: number | null = null;
      if (doc !== null && typeof doc === "object") {
        const migration = migrateFlow(doc);
        if (migration.migrated) {
          doc = migration.doc;
          migratedFrom = migration.from;
        }
      }
      const scan = await scanProject(ctx);
      return {
        ...located,
        doc,
        mocks: mocks.state === "ok" ? mocks.value : null,
        tests: tests.state === "ok" ? tests.value : null,
        invalidJson: flow.state === "invalid",
        invalidMocksJson: mocks.state === "invalid",
        invalidTestsJson: tests.state === "invalid",
        migratedFrom,
        revision: ws.revision(),
        secretNames: secretNames(ctx),
        customToolNames: scan.names,
        customToolsComplete: scan.complete,
      };
    }),
  );

  server.registerTool(
    "flow_validate",
    {
      title: "Validate a flow",
      description:
        "Run the flow validator on a document with the project's secret names and, when the custom tool load is complete, its tool names.",
      inputSchema: { doc: z.unknown() },
      outputSchema: {
        ok: z.boolean(),
        errors: z.array(issueShape),
        warnings: z.array(issueShape),
      },
      annotations: { readOnlyHint: true },
    },
    wrap(ctx, async ({ doc }: { doc: unknown }) => {
      const r = await runValidate(ctx, doc);
      return { ok: r.errors.length === 0, ...r };
    }),
  );

  server.registerTool(
    "flow_save",
    {
      title: "Save the flow",
      description:
        "Write the flow (and mocks and tests when given) in one step. A draft with validation errors is saved and the errors are returned. A stale expectedRevision returns reason conflict.",
      inputSchema: {
        expectedRevision: z.number().int().min(0),
        doc: z.unknown(),
        mocks: z.unknown().optional(),
        tests: z.unknown().optional(),
      },
      outputSchema: {
        ok: z.boolean(),
        reason: z.enum(["conflict", "invalid"]).optional(),
        message: z.string().optional(),
        revision: z.number().optional(),
        errors: z.array(issueShape).optional(),
      },
    },
    wrap(
      ctx,
      async ({
        expectedRevision,
        doc,
        mocks,
        tests,
      }: {
        expectedRevision: number;
        doc: unknown;
        mocks?: unknown;
        tests?: unknown;
      }) => {
        const located = requireFlow(ctx);
        if (ws.revision() !== expectedRevision) {
          return { ok: false, reason: "conflict", message: CONFLICT_MESSAGE };
        }
        if (
          typeof doc !== "object" ||
          doc === null ||
          Array.isArray(doc) ||
          !Array.isArray((doc as { nodes?: unknown }).nodes)
        ) {
          return {
            ok: false,
            reason: "invalid",
            errors: [
              {
                code: "FLOW_NOT_AN_OBJECT",
                message: "The flow must be a JSON object with a nodes list.",
                path: "",
              },
            ],
          };
        }
        if (tests !== undefined && tests !== null) {
          const checked = validateTestsFile(tests);
          if (!checked.ok) {
            return {
              ok: false,
              reason: "invalid",
              errors: checked.errors.map((message) => ({
                code: "TESTS_INVALID",
                message,
                path: "voicethere.flow.tests.json",
              })),
            };
          }
        }
        const errors: Issue[] = (await runValidate(ctx, doc)).errors;
        if (mocks !== undefined && mocks !== null) {
          const mv = validateMocks(mocks, doc as FlowDocument);
          if (!mv.ok) errors.push(...toIssues(mv.errors));
        }
        const files = [{ path: located.flowPath, content: json(doc) }];
        if (mocks !== undefined && mocks !== null) {
          files.push({ path: located.mocksPath, content: json(mocks) });
        }
        if (tests !== undefined && tests !== null) {
          files.push({ path: located.testsPath, content: json(tests) });
        }
        try {
          const revision = ws.apply({
            expectedRevision,
            entryPath: located.entryPath,
            files,
            deletePaths: [],
          });
          return { ok: true, revision, errors };
        } catch (err) {
          if (err instanceof McpToolError && err.code === "CONFLICT") {
            return { ok: false, reason: "conflict", message: CONFLICT_MESSAGE };
          }
          throw err;
        }
      },
    ),
  );

  server.registerTool(
    "flow_run_tests",
    {
      title: "Run the flow tests",
      description:
        "Run the scenarios in voicethere.flow.tests.json against the saved flow with its mocks. realHttp sends http nodes to the network.",
      inputSchema: {
        filter: z.string().max(200).optional(),
        realHttp: z.boolean().optional(),
      },
      outputSchema: {
        results: z.array(
          z.object({
            name: z.string(),
            passed: z.boolean(),
            failures: z.array(z.string()),
          }),
        ),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    wrap(
      ctx,
      async ({
        filter,
        realHttp: useReal,
      }: {
        filter?: string;
        realHttp?: boolean;
      }) => {
        const located = requireFlow(ctx);
        const flow = readJson(ctx, located.flowPath);
        if (flow.state !== "ok") {
          throw new McpToolError(
            "INVALID",
            "voicethere.flow.json is missing or not valid JSON.",
          );
        }
        const tests = readJson(ctx, located.testsPath);
        if (tests.state !== "ok") {
          throw new McpToolError(
            "NOT_FOUND",
            "voicethere.flow.tests.json is missing or not valid JSON.",
          );
        }
        const checked = validateTestsFile(tests.value);
        if (!checked.ok) {
          throw new McpToolError(
            "INVALID",
            `TESTS_INVALID: ${checked.errors[0] ?? ""}`,
          );
        }
        const mocks = readJson(ctx, located.mocksPath);
        if (mocks.state === "invalid") {
          throw new McpToolError(
            "INVALID",
            "voicethere.flow.mocks.json is not valid JSON.",
          );
        }
        const results = await runFlowTests(checked.file, flow.value, {
          ...(mocks.state === "ok" ? { mocks: mocks.value as FlowMocks } : {}),
          ...(filter !== undefined ? { filter } : {}),
          ...(useReal ? { http: realHttp() } : {}),
        });
        return {
          results: results.map((r) => ({
            name: r.name,
            passed: r.ok,
            failures: r.failures,
          })),
        };
      },
    ),
  );

  server.registerTool(
    "flow_sim_start",
    {
      title: "Start a simulator session",
      description:
        "Start the flow in the simulator (mocks by default; useMocks false sends http nodes to the network). At most 4 live sessions; the oldest is stopped. An idle session stops after 10 minutes. Without doc the saved flow is used.",
      inputSchema: {
        doc: z.unknown().optional(),
        useMocks: z.boolean().optional(),
        mocks: z.unknown().optional(),
        cases: z.record(z.string(), z.string()).optional(),
        vars: z.record(z.string(), z.unknown()).optional(),
      },
      outputSchema: {
        simId: z.string(),
        turn: turnShape,
        trace: z.array(z.unknown()),
        traceTruncated: z.boolean(),
      },
      annotations: { openWorldHint: true },
    },
    wrap(
      ctx,
      async (args: {
        doc?: unknown;
        useMocks?: boolean;
        mocks?: unknown;
        cases?: Record<string, string>;
        vars?: Record<string, unknown>;
      }) => {
        const located = requireFlow(ctx);
        let doc = args.doc;
        if (doc === undefined) {
          const flow = readJson(ctx, located.flowPath);
          if (flow.state !== "ok") {
            throw new McpToolError(
              "INVALID",
              "voicethere.flow.json is missing or not valid JSON.",
            );
          }
          doc = flow.value;
        }
        const useMocks = args.useMocks !== false;
        let mocks: FlowMocks | undefined;
        if (useMocks) {
          if (args.mocks !== undefined) {
            mocks = args.mocks as FlowMocks;
          } else {
            const m = readJson(ctx, located.mocksPath);
            if (m.state === "invalid") {
              throw new McpToolError(
                "INVALID",
                "voicethere.flow.mocks.json is not valid JSON.",
              );
            }
            if (m.state === "ok") mocks = m.value as FlowMocks;
          }
        }
        const run = createFlowTestRun(doc, {
          ...(mocks ? { mocks } : {}),
          ...(args.cases ? { cases: args.cases } : {}),
          ...(args.vars ? { vars: args.vars } : {}),
          ...(useMocks ? {} : { http: realHttp() }),
        });
        const simId = randomUUID();
        sims.set(simId, { run, timer: armTimer(simId) });
        while (sims.size > MAX_LIVE_SIMS) {
          const oldest = sims.keys().next().value;
          if (oldest === undefined) break;
          stopSim(oldest);
        }
        try {
          const turn = await run.start();
          return { simId, turn, ...traceOut(run) };
        } catch (err) {
          stopSim(simId);
          throw err;
        }
      },
    ),
  );

  server.registerTool(
    "flow_sim_say",
    {
      title: "Say something in the simulator",
      description:
        "Send one user message to a simulator session and return the turn.",
      inputSchema: {
        simId: z.string().min(1).max(100),
        text: z.string().max(10_000),
        language: z.string().max(35).optional(),
      },
      outputSchema: {
        turn: turnShape,
        trace: z.array(z.unknown()),
        traceTruncated: z.boolean(),
      },
    },
    wrap(
      ctx,
      async ({
        simId,
        text,
        language,
      }: {
        simId: string;
        text: string;
        language?: string;
      }) => {
        const run = touchSim(simId);
        const turn = await run.say(text, language ? { language } : {});
        return { turn, ...traceOut(run) };
      },
    ),
  );

  server.registerTool(
    "flow_sim_silence",
    {
      title: "Let the simulator wait in silence",
      description:
        "Fire the earliest pending timer (the listen no-input timer) of a simulator session.",
      inputSchema: { simId: z.string().min(1).max(100) },
      outputSchema: {
        turn: turnShape,
        trace: z.array(z.unknown()),
        traceTruncated: z.boolean(),
      },
    },
    wrap(ctx, async ({ simId }: { simId: string }) => {
      const run = touchSim(simId);
      const turn = await run.silence();
      return { turn, ...traceOut(run) };
    }),
  );

  server.registerTool(
    "flow_sim_stop",
    {
      title: "Stop a simulator session",
      description:
        "Stop a simulator session and free it. Stopping an unknown session succeeds.",
      inputSchema: { simId: z.string().min(1).max(100) },
      outputSchema: { stopped: z.boolean() },
    },
    wrap(ctx, ({ simId }: { simId: string }) => {
      const had = sims.has(simId);
      stopSim(simId);
      return { stopped: had };
    }),
  );

  server.registerTool(
    "tools_list_custom",
    {
      title: "List custom tools",
      description:
        "Names of the tools the project defines with defineTool. The names come from loading the project\'s own entry in a sandboxed child. complete is false when that load failed; then the list is empty.",
      inputSchema: {},
      outputSchema: { names: z.array(z.string()), complete: z.boolean() },
      annotations: { readOnlyHint: true },
    },
    wrap(ctx, async () => {
      const r = await scanProject(ctx);
      return { names: r.names, complete: r.complete };
    }),
  );
}
