import type { Workspace } from "./workspace.js";

export interface McpContext {
  root: string;
  workspace: Workspace;
  transport: "stdio" | "http";
  pairingId?: string;
  /** Writes one line to stderr. Never stdout: stdio carries JSON-RPC only. */
  log(line: string): void;
  /** Names of the `AGENT_*` secrets in the local secrets store. Absent until the store exists. */
  secretNames?(): string[];
  /** Bound of one custom tool-name load. Tests only; the default is TOOL_NAMES_LOAD_TIMEOUT_MS. */
  toolNamesTimeoutMs?: number;
<<<<<<< HEAD
  /** Bound of one project build. Tests only; the default is BUILD_TIMEOUT_MS. */
  buildTimeoutMs?: number;
  /** Bound of the agent start ack. Tests only; the default is START_ACK_TIMEOUT_MS. */
  startAckTimeoutMs?: number;
  /** Idle bound of a chat. Tests only; the default is CHAT_IDLE_TIMEOUT_MS. */
  chatIdleTimeoutMs?: number;
=======
  /** Resolved `--models-dir`; absent means the env/default location. */
  modelsDir?: string;
>>>>>>> origin/main
}
