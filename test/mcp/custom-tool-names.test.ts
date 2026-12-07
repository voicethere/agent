import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { scanCustomToolNames } from "../../src/mcp/custom-tool-names.js";

const file = (content: string, p = "tools.ts") => [{ path: p, content }];

describe("scanCustomToolNames", () => {
  it("airline-support tools.ts as shipped is complete", () => {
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
      complete: true,
    });
  });

  it("the flow-agent and llm-docs-rag tools.ts as shipped are complete", () => {
    for (const t of ["flow-agent", "llm-docs-rag"]) {
      const content = readFileSync(
        join(__dirname, `../../templates/${t}/tools.ts`),
        "utf8",
      );
      expect(scanCustomToolNames(file(content))).toEqual({
        names: [],
        complete: true,
      });
    }
  });

  it("CustomTool[] array with a spread is incomplete", () => {
    const src = `const tools: CustomTool[] = [...base, a]`;
    expect(scanCustomToolNames(file(src)).complete).toBe(false);
  });

  it("CustomTool[] array with an object literal is incomplete", () => {
    const src = `const tools: CustomTool[] = [{ name: "x", description: "d", inputSchema: {}, run: 1 }]`;
    expect(scanCustomToolNames(file(src)).complete).toBe(false);
  });

  it("CustomTool[] array with a non-defineTool identifier is incomplete", () => {
    const src = `const x = make(); const tools: CustomTool[] = [x]`;
    expect(scanCustomToolNames(file(src)).complete).toBe(false);
  });

  it("CustomTool[] array with another call or a member access is incomplete", () => {
    expect(
      scanCustomToolNames(file(`const tools: CustomTool[] = [make()]`))
        .complete,
    ).toBe(false);
    expect(
      scanCustomToolNames(file(`const tools: CustomTool[] = [a.b]`)).complete,
    ).toBe(false);
  });

  it("CustomTool[] array with inline defineTool calls is complete", () => {
    const src = `export const tools: CustomTool[] = [\n  defineTool({ name: "a", handler: () => "" }),\n  defineTool<{ x: 1 }>({ name: "b", handler: () => "" }),\n];`;
    expect(scanCustomToolNames(file(src))).toEqual({
      names: ["a", "b"],
      complete: true,
    });
  });

  it("CustomTool[] array of identifiers bound to defineTool is complete", () => {
    const src = `const a = defineTool({ name: "a", handler: () => "" });\nconst tools: CustomTool[] = [a];`;
    expect(scanCustomToolNames(file(src))).toEqual({
      names: ["a"],
      complete: true,
    });
  });

  it("satisfies CustomTool[] is incomplete", () => {
    const src = `const tools = [defineTool({ name: "a", handler: () => "" })] satisfies CustomTool[];`;
    expect(scanCustomToolNames(file(src)).complete).toBe(false);
  });

  it("as CustomTool[] is incomplete", () => {
    const src = `const tools = [defineTool({ name: "a", handler: () => "" })] as CustomTool[];`;
    expect(scanCustomToolNames(file(src)).complete).toBe(false);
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

  it("a // inside a regex literal makes the scan incomplete", () => {
    const src = `const re = /\\/\\//; export const t = defineTool({ name: "hidden", handler: async () => "" });`;
    expect(scanCustomToolNames(file(src)).complete).toBe(false);
  });

  it("a /* inside a regex literal makes the scan incomplete", () => {
    const src = `const re = /a\\/*/;\ndefineTool({ name: "hidden", handler: async () => "" });`;
    expect(scanCustomToolNames(file(src)).complete).toBe(false);
  });

  it("a regex quote that opens an unterminated template is incomplete", () => {
    const src =
      'const re = /"/; const q = `"`;\ndefineTool({ name: "hidden", handler: async () => "" });';
    expect(scanCustomToolNames(file(src)).complete).toBe(false);
  });

  it("an unterminated template or block comment is incomplete", () => {
    expect(scanCustomToolNames(file("const q = `abc")).complete).toBe(false);
    expect(scanCustomToolNames(file("/* open")).complete).toBe(false);
  });

  it("a regex with a quote after return, typeof or an opening bracket is incomplete", () => {
    for (const pre of ["return ", "x = (", "typeof "]) {
      expect(scanCustomToolNames(file(`${pre}/"/.test(b);`)).complete).toBe(
        false,
      );
    }
  });

  it("a simple regex literal is lexed and does not make the scan incomplete", () => {
    const src = `const a = x.replace(/[^A-Z0-9]/g, "");\ndefineTool({ name: "r", handler: h })`;
    expect(scanCustomToolNames(file(src))).toEqual({
      names: ["r"],
      complete: true,
    });
  });

  it("a regex after } or < (JSX, blocks) is incomplete", () => {
    expect(scanCustomToolNames(file("if (a) {} /x/.test(b);")).complete).toBe(
      false,
    );
    expect(scanCustomToolNames(file("const a = <b>x</b>;")).complete).toBe(
      false,
    );
  });

  it("division is not a regex", () => {
    const src = `const x = a / b; defineTool({ name: "d", handler: h })`;
    expect(scanCustomToolNames(file(src))).toEqual({
      names: ["d"],
      complete: true,
    });
  });

  it("a plain-object tool with shorthand handler is incomplete", () => {
    const src = `const handler = async () => "";\nexport const tools = [{ name: "plain", description: "x", handler }];`;
    expect(scanCustomToolNames(file(src)).complete).toBe(false);
  });

  it("shorthand handlers in defineTool calls do not hide a plain-object tool", () => {
    const src = `defineTool({ name: "a", handler });\ndefineTool({ name: "b", handler });\nconst p = { name: "plain", handler: async () => "" };`;
    expect(scanCustomToolNames(file(src)).complete).toBe(false);
  });

  it("a quoted handler key is incomplete", () => {
    const quoted = `const t = { name: "q", "handler": async () => "" };`;
    expect(scanCustomToolNames(file(quoted)).complete).toBe(false);
    const computed = `const t = { name: "q", ["handler"]: async () => "" };`;
    expect(scanCustomToolNames(file(computed)).complete).toBe(false);
  });

  it("a spread in the defineTool object is incomplete", () => {
    expect(
      scanCustomToolNames(file(`defineTool({ name: "a", ...base })`)).complete,
    ).toBe(false);
    expect(
      scanCustomToolNames(file(`defineTool({ ...base, name: "a" })`)).complete,
    ).toBe(false);
  });

  it("a destructured or assigned defineTool alias is incomplete", () => {
    const destructured = `const { defineTool: dt } = vt; dt({ name: "hidden", handler })`;
    expect(scanCustomToolNames(file(destructured)).complete).toBe(false);
    const assigned = `const dt = defineTool; dt({ name: "x", handler: h })`;
    expect(scanCustomToolNames(file(assigned)).complete).toBe(false);
  });

  it("a dynamic import does not hide a later defineTool call", () => {
    const src = `const m = import("x");\nconst k = 1; export { k } from "y";\ndefineTool({ name: name1, handler: h });`;
    expect(scanCustomToolNames(file(src)).complete).toBe(false);
  });

  const T = `export const t = defineTool({ name: "hidden", handler: async () => "" });`;

  it("a backtick inside a template expression makes the scan incomplete", () => {
    const src =
      "const a = `x${`'`}`; const b = '`';\n" + T + "const c = `y`; // `";
    expect(scanCustomToolNames(file(src)).complete).toBe(false);
  });

  it("a template expression without a backtick stays complete", () => {
    const src = "const g = `hi ${name}`;" + T;
    expect(scanCustomToolNames(file(src))).toEqual({
      names: ["hidden"],
      complete: true,
    });
  });

  it("a regex after ) with // in a class is incomplete", () => {
    expect(
      scanCustomToolNames(file("if (ok) /[a//]/.test(s) && " + T)).complete,
    ).toBe(false);
  });

  it("a regex after ) with /* in a class is incomplete", () => {
    const src = "if (ok) /[/*]/.test(s);\n" + T + "const re2 = /x*/;";
    expect(scanCustomToolNames(file(src)).complete).toBe(false);
  });

  it("a single division stays complete", () => {
    const src = "const x = (a + b) / 2;\n" + T;
    expect(scanCustomToolNames(file(src))).toEqual({
      names: ["hidden"],
      complete: true,
    });
  });

  it("a computed object key makes the scan incomplete", () => {
    const src = `const k = "hand" + "ler"; export const tools = [{ name: "p", [k]: async () => "" }];`;
    expect(scanCustomToolNames(file(src)).complete).toBe(false);
  });

  it("a unicode escape in an identifier makes the scan incomplete", () => {
    const src = 'const t = { name: "p", h\\u0061ndler: async () => "" };';
    expect(src).toContain("\\u0061");
    expect(scanCustomToolNames(file(src)).complete).toBe(false);
  });

  it("\\u inside a string stays complete", () => {
    const src = 'const s = "\\u00e9";\n' + T;
    expect(scanCustomToolNames(file(src))).toEqual({
      names: ["hidden"],
      complete: true,
    });
  });

  it("a nested array literal is not a computed key", () => {
    const src = "const rows = [\n  [1, 2],\n  [3],\n];\n" + T;
    expect(scanCustomToolNames(file(src))).toEqual({
      names: ["hidden"],
      complete: true,
    });
  });

  it("a computed method or a modifier before a computed key is incomplete", () => {
    expect(scanCustomToolNames(file("const o = { [k]() {} };")).complete).toBe(
      false,
    );
    expect(
      scanCustomToolNames(file("const o = { async [k]() {} };")).complete,
    ).toBe(false);
    expect(
      scanCustomToolNames(file("class A { static [k] = 1 }")).complete,
    ).toBe(true);
  });
});
