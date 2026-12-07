import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

const DIST = resolve(__dirname, "../../dist");
const ENTRIES = ["index.js", "runner.js", "flow/index.js"].map((e) =>
  join(DIST, e),
);

const SPEC =
  /(?:from\s*|import\s*\(\s*|import\s+|export\s+\*\s+from\s*)["']([^"']+)["']/g;

function graph(): { files: Set<string>; bare: Set<string> } {
  const files = new Set<string>();
  const bare = new Set<string>();
  const queue = [...ENTRIES];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (files.has(file) || !existsSync(file)) continue;
    files.add(file);
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(SPEC)) {
      const spec = m[1]!;
      if (spec.startsWith(".")) {
        let target = resolve(dirname(file), spec);
        if (!/\.[cm]?js$/.test(target)) target = join(target, "index.js");
        queue.push(target);
      } else if (!spec.startsWith("node:")) {
        bare.add(spec);
      }
    }
  }
  return { files, bare };
}

describe("the MCP server stays out of the runtime entry points", () => {
  it("is not reachable from the root, runner or flow entry", () => {
    const { files, bare } = graph();
    expect(files.size).toBeGreaterThan(3);
    const mcpFiles = [...files].filter((f) => f.includes(`${sep}mcp${sep}`));
    // The client-side tool source lives under llm/mcp; src/mcp is the server.
    const serverFiles = mcpFiles.filter(
      (f) => !f.includes(`${sep}llm${sep}mcp${sep}`),
    );
    expect(serverFiles).toEqual([]);
    const serverImports = [...bare].filter((s) =>
      s.startsWith("@modelcontextprotocol/sdk/server"),
    );
    expect(serverImports).toEqual([]);
  });
});
