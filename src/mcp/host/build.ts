import { join } from "node:path";
import { existsSync } from "node:fs";
import { buildAgentBundle } from "../../build-bundle.js";
import type { McpContext } from "../context.js";
import { McpToolError } from "../errors.js";

/** Bound of one project build (esbuild). One timer, one phase. */
export const BUILD_TIMEOUT_MS = 60_000;
export const BUNDLE_REL = ".voicethere/build/agent.js";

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
}

const cache = new Map<string, Cached>();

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
    existsSync(hit.bundlePath)
  ) {
    return { bundlePath: hit.bundlePath, cached: true };
  }
  const bundlePath = join(ctx.root, BUNDLE_REL);
  const start = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new McpToolError("BUILD_FAILED", "The build timed out.")),
      BUILD_TIMEOUT_MS,
    );
  });
  try {
    await Promise.race([
      buildAgentBundle({
        entry: entryPath,
        outfile: BUNDLE_REL,
        cwd: ctx.root,
      }),
      timeout,
    ]);
  } catch (err) {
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
  cache.set(ctx.root, { revision, entryPath, bundlePath });
  return { bundlePath, cached: false };
}
