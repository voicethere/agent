import { createInterface } from "node:readline";
import type { Readable } from "node:stream";

/** Control characters in a signed label must not reach the user's terminal. */
export function cleanLabel(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, "?");
}

export function formatCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

export interface PairingSummary {
  origin: string;
  userEmail: string;
  projectId: string;
  createdAt: number;
  expiresAt: number;
}

export interface Terminal {
  /** One line to stderr (stdout is reserved for JSON-RPC on stdio). */
  print(line: string): void;
  /** One JSON event line to stderr (`--pairing-output json`). */
  event(obj: Record<string, unknown>): void;
}

export function createTerminal(
  write: (text: string) => void,
  jsonEvents: boolean,
): Terminal {
  return {
    print: (line) => write(`${line}\n`),
    event: (obj) => {
      if (jsonEvents) write(`${JSON.stringify(obj)}\n`);
    },
  };
}

export function printBanner(
  t: Terminal,
  info: { dir: string; kind: string; port: number },
): void {
  t.print(`VoiceThere local MCP server for ${info.dir} (${info.kind})`);
  t.print(`Listening on http://127.0.0.1:${info.port}`);
  t.print(
    `In the dashboard: open your project → Flow → Connect local project, enter port ${info.port}, sign in there; once the dashboard's signed request is verified, type the code shown here.`,
  );
  t.print("Commands: pairings, revoke");
}

/** Reads `pairings` and `revoke` from stdin. EOF is not an error. */
export function attachCommands(
  stdin: Readable,
  t: Terminal,
  handlers: { pairings(): PairingSummary[]; revoke(): void },
): () => void {
  const rl = createInterface({ input: stdin });
  rl.on("line", (raw) => {
    const cmd = raw.trim().toLowerCase();
    if (cmd === "pairings") {
      const list = handlers.pairings();
      if (list.length === 0) t.print("No active pairings");
      for (const p of list) {
        t.print(
          `${cleanLabel(p.origin)} ${cleanLabel(p.userEmail)} project ${cleanLabel(p.projectId)} created ${new Date(p.createdAt).toISOString()} expires ${new Date(p.expiresAt).toISOString()}`,
        );
      }
    } else if (cmd === "revoke") {
      handlers.revoke();
      t.print("Revoked all pairings");
    }
  });
  return () => rl.close();
}
