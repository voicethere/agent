import { mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildAgentBundle } from "../build-bundle.js";
import {
  BUILD_TIMEOUT_MESSAGE,
  TOOL_NAMES_LOAD_TIMEOUT_MS,
  TimeoutError,
  fail,
  runChild,
  withTimeout,
  wrapperSource,
  type ToolNamesInput,
  type ToolNamesResult,
} from "../build/tool-names-core.js";
import type { McpContext } from "./context.js";

export { TOOL_NAMES_LOAD_TIMEOUT_MS };
export type { ToolNamesInput, ToolNamesResult };

export interface LoadToolNamesOptions {
  /** The flow entry (`agent.ts`), relative to the project root. */
  entryPath: string;
  timeoutMs?: number;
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
      allowMissingOptionalPeers: true,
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
      // The failure reason is for readBundleToolNames; the MCP result stays as it was.
      const { reason: _reason, ...plain } = result;
      return plain;
    }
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
