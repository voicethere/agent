import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { buildAgentBundle } from "../src/build-bundle.js";
import { createFlowAgent } from "../src/flow/create-flow-agent.js";
import type { FlowDocument } from "../src/flow/core/index.js";
import { validateFlow, validateMocks } from "../src/flow/core/index.js";
import {
  runFlowTests,
  validateTestsFile,
  type FlowTestsFile,
} from "../src/flow/testing/index.js";
import { openai } from "../src/llm/openai.js";
import { LLM_PROVIDERS } from "../src/llm/catalog.js";
import {
  buildCustomerPackageJson,
  getTemplate,
  loadTemplateSources,
  loadTemplateWorkspaceSources,
} from "../src/templates/index.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = join(root, "templates", "airline-support");
const read = (f: string): unknown =>
  JSON.parse(readFileSync(join(dir, f), "utf8"));
const flowJson = (): FlowDocument =>
  read("voicethere.flow.json") as FlowDocument;

const TOOLS = [
  "lookup_booking",
  "bag_status",
  "rebook_options",
  "refund_eligibility",
];

describe("airline-support template", () => {
  it("the flow validates with no error and no warning", () => {
    const v = validateFlow(flowJson(), { toolNames: TOOLS });
    expect(v.errors).toEqual([]);
    expect(v.warnings).toEqual([]);
    expect(flowJson().language).toBe("en");
  });

  it("uses the catalog's cheap model and key name for every model it seeds", () => {
    const seeded = Object.values(flowJson().models).filter(
      (m): m is Extract<typeof m, { provider: string }> => "provider" in m,
    );
    expect(seeded.length).toBeGreaterThan(0);
    for (const m of seeded) {
      const entry = LLM_PROVIDERS[m.provider as keyof typeof LLM_PROVIDERS];
      expect(m.model).toBe(entry.cheapModel);
      expect(m.apiKeySecret).toBe(entry.apiKeyEnv);
    }
  });

  it("every user-facing speak and end node in every flow has a Spanish translation", () => {
    const flow = flowJson();
    const all = [
      ...flow.nodes,
      ...Object.values(flow.subflows ?? {}).flatMap((s) => s.nodes),
    ];
    const texted = all.filter(
      (n) => (n.type === "speak" || n.type === "end") && n.text !== undefined,
    ) as { id: string; text: string; translations?: Record<string, string> }[];
    expect(texted.length).toBeGreaterThan(10);
    for (const n of texted) {
      expect(n.translations?.["es"], n.id).toBeTruthy();
    }
    // The end nodes that say nothing are the only ones without text.
    const silent = all.filter((n) => n.type === "end" && n.text === undefined);
    expect(silent.map((n) => n.id).sort()).toEqual(["bye", "handoff", "stop"]);
  });

  it("the lookup nodes ask for an answer in the session language", async () => {
    const flow = flowJson();
    for (const name of ["baggage", "rebook", "refund"]) {
      const check = flow.subflows![name]!.nodes.find(
        (n) => n.id === "check",
      ) as {
        message?: string;
      };
      expect(check.message, name).toContain("{{session.language}}");
    }
    const v = validateFlow(flow, { toolNames: TOOLS });
    expect(v.errors).toEqual([]);
    expect(v.warnings).toEqual([]);
    const results = await runFlowTests(
      read("voicethere.flow.tests.json") as FlowTestsFile,
      flow,
      { mocks: read("voicethere.flow.mocks.json") as never },
    );
    expect(results).toHaveLength(8);
    expect(results.filter((r) => !r.ok)).toEqual([]);
  });

  it("the mocks validate, and createFlowAgent accepts the flow", () => {
    const flow = flowJson();
    expect(validateMocks(read("voicethere.flow.mocks.json"), flow).ok).toBe(
      true,
    );
    expect(() => createFlowAgent({ flow, providers: [openai] })).not.toThrow();
  });

  it("the shipped tests file is valid and every scenario passes", async () => {
    const file = read("voicethere.flow.tests.json");
    expect(validateTestsFile(file).ok).toBe(true);
    const results = await runFlowTests(file as FlowTestsFile, flowJson(), {
      mocks: read("voicethere.flow.mocks.json") as never,
    });
    expect(results.map((r) => r.name)).toEqual([
      "en-baggage",
      "es-baggage",
      "es-lid",
      "en-refund",
      "es-human",
      "switch-fails",
      "es-not-found",
      "en-rebook",
    ]);
    expect(results.filter((r) => !r.ok)).toEqual([]);
  });

  it("a Spanish scenario fails when it expects the wrong switches", async () => {
    const file = JSON.parse(
      JSON.stringify(read("voicethere.flow.tests.json")),
    ) as FlowTestsFile;
    file.tests = file.tests.filter((t) => t.name === "es-baggage");
    file.tests[0]!.expect!.languages = ["es"];
    const [r] = await runFlowTests(file, flowJson(), {
      mocks: read("voicethere.flow.mocks.json") as never,
    });
    expect(r!.ok).toBe(false);
    expect(r!.failures).toEqual([
      "test: expected language switches [es], got [es, en]",
    ]);
  });

  it("the registry entry seeds and every source file exists", () => {
    const t = getTemplate("airline-support");
    expect(t.kind).toBe("product");
    expect(t.seedOnCreate).toBe(true);
    expect(t.title).toBe("Airline support hotline");
    const paths = loadTemplateWorkspaceSources("airline-support").map(
      (f) => f.path,
    );
    for (const p of t.sourceFiles) {
      expect(paths, p).toContain(p);
      expect(existsSync(join(root, "templates", p)), p).toBe(true);
    }
    const project = loadTemplateSources("airline-support").map((s) => s.path);
    expect(project).toContain(".github/workflows/flow-tests.yml");
    expect(project).toContain("agent.ts");
    expect(project).toContain("tools.ts");
  });

  it("the CI workflow needs no secret and points at this template's files", () => {
    const yml = readFileSync(
      join(dir, ".github", "workflows", "flow-tests.yml"),
      "utf8",
    );
    expect(yml).not.toMatch(/secrets\./);
    expect(yml).toContain("airline-support/voicethere.flow.json");
    expect(yml).not.toContain("flow-agent/");
  });

  it("the customer package.json pins the agent range to this release", () => {
    const pkg = JSON.parse(
      buildCustomerPackageJson({ templateId: "airline-support" }),
    ) as { dependencies: Record<string, string> };
    const own = JSON.parse(
      readFileSync(join(root, "package.json"), "utf8"),
    ) as { version: string };
    expect(own.version).toBe("0.42.0");
    expect(pkg.dependencies["@voicethere/agent"]).toBe("^0.42.0");
  });

  it("bundles with its tools and json import", async () => {
    const out = mkdtempSync(join(tmpdir(), "voicethere-airline-template-"));
    const outfile = join(out, "agent.js");
    try {
      await buildAgentBundle({
        cwd: root,
        entry: "templates/airline-support/agent.ts",
        outfile,
      });
      const source = readFileSync(outfile, "utf8");
      expect(source).toContain("Welcome to Skyline Air support");
      for (const name of TOOLS) expect(source).toContain(name);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
});
