export const FLOW_FILE = "voicethere.flow.json";
export const FLOW_MOCKS_FILE = "voicethere.flow.mocks.json";
export const FLOW_TESTS_FILE = "voicethere.flow.tests.json";
export const FLOW_ENTRY_FILE = "agent.ts";

export interface LocatedFlow {
  /** Directory of the flow with a trailing slash, or "" at the project root. */
  dir: string;
  flowPath: string;
  mocksPath: string;
  testsPath: string;
  entryPath: string;
}

function dirOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash + 1);
}

/**
 * Finds the flow the agent runs: `voicethere.flow.json` at the root or one directory down,
 * sorted by path; the first whose sibling `agent.ts` mentions the file wins.
 */
export function locateFlowFiles(
  files: readonly { path: string; content: string }[],
): LocatedFlow | null {
  const byPath = new Map(files.map((f) => [f.path, f.content]));
  const candidates = files
    .map((f) => f.path)
    .filter((p) => p === FLOW_FILE || p.endsWith(`/${FLOW_FILE}`))
    .sort((a, b) => a.localeCompare(b));
  for (const flowPath of candidates) {
    const dir = dirOf(flowPath);
    const entryPath = `${dir}${FLOW_ENTRY_FILE}`;
    const entry = byPath.get(entryPath);
    if (entry !== undefined && entry.includes(FLOW_FILE)) {
      return {
        dir,
        flowPath,
        mocksPath: `${dir}${FLOW_MOCKS_FILE}`,
        testsPath: `${dir}${FLOW_TESTS_FILE}`,
        entryPath,
      };
    }
  }
  return null;
}
