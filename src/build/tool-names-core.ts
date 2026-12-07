import {
  startSandboxedChild,
  type StartSandboxedChildOptions,
} from "../sandbox/start-child.js";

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

const MESSAGE_TYPE = "vt_tool_names";
const MAX_NAMES = 500;
const MAX_NAME_LENGTH = 200;
/** Exit codes of the wrapper when nothing was captured. */
const EXIT_NOT_CAPTURED = 3;

/** Why a load did not yield names. Only set on a failed run of the child. */
export type ToolNamesFailReason = "timeout" | "load_failed" | "no_tools";

export interface ChildToolNamesResult extends ToolNamesResult {
  reason?: ToolNamesFailReason;
}

export const fail = (
  error: string,
  reason?: ToolNamesFailReason,
): ChildToolNamesResult => ({
  names: [],
  complete: false,
  error: error.slice(0, 200),
  ...(reason === undefined ? {} : { reason }),
});

export const BUILD_TIMEOUT_MESSAGE = "Building the agent entry timed out.";
export const RUN_TIMEOUT_MESSAGE = "Running the agent entry timed out.";

export class TimeoutError extends Error {}

export function wrapperSource(entryAbs: string): string {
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

export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const t = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError()), ms);
  });
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
}

function parseNames(message: unknown): ChildToolNamesResult {
  const names = (message as { names?: unknown }).names;
  if (
    !Array.isArray(names) ||
    names.length > MAX_NAMES ||
    !names.every(
      (n) =>
        typeof n === "string" && n.length > 0 && n.length <= MAX_NAME_LENGTH,
    )
  ) {
    return fail(
      "The agent reported its tools in an unexpected shape.",
      "load_failed",
    );
  }
  return { names: [...new Set(names as string[])].sort(), complete: true };
}

export interface RunChildOptions {
  /** Print the bundle's own Node warnings to our stderr (default true). */
  printNodeWarnings?: boolean;
  /** Discard the child's stdout: it is customer output and nothing reads it. */
  ignoreStdout?: boolean;
  /** Grant the child outbound network (default true). */
  allowNet?: boolean;
  /** Test seam: replaces `child_process.fork`. */
  forkFn?: StartSandboxedChildOptions["forkFn"];
}

export function runChild(
  bundlePath: string,
  timeoutMs: number,
  opts: RunChildOptions = {},
): Promise<ChildToolNamesResult> {
  return new Promise((resolve) => {
    let settled = false;
    let message: unknown;
    const finish = (result: ChildToolNamesResult): void => {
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
      printNodeWarnings: opts.printNodeWarnings,
      ignoreStdout: opts.ignoreStdout,
      allowNet: opts.allowNet,
      forkFn: opts.forkFn,
    });
    child.onError(() => {
      finish(fail("The agent entry could not be started.", "load_failed"));
      child.kill("SIGKILL");
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      // Resolve once the child is gone, so no process outlives the answer.
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.onMessage((m) => {
      const payload = m as unknown as { type?: unknown };
      if (payload?.type === MESSAGE_TYPE && message === undefined) message = m;
    });
    child.onExit((code) => {
      if (timedOut) return finish(fail(RUN_TIMEOUT_MESSAGE, "timeout"));
      if (message !== undefined) return finish(parseNames(message));
      finish(
        code === EXIT_NOT_CAPTURED
          ? fail(
              "The agent entry never called createFlowAgent, or its agent version has no capture hook.",
              "no_tools",
            )
          : fail("The agent entry failed to load.", "load_failed"),
      );
    });
  });
}
