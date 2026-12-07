import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { existsSync, rmSync, statSync } from "node:fs";
import { buildAgentBundle } from "../../build-bundle.js";
import type { McpContext } from "../context.js";
import { McpToolError } from "../errors.js";
import { statInputs, type ToolNamesInput } from "../load-tool-names.js";

/** Bound of one project build (esbuild). One timer, one phase. */
export const BUILD_TIMEOUT_MS = 60_000;
export const BUILD_DIR_REL = ".voicethere/build";

export interface BuildIssue {
  file: string;
  line: number;
  message: string;
}

export class BuildFailedError extends McpToolError {
  readonly issues: BuildIssue[];
  constructor(message: string, issues: BuildIssue[]) {
    super("BUILD_FAILED", message);
    this.issues = issues;
  }
}

interface Cached {
  revision: number;
  entryPath: string;
  bundlePath: string;
  inputs: ToolNamesInput[];
}

const cache = new Map<string, Cached>();

/** True when every input of the bundle still has the stat seen at build time. */
function inputsUnchanged(inputs: ToolNamesInput[]): boolean {
  for (const i of inputs) {
    try {
      const st = statSync(i.abs);
      if (st.mtimeMs !== i.mtimeMs || st.size !== i.size) return false;
    } catch {
      return false;
    }
  }
  return true;
}

function issuesOf(err: unknown): BuildIssue[] {
  const errors = (err as { errors?: unknown }).errors;
  if (!Array.isArray(errors)) return [];
  return errors.slice(0, 20).map((e) => {
    const m = e as {
      text?: string;
      location?: { file?: string; line?: number } | null;
    };
    return {
      file: m.location?.file ?? "",
      line: m.location?.line ?? 0,
      message: String(m.text ?? "Build error").slice(0, 500),
    };
  });
}

/**
 * Bundles the project's entry into `.voicethere/build/agent.js`. The result is cached by
 * workspace revision. Esbuild errors become `BUILD_FAILED` with `[{file, line, message}]`.
 */
export async function buildProject(
  ctx: McpContext,
  entryPath: string,
): Promise<{ bundlePath: string; cached: boolean }> {
  const revision = ctx.workspace.revision();
  const hit = cache.get(ctx.root);
  if (
    hit &&
    hit.revision === revision &&
    hit.entryPath === entryPath &&
    existsSync(hit.bundlePath) &&
    inputsUnchanged(hit.inputs)
  ) {
    return { bundlePath: hit.bundlePath, cached: true };
  }
  // One outfile per build: a timed-out esbuild still running cannot overwrite the next bundle.
  const bundleRel = `${BUILD_DIR_REL}/agent-${randomBytes(6).toString("hex")}.js`;
  const bundlePath = join(ctx.root, bundleRel);
  const start = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(new McpToolError("BUILD_TIMEOUT", "The agent build timed out.")),
      ctx.buildTimeoutMs ?? BUILD_TIMEOUT_MS,
    );
  });
  let metaKeys: string[] = [];
  try {
    const done = await Promise.race([
      buildAgentBundle({
        entry: entryPath,
        outfile: bundleRel,
        cwd: ctx.root,
        metafile: true,
        allowMissingOptionalPeers: true,
      }),
      timeout,
    ]);
    metaKeys = Object.keys(done.metafile?.inputs ?? {});
  } catch (err) {
    rmSync(bundlePath, { force: true });
    ctx.log(`[mcp] build failed waitedMs=${Date.now() - start}`);
    if (err instanceof McpToolError) throw err;
    const issues = issuesOf(err);
    throw new BuildFailedError(
      issues.length > 0
        ? `The build failed with ${issues.length} error(s).`
        : "The build failed.",
      issues,
    );
  } finally {
    clearTimeout(timer);
  }
  ctx.log(`[mcp] build ok waitedMs=${Date.now() - start}`);
  // An input changed after the build started may not be what was bundled: do not cache.
  const inputs = statInputs(ctx.root, metaKeys, "");
  const previous = cache.get(ctx.root);
  if (previous && previous.bundlePath !== bundlePath) {
    rmSync(previous.bundlePath, { force: true });
  }
  if (inputs !== null && !inputs.some((i) => i.mtimeMs >= start - 1000)) {
    cache.set(ctx.root, { revision, entryPath, bundlePath, inputs });
  } else {
    cache.delete(ctx.root);
  }
  return { bundlePath, cached: false };
}

/** Removes the current bundle of a project (the session that used it has ended). */
export function removeBuiltBundle(root: string): void {
  const hit = cache.get(root);
  if (hit) rmSync(hit.bundlePath, { force: true });
  cache.delete(root);
}
