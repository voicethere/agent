import { realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import {
  TOOL_NAMES_LOAD_TIMEOUT_MS,
  runChild,
  type RunChildOptions,
  wrapperSource,
} from "./tool-names-core.js";

export type BundleToolNamesFailReason = "timeout" | "load_failed" | "no_tools";

export type BundleToolNames =
  { names: string[] } | { names: null; reason: BundleToolNamesFailReason };

export interface ReadBundleToolNamesOptions {
  /** Bound of the run of the bundle. Defaults to `TOOL_NAMES_LOAD_TIMEOUT_MS`. */
  timeoutMs?: number;
  /** Base for a relative `bundlePath`. Defaults to `process.cwd()`. */
  cwd?: string;
  /** Receives one line (never child output) on a failed read. Defaults to `console.error`. */
  log?: (line: string) => void;
}

/**
 * Reads the names of the custom tools of an already built agent bundle by running it in
 * the sandboxed child of the local MCP server, behind the same capture hook
 * (`Symbol.for("voicethere.flowToolCapture")`). The child is killed on timeout and gone
 * before the promise settles. It never throws: a failure is `names: null` plus a reason,
 * and one log line with `waitedMs`.
 */
export function readBundleToolNames(
  bundlePath: string,
  opts: ReadBundleToolNamesOptions = {},
): Promise<BundleToolNames> {
  return readBundleToolNamesWith(bundlePath, opts);
}

/** Internal: `readBundleToolNames` with test seams. Not part of the package API. */
export async function readBundleToolNamesWith(
  bundlePath: string,
  opts: ReadBundleToolNamesOptions = {},
  internal: { forkFn?: RunChildOptions["forkFn"] } = {},
): Promise<BundleToolNames> {
  const start = Date.now();
  const timeoutMs = opts.timeoutMs ?? TOOL_NAMES_LOAD_TIMEOUT_MS;
  const log = opts.log ?? ((line: string) => console.error(line));
  let bundleAbs = resolve(opts.cwd ?? process.cwd(), bundlePath);
  const id = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  // Next to the bundle: the sandbox may read that directory.
  let wrapperPath: string | undefined;
  const failed = (
    reason: BundleToolNamesFailReason,
    message: string,
  ): BundleToolNames => {
    log(
      `[bundle-tool-names] ${reason} waitedMs=${Date.now() - start}: ${message}`,
    );
    return { names: null, reason };
  };
  try {
    // The sandbox reads real paths only (a symlinked tmp dir would be denied).
    bundleAbs = realpathSync(bundleAbs);
    wrapperPath = join(dirname(bundleAbs), `tool-names-${id}.mjs`);
    writeFileSync(wrapperPath, wrapperSource(bundleAbs));
    const result = await runChild(wrapperPath, Math.max(1, timeoutMs), {
      // The bundle is customer code: its warnings and stdout never reach our logs.
      printNodeWarnings: false,
      ignoreStdout: true,
      // Reading names needs no network: the capture hook stops the agent at createFlowAgent.
      allowNet: false,
      forkFn: internal.forkFn,
    });
    if (!result.complete) {
      return failed(
        result.reason ?? "load_failed",
        result.error ?? "The agent entry failed to load.",
      );
    }
    if (result.names.length === 0) {
      return failed("no_tools", "The agent registered no tools.");
    }
    return { names: result.names };
  } catch {
    return failed("load_failed", "Loading the tool names failed.");
  } finally {
    if (wrapperPath !== undefined) rmSync(wrapperPath, { force: true });
  }
}
