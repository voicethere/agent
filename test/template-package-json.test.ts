import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  AGENT_TEMPLATES,
  buildCustomerPackageJson,
  listSeedOnCreateTemplates,
  loadTemplateProjectWorkspace,
  loadTemplateWorkspaceSources,
  stripImageProvidedNpmDependencies,
} from "../src/templates/index.js";
import { mergeScripts } from "../src/templates/package-json.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");
const agentVersion = (
  JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    version: string;
  }
).version;

const IO_REDIS_TEMPLATES = [
  "game-sync",
  "webhooks-redis",
  "redis-sync",
] as const;

describe("loadTemplateProjectWorkspace", () => {
  const productSeedTemplates = AGENT_TEMPLATES.filter(
    (template) => template.kind === "product" && template.seedOnCreate,
  );

  it("includes package.json for every product seedOnCreate template", () => {
    for (const template of productSeedTemplates) {
      const workspace = loadTemplateProjectWorkspace(template.id);
      const pkgFile = workspace.find((file) => file.path === "package.json");
      expect(pkgFile, `${template.id} missing package.json`).toBeDefined();
      expect(pkgFile?.content.length).toBeGreaterThan(0);
    }
  });

  it("does not add package.json to loadTemplateWorkspaceSources", () => {
    for (const template of productSeedTemplates) {
      const sources = loadTemplateWorkspaceSources(template.id);
      expect(sources.some((file) => file.path === "package.json")).toBe(false);
    }
  });

  it("package.json parses with agent caret dep and required scripts", () => {
    for (const template of productSeedTemplates) {
      const workspace = loadTemplateProjectWorkspace(template.id);
      const pkgFile = workspace.find((file) => file.path === "package.json");
      const parsed = JSON.parse(pkgFile?.content ?? "{}") as {
        name: string;
        private: boolean;
        type: string;
        dependencies: Record<string, string>;
        scripts: Record<string, string>;
      };

      expect(parsed.name).toBe(`voicethere-${template.id}`);
      expect(parsed.private).toBe(true);
      expect(parsed.type).toBe("module");
      expect(parsed.dependencies["@voicethere/agent"]).toBe(`^${agentVersion}`);
      expect(parsed.scripts.build).toContain(template.entry);
      expect(parsed.scripts.verify).toContain(template.entry);
      expect(parsed.scripts.upload).toBe("voicethere build upload");
      expect(parsed.scripts.deploy).toBe("voicethere deploy --wait");
    }
  });

  it("includes ioredis for redis-backed templates", () => {
    for (const id of IO_REDIS_TEMPLATES) {
      const workspace = loadTemplateProjectWorkspace(id);
      const pkgFile = workspace.find((file) => file.path === "package.json");
      const parsed = JSON.parse(pkgFile?.content ?? "{}") as {
        dependencies: Record<string, string>;
      };
      expect(parsed.dependencies.ioredis).toBe("^5.11.1");
    }
  });

  it("echo template has no ioredis dependency", () => {
    const workspace = loadTemplateProjectWorkspace("echo");
    const pkgFile = workspace.find((file) => file.path === "package.json");
    const parsed = JSON.parse(pkgFile?.content ?? "{}") as {
      dependencies: Record<string, string>;
    };
    expect(parsed.dependencies.ioredis).toBeUndefined();
  });
});

describe("template devDependencies and scripts", () => {
  const pkgOf = (id: string) =>
    JSON.parse(buildCustomerPackageJson({ templateId: id })) as {
      dependencies: Record<string, string>;
      devDependencies?: Record<string, string>;
      scripts: Record<string, string>;
    };

  it("flow-agent gets the Jest dev dependencies (exact pins) and a test script", () => {
    const pkg = pkgOf("flow-agent");
    expect(pkg.devDependencies).toEqual({
      "@swc/core": "1.16.22",
      "@swc/jest": "0.2.39",
      express: "5.3.0",
      jest: "30.5.2",
      nock: "14.0.10",
      supertest: "7.3.2",
    });
    expect(pkg.scripts.test).toBe(
      "node --experimental-vm-modules node_modules/jest/bin/jest.js --config flow-agent/jest.config.js",
    );
    // runtime dependencies are unchanged: no test tooling in them
    for (const name of Object.keys(pkg.devDependencies!)) {
      expect(pkg.dependencies[name]).toBeUndefined();
    }
    expect(pkg.scripts.build).toContain("flow-agent/agent.ts");
  });

  it("airline-support gets the Jest dev dependencies it needs and its own test script", () => {
    const pkg = pkgOf("airline-support");
    expect(pkg.devDependencies).toEqual({
      "@swc/core": "1.16.22",
      "@swc/jest": "0.2.39",
      jest: "30.5.2",
    });
    expect(pkg.scripts.test).toBe(
      "node --experimental-vm-modules node_modules/jest/bin/jest.js --config airline-support/jest.config.js",
    );
    expect(pkg.scripts.build).toContain("airline-support/agent.ts");
  });

  it("another template has no devDependencies and no test script", () => {
    const pkg = pkgOf("echo");
    expect(pkg.devDependencies).toBeUndefined();
    expect(pkg.scripts.test).toBeUndefined();
  });

  it("a fixed script wins over a template script with the same name", () => {
    expect(
      mergeScripts(
        { build: "fixed-build", deploy: "fixed-deploy" },
        { build: "template-build", test: "template-test" },
      ),
    ).toEqual({
      build: "fixed-build",
      deploy: "fixed-deploy",
      test: "template-test",
    });
    expect(mergeScripts({ build: "b" }, undefined)).toEqual({ build: "b" });
  });
});

describe("stripImageProvidedNpmDependencies", () => {
  it("strips agent and scripts from echo package.json", () => {
    const raw = buildCustomerPackageJson({ templateId: "echo" });
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const { pkg, remainingDependencyCount } =
      stripImageProvidedNpmDependencies(parsed);

    expect(remainingDependencyCount).toBe(0);
    expect(pkg.scripts).toBeUndefined();
    expect(
      (pkg.dependencies as Record<string, string>)["@voicethere/agent"],
    ).toBeUndefined();
  });

  it("strips agent and scripts but keeps ioredis for game-sync", () => {
    const raw = buildCustomerPackageJson({ templateId: "game-sync" });
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const { pkg, remainingDependencyCount } =
      stripImageProvidedNpmDependencies(parsed);

    expect(remainingDependencyCount).toBe(1);
    expect(pkg.scripts).toBeUndefined();
    const deps = pkg.dependencies as Record<string, string>;
    expect(deps["@voicethere/agent"]).toBeUndefined();
    expect(deps.ioredis).toBe("^5.11.1");
    expect(Object.keys(deps)).toEqual(["ioredis"]);
  });
});

describe("listSeedOnCreateTemplates", () => {
  it("matches product seedOnCreate templates", () => {
    const seedIds = listSeedOnCreateTemplates().map((template) => template.id);
    expect(seedIds.sort()).toEqual(
      AGENT_TEMPLATES.filter(
        (template) => template.kind === "product" && template.seedOnCreate,
      )
        .map((template) => template.id)
        .sort(),
    );
  });
});
