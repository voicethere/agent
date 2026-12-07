/**
 * Fork a customer agent bundle the same way the agent runner does (IPC + sandbox).
 *
 * Keep behavior aligned with runner `src/child/starter.ts`.
 */

import { fork, type ChildProcess } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  ALLOWED_CHILD_ENV_KEYS,
  type ChildToParentMessage,
  type ParentToChildMessage,
} from "../protocol.js";
import { buildChildExecArgv } from "./sandbox.js";

const SANDBOX_DIR = dirname(fileURLToPath(import.meta.url));
const LOADER_ENTRY = join(SANDBOX_DIR, "loader-entry.js");
const WARNING_FORWARDER = join(SANDBOX_DIR, "warning-forwarder.cjs");

/** Print a forwarded child warning the way Node prints it on stderr. */
function formatNodeWarning(
  pid: number,
  warning: { name: string; code?: string; message: string },
): string {
  const code = warning.code ? `[${warning.code}] ` : "";
  return `(node:${pid}) ${code}${warning.name}: ${warning.message}\n`;
}

export interface StartSandboxedChildOptions {
  sessionId: string;
  /** Absolute path to customer bundle. If omitted, uses `defaultBundlePath`. */
  bundlePath?: string;
  /** Optional fallback bundle when `bundlePath` is not provided. */
  defaultBundlePath?: string;
  projectId?: string;
  buildId?: string;
  allowlistedEnv?: Record<string, string>;
  onStderr?: (message: string, childPid: number) => void;
  /**
   * Print the child's `node_warning` messages to this process's stderr (default true).
   * Callers that run customer code on a server turn it off: the text is the customer's.
   */
  printNodeWarnings?: boolean;
  /** Discard the child's stdout: it is customer output and nothing reads it. */
  ignoreStdout?: boolean;
  /**
   * Grant the child outbound network (`--allow-net`). Defaults to true; a caller that
   * needs no network passes false and the child starts under `--permission` without it.
   */
  allowNet?: boolean;
  /**
   * The child closes its IPC channel after `session_end` and exits by itself. For a
   * host that runs one session per child (local MCP); the cloud runner leaves it off.
   */
  exitAfterSessionEnd?: boolean;
  /** Replaces `child_process.fork`; for tests that need a failing spawn. */
  forkFn?: typeof fork;
}

export interface SandboxedChild {
  pid: number;
  bundlePath: string;
  execArgv: string[];
  send(message: ParentToChildMessage): boolean;
  kill(signal?: NodeJS.Signals): void;
  onMessage(handler: (message: ChildToParentMessage) => void): () => void;
  onExit(
    handler: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): () => void;
  /** The child could not be spawned or killed, or its IPC failed. Carries no detail. */
  onError(handler: () => void): () => void;
}

export function resolveBundlePath(
  bundlePath?: string,
  defaultBundlePath?: string,
): string {
  const raw = bundlePath?.trim() || defaultBundlePath?.trim();
  if (!raw) {
    throw new Error("Bundle path is required");
  }
  const resolved = resolve(raw);
  if (!existsSync(resolved)) {
    throw new Error(`Bundle not found: ${resolved}`);
  }
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

export function startSandboxedChild(
  options: StartSandboxedChildOptions,
): SandboxedChild {
  const bundlePath = resolveBundlePath(
    options.bundlePath,
    options.defaultBundlePath,
  );
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: "production",
    __CHILD_BUNDLE_PATH__: bundlePath,
  };

  if (options.exitAfterSessionEnd) {
    env.VOICETHERE_EXIT_AFTER_SESSION_END = "1";
  }

  for (const key of ALLOWED_CHILD_ENV_KEYS) {
    if (key === "SESSION_ID") env[key] = options.sessionId;
    if (key === "PROJECT_ID" && options.projectId) env[key] = options.projectId;
    if (key === "BUILD_ID" && options.buildId) env[key] = options.buildId;
  }

  for (const [key, value] of Object.entries(options.allowlistedEnv ?? {})) {
    if (
      (ALLOWED_CHILD_ENV_KEYS as readonly string[]).includes(key) ||
      key.startsWith("AGENT_")
    ) {
      env[key] = value;
    }
  }

  const execArgv = buildChildExecArgv({
    loaderDir: SANDBOX_DIR,
    bundlePath,
    warningForwarderPath: WARNING_FORWARDER,
    allowInternet: options.allowNet !== false,
  });

  const child: ChildProcess = (options.forkFn ?? fork)(LOADER_ENTRY, [], {
    env,
    stdio: ["ignore", options.ignoreStdout ? "ignore" : "pipe", "pipe", "ipc"],
    execArgv,
    // Preserve real Buffer / TypedArray for send_binary_to_client IPC.
    serialization: "advanced",
  });

  child.stderr?.on("data", (chunk) => {
    const message = String(chunk).trim();
    if (message) options.onStderr?.(message, child.pid ?? -1);
  });

  const errorHandlers = new Set<() => void>();
  // Without a listener a failed fork (EAGAIN, ENOMEM) would be an uncaught exception.
  let exitDelivered = false;
  const deliverExit = (
    code: number | null,
    signal: NodeJS.Signals | null,
  ): void => {
    if (exitDelivered) return;
    exitDelivered = true;
    for (const handler of exitHandlers) handler(code, signal);
  };
  child.on("error", () => {
    for (const handler of errorHandlers) handler();
    // A failed spawn never emits 'exit': report it as one so callers waiting on exit end.
    if (child.pid === undefined) deliverExit(null, null);
  });

  const messageHandlers = new Set<(message: ChildToParentMessage) => void>();
  const exitHandlers = new Set<
    (code: number | null, signal: NodeJS.Signals | null) => void
  >();

  child.on("message", (message: unknown) => {
    if (!message || typeof message !== "object") return;
    const payload = message as ChildToParentMessage;
    if (payload.type === "node_warning") {
      // Local dev: show warnings in the developer's terminal.
      if (options.printNodeWarnings !== false)
        process.stderr.write(formatNodeWarning(child.pid ?? -1, payload));
    }
    for (const handler of messageHandlers) {
      handler(payload);
    }
  });

  child.on("exit", (code, signal) => deliverExit(code, signal));

  return {
    pid: child.pid ?? -1,
    bundlePath,
    execArgv: [...execArgv],
    send(message: ParentToChildMessage) {
      if (!child.connected) return false;
      return child.send(message);
    },
    kill(signal: NodeJS.Signals = "SIGTERM") {
      child.kill(signal);
    },
    onMessage(handler) {
      messageHandlers.add(handler);
      return () => messageHandlers.delete(handler);
    },
    onError(handler) {
      errorHandlers.add(handler);
      return () => errorHandlers.delete(handler);
    },
    onExit(handler) {
      exitHandlers.add(handler);
      return () => exitHandlers.delete(handler);
    },
  };
}
