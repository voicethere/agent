import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  AGENT_TEMPLATES,
  loadTemplateProjectWorkspace,
  loadTemplateSources,
  loadTemplateWorkspaceSources,
} from "../src/templates/index.js";

const templatesDir = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "templates",
);

describe("template project paths", () => {
  for (const template of AGENT_TEMPLATES) {
    describe(template.id, () => {
      const loaders = {
        loadTemplateSources,
        loadTemplateWorkspaceSources,
        loadTemplateProjectWorkspace,
      };
      for (const [name, load] of Object.entries(loaders)) {
        it(`${name}: workflows sit at the project root, paths are unique`, () => {
          const paths = load(template.id).map((f) => f.path);
          for (const p of paths) {
            if (p.includes(".github/workflows/")) {
              expect(p, p).toMatch(/^\.github\/workflows\//);
            }
          }
          expect(new Set(paths).size).toBe(paths.length);
        });
      }

      it("every source exists in the package and maps to one project path", () => {
        for (const f of template.sourceFiles) {
          expect(existsSync(join(templatesDir, f)), f).toBe(true);
        }
        for (const from of Object.keys(template.projectPaths ?? {})) {
          expect(template.sourceFiles, from).toContain(from);
        }
        expect(loadTemplateWorkspaceSources(template.id).length).toBe(
          template.sourceFiles.length,
        );
      });
    });
  }

  it("airline-support's loaders return the workflow at the project root", () => {
    const from = "airline-support/.github/workflows/flow-tests.yml";
    const content = readFileSync(join(templatesDir, from), "utf8");
    for (const load of [
      loadTemplateSources,
      loadTemplateWorkspaceSources,
      loadTemplateProjectWorkspace,
    ]) {
      const files = load("airline-support");
      const wf = files.filter((f) => f.path.includes("flow-tests.yml"));
      expect(wf.map((f) => f.path)).toEqual([
        ".github/workflows/flow-tests.yml",
      ]);
      expect(wf[0]!.content).toBe(content);
      expect(files.some((f) => f.path === from)).toBe(false);
    }
  });
});
