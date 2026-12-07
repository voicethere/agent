import { mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildAgentBundle } from "../build-bundle.js";
import { startSandboxedChild } from "../sandbox/start-child.js";
import type { McpContext } from "./context.js";

/** Bound of one tool-name load: the bundle step plus a run of the project's entry. */
export const TOOL_NAMES_LOAD_TIMEOUT_MS = 30_000;

export interface ToolNamesInput {
  abs: string;
  mtimeMs: number;
  size: number;
}

export interface ToolNamesResult {
  names: string[];
  complete: boolean;
  /**
   * Files the bundle was built from, with the stat seen at load time. Absent when a
   * stat failed: the result is then not cacheable.
   */
  inputs?: ToolNamesInput[];
  /** A short message of ours. Never child output or environment. */
  error?: string;
}

export interface LoadToolNamesOptions {
  /** The flow entry (`agent.ts`), relative to the project root. */
  entryPath: string;
  timeoutMs?: number;
}

const MESSAGE_TYPE = "vt_tool_names";
const MAX_NAMES = 500;
const MAX_NAME_LENGTH = 200;
/** Exit codes of the wrapper when nothing was captured. */
const EXIT_NOT_CAPTURED = 3;

const fail = (error: string): ToolNamesResult => ({
  names: [],
  complete: false,
  error: error.slice(0, 200),
});

const BUILD_TIMEOUT_MESSAGE = "Building the agent entry timed out.";
const RUN_TIMEOUT_MESSAGE = "Running the agent entry timed out.";

class TimeoutError extends Error {}

function wrapperSource(entryAbs: string): string {
  return `const KEY = Symbol.for("voicethere.flowToolCapture");
let captured = false;
function done() {
  process.exit(0);
}
globalThis[KEY] = (names) => {
  captured = true;
  // Only the names leave this process, as one IPC message.
  process.send({ type: ${JSON.stringify(MESSAGE_TYPE)}, names }, done);
  setTimeout(done, 2000).unref();
};
process.on("uncaughtException", () => {
  if (!captured) process.exit(2);
});
process.on("unhandledRejection", () => {
  if (!captured) process.exit(2);
});
try {
  await import(${JSON.stringify(entryAbs)});
} catch {
  if (!captured) process.exit(2);
}
if (!captured) process.exit(${EXIT_NOT_CAPTURED});
`;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const t = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError()), ms);
  });
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
}

function parseNames(message: unknown): ToolNamesResult {
  const names = (message as { names?: unknown }).names;
  if (
    !Array.isArray(names) ||
    names.length > MAX_NAMES ||
    !names.every(
      (n) =>
        typeof n === "string" && n.length > 0 && n.length <= MAX_NAME_LENGTH,
    )
  ) {
    return fail("The agent reported its tools in an unexpected shape.");
  }
  return { names: [...new Set(names as string[])].sort(), complete: true };
}

function runChild(
  bundlePath: string,
  timeoutMs: number,
): Promise<ToolNamesResult> {
  return new Promise((resolve) => {
    let settled = false;
    let message: unknown;
    const finish = (result: ToolNamesResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    // The child's stderr is dropped: it can carry the project's own output.
    const child = startSandboxedChild({
      sessionId: "tool-names",
      bundlePath,
      onStderr: () => {},
    });
    const timer = setTimeout(() => {
      finish(fail(RUN_TIMEOUT_MESSAGE));
      child.kill("SIGKILL");
    }, timeoutMs);
    child.onMessage((m) => {
      const payload = m as unknown as { type?: unknown };
      if (payload?.type === MESSAGE_TYPE && message === undefined) message = m;
    });
    child.onExit((code) => {
      if (message !== undefined) return finish(parseNames(message));
      finish(
        code === EXIT_NOT_CAPTURED
          ? fail(
              "The agent entry never called createFlowAgent, or its agent version has no capture hook.",
            )
          : fail("The agent entry failed to load."),
      );
    });
  });
}

const PLUGIN_NAMESPACE = /^[\w-]+:/;

/** Stat of every real input of the bundle, or null when any stat fails. */
export function statInputs(
  root: string,
  keys: string[],
  wrapperPath: string,
): ToolNamesInput[] | null {
  const inputs: ToolNamesInput[] = [];
  for (const key of keys) {
    if (PLUGIN_NAMESPACE.test(key)) continue;
    const abs = resolve(root, key);
    if (abs === wrapperPath) continue;
    try {
      const st = statSync(abs);
      inputs.push({ abs, mtimeMs: st.mtimeMs, size: st.size });
    } catch {
      return null;
    }
  }
  return inputs;
}

/**
 * Learns the names of the project's custom tools by running its own entry in a sandboxed
 * child (the same trust as running the agent). The entry is bundled behind a wrapper that
 * installs the capture hook of `createFlowAgent`; the hook reports the names and stops the
 * entry before it starts a session. The child gets the sandbox env allowlist only: no
 * secrets, no `.env` files. It never throws: any failure is `complete: false` with a short
 * message of ours.
 */
export async function loadCustomToolNames(
  ctx: McpContext,
  opts: LoadToolNamesOptions,
): Promise<ToolNamesResult> {
  const start = Date.now();
  const timeoutMs = opts.timeoutMs ?? TOOL_NAMES_LOAD_TIMEOUT_MS;
  const buildDir = join(ctx.root, ".voicethere", "build");
  const id = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const wrapperPath = join(buildDir, `tool-names-${id}.mjs`);
  const bundlePath = join(buildDir, `tool-names-${id}.bundle.mjs`);
  const deadline = start + timeoutMs;
  let build: Promise<unknown> | undefined;
  let buildSettled = false;
  const failed = (phase: string, message: string): ToolNamesResult => {
    // Our own message only: never child output or environment.
    ctx.log(`[mcp] tool names: ${phase} failed waitedMs=${Date.now() - start}`);
    return fail(message);
  };
  try {
    mkdirSync(buildDir, { recursive: true });
    writeFileSync(wrapperPath, wrapperSource(join(ctx.root, opts.entryPath)));
    const built = buildAgentBundle({
      entry: wrapperPath,
      outfile: bundlePath,
      cwd: ctx.root,
      metafile: true,
    });
    build = built;
    void build.then(
      () => {
        buildSettled = true;
      },
      () => {
        buildSettled = true;
      },
    );
    let metafileInputs: string[] = [];
    try {
      const done = await withTimeout(built, timeoutMs);
      metafileInputs = Object.keys(done.metafile?.inputs ?? {});
    } catch (err) {
      return err instanceof TimeoutError
        ? failed("build", BUILD_TIMEOUT_MESSAGE)
        : failed("build", "The agent entry did not build.");
    }
    const result = await runChild(
      bundlePath,
      Math.max(1, deadline - Date.now()),
    );
    if (!result.complete) {
      failed("run", result.error ?? "The agent entry failed to load.");
    }
    if (!result.complete) return result;
    const inputs = statInputs(ctx.root, metafileInputs, wrapperPath);
    // An input changed after the load started may not be what was bundled: do not cache.
    if (inputs === null || inputs.some((i) => i.mtimeMs >= start - 1000)) {
      return result;
    }
    return { ...result, inputs };
  } catch {
    return failed("load", "Loading the tool names failed.");
  } finally {
    const cleanup = (): void => {
      rmSync(wrapperPath, { force: true });
      rmSync(bundlePath, { force: true });
    };
    // esbuild may still be writing after a timeout: clean up once it settles.
    if (build === undefined || buildSettled) cleanup();
    else void build.then(cleanup, cleanup);
  }
}
