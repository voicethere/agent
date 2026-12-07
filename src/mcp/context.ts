import type { Workspace } from "./workspace.js";

export interface McpContext {
  root: string;
  workspace: Workspace;
  transport: "stdio" | "http";
  pairingId?: string;
  /** Writes one line to stderr. Never stdout: stdio carries JSON-RPC only. */
  log(line: string): void;
}
