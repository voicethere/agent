import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { scanCustomToolNames } from "../../src/mcp/custom-tool-names.js";

const file = (content: string, p = "tools.ts") => [{ path: p, content }];

describe("scanCustomToolNames", () => {
  it("reads the airline-support template's four tools, but not complete (its `CustomTool[]` annotation)", () => {
    const content = readFileSync(
      join(__dirname, "../../templates/airline-support/tools.ts"),
      "utf8",
    );
    expect(scanCustomToolNames(file(content))).toEqual({
      names: [
        "bag_status",
        "lookup_booking",
        "rebook_options",
        "refund_eligibility",
      ],
      // The template annotates `tools: CustomTool[]`. A `CustomTool` mention outside an
      // import may hide a tool built without defineTool, so the scan stays unsure.
      complete: false,
    });
  });

  it("the same four tools without the CustomTool annotation are complete", () => {
    const content = readFileSync(
      join(__dirname, "../../templates/airline-support/tools.ts"),
      "utf8",
    )
      .replace(
        "import { defineTool, type CustomTool }",
        "import { defineTool }",
      )
      .replace("tools: CustomTool[]", "tools");
    expect(scanCustomToolNames(file(content))).toEqual({
      names: [
        "bag_status",
        "lookup_booking",
        "rebook_options",
        "refund_eligibility",
      ],
      complete: true,
    });
  });

  it("a variable name makes the scan incomplete", () => {
    expect(scanCustomToolNames(file("defineTool({ name: someVar })"))).toEqual({
      names: [],
      complete: false,
    });
  });

  it("a template literal with ${} makes the scan incomplete", () => {
    const r = scanCustomToolNames(file("defineTool({ name: `a_${x}` })"));
    expect(r).toEqual({ names: [], complete: false });
  });

  it("a plain template literal and single quotes are literals", () => {
    const src = "defineTool({ name: `a_b` });\ndefineTool({ name: 'c_d' });";
    expect(scanCustomToolNames(file(src))).toEqual({
      names: ["a_b", "c_d"],
      complete: true,
    });
  });

  it("ignores defineTool in comments and strings", () => {
    const src = `// defineTool(\n/* defineTool({ name: x }) */\nconst s = "defineTool(";`;
    expect(scanCustomToolNames(file(src))).toEqual({
      names: [],
      complete: true,
    });
  });

  it("no defineTool at all is complete with no names", () => {
    expect(scanCustomToolNames(file("export const a = 1;"))).toEqual({
      names: [],
      complete: true,
    });
  });

  it("an import of defineTool is not a call", () => {
    const src = `import { defineTool } from "@voicethere/agent";`;
    expect(scanCustomToolNames(file(src))).toEqual({
      names: [],
      complete: true,
    });
  });

  it("handles generics with arrow types, nested objects and de-duplicates", () => {
    const src = `
      defineTool<{ cb: (x: number) => void }>({
        description: "x",
        schema: { name: "inner" },
        name: "outer",
      });
      defineTool({ name: "outer" });
    `;
    expect(scanCustomToolNames(file(src))).toEqual({
      names: ["outer"],
      complete: true,
    });
  });

  it("skips non-source files and node_modules", () => {
    const src = `defineTool({ name: "x" })`;
    expect(
      scanCustomToolNames([
        { path: "README.md", content: src },
        { path: "node_modules/p/index.js", content: src },
        { path: "a.mjs", content: src },
      ]),
    ).toEqual({ names: ["x"], complete: true });
  });

  it("a concatenated name is incomplete", () => {
    const r = scanCustomToolNames(file(`defineTool({ name: "a" + b })`));
    expect(r.complete).toBe(false);
  });

  it("a member call vt.defineTool counts", () => {
    expect(scanCustomToolNames(file(`vt.defineTool({ name: "x" })`))).toEqual({
      names: ["x"],
      complete: true,
    });
  });

  it("an aliased defineTool import makes the scan incomplete", () => {
    const src = `import { defineTool as dt } from "@voicethere/agent";\ndt({ name: "x" });`;
    expect(scanCustomToolNames(file(src)).complete).toBe(false);
  });

  it("a quote inside a regex literal makes the scan incomplete", () => {
    const r = scanCustomToolNames(file(`/"/;\ndefineTool({ name: "ok" })`));
    expect(r.complete).toBe(false);
  });

  it("a plain-object tool makes the scan incomplete", () => {
    const src = `const t = { name: "x", description: "d", inputSchema: {}, handler: async () => ({}) };`;
    expect(scanCustomToolNames(file(src)).complete).toBe(false);
    const method = `const t = { name: "x", async handler(a) { return ""; } };`;
    expect(scanCustomToolNames(file(method)).complete).toBe(false);
  });

  it("a CustomTool-typed value makes the scan incomplete", () => {
    const src = `import type { CustomTool } from "@voicethere/agent";\nconst t: CustomTool[] = make();`;
    expect(scanCustomToolNames(file(src)).complete).toBe(false);
    const cast = `export const tools = [{ name: "x" }] as CustomTool[];`;
    expect(scanCustomToolNames(file(cast)).complete).toBe(false);
    const onlyImport = `import type { CustomTool } from "@voicethere/agent";`;
    expect(scanCustomToolNames(file(onlyImport)).complete).toBe(true);
  });

  it("a member call on a namespace import counts, with whitespace before the call", () => {
    const src = `import * as vt from "@voicethere/agent";\nvt.defineTool<{ a: 1 }> ({ name: "m" });`;
    expect(scanCustomToolNames(file(src))).toEqual({
      names: ["m"],
      complete: true,
    });
  });

  it("a quote inside a regex literal in another statement makes the scan incomplete", () => {
    expect(
      scanCustomToolNames(file(`const r = /'/;\ndefineTool({ name: "ok" })`))
        .complete,
    ).toBe(false);
  });

  it("an aliased import with several specifiers is incomplete", () => {
    const src = `import { other, defineTool as make } from "@voicethere/agent";`;
    expect(scanCustomToolNames(file(src)).complete).toBe(false);
  });

  it("a handler mentioned only in a comment or string does not make the scan incomplete", () => {
    const src = `// handler: x\nconst s = "handler: y";\ndefineTool({ name: "a", handler: async () => "" });`;
    expect(scanCustomToolNames(file(src))).toEqual({
      names: ["a"],
      complete: true,
    });
  });

  it("an unreadable file in the list does not hide an incomplete one", () => {
    const r = scanCustomToolNames([
      ...file(`defineTool({ name: "a", handler: () => "" })`, "a.ts"),
      ...file(`const t: CustomTool = make();`, "b.ts"),
    ]);
    expect(r).toEqual({ names: ["a"], complete: false });
  });
});
