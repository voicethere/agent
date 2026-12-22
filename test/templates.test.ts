import { describe, expect, it } from "vitest";
import * as fs from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  AGENT_TEMPLATES,
  getTemplate,
  hasSeedBundle,
  listSeedOnCreateTemplates,
  listTemplates,
  loadTemplateBundle,
  loadTemplateSources,
  loadTemplateWorkspaceSources,
  resolveTemplateEntryPath,
} from "../src/templates/index.js";
import {
  isAllowlistedEnvProbeKey,
  resolveEnvProbeValue,
} from "../templates/game-sync-smoke/agent.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");

describe("agent template registry", () => {
  it("every template has a non-empty title, summary and category", () => {
    const categories = ["voice", "data", "voice-data", "integration", "debug"];
    for (const template of AGENT_TEMPLATES) {
      expect(template.title.trim(), template.id).not.toBe("");
      expect(template.title.length, template.id).toBeLessThanOrEqual(40);
      expect(template.summary.trim(), template.id).not.toBe("");
      expect(template.summary.length, template.id).toBeLessThanOrEqual(160);
      expect(template.summary, template.id).not.toContain("\n");
      expect(categories, template.id).toContain(template.category);
    }
  });

  it("titles are unique among product templates", () => {
    const titles = AGENT_TEMPLATES.filter(
      (template) => template.kind === "product",
    ).map((template) => template.title);
    expect(new Set(titles).size).toBe(titles.length);
  });

  it("lists all registered templates", () => {
    expect(listTemplates()).toHaveLength(AGENT_TEMPLATES.length);
    expect(
      listTemplates()
        .map((template) => template.id)
        .sort(),
    ).toEqual(
      [
        "airline-support",
        "crash",
        "echo",
        "echo-dc",
        "echo-smoke",
        "flow-agent",
        "game-sync",
        "game-sync-smoke",
        "language-switch",
        "llm-agent",
        "llm-board",
        "llm-docs-rag",
        "llm-language-switch",
        "llm-language-tutor",
        "llm-mcp-service",
        "llm-store-support",
        "llm-support-sticky-user",
        "mix-smoke",
        "positional-tts",
        "realtime-agent",
        "recording-consent",
        "redis-sync",
        "spatial-showcase",
        "speaker-gate",
        "voice-showcase",
        "telegram-voice-or-text",
        "whatsapp-voice-or-text",
        "voice-starter",
        "webhooks",
        "webhooks-redis",
        "world-sync",
        "world-sync-binary",
      ].sort(),
    );
  });

  it("filters templates by kind", () => {
    const product = listTemplates({ kind: "product" });
    expect(product.every((template) => template.kind === "product")).toBe(true);
    expect(product).toHaveLength(27);

    const e2e = listTemplates({ kind: "e2e" });
    expect(e2e.every((template) => template.kind === "e2e")).toBe(true);
    expect(e2e).toHaveLength(5);
  });

  it("throws for unknown template ids", () => {
    expect(() => getTemplate("missing")).toThrow(/Unknown agent template id/);
  });

  it("resolves entry paths for every template", () => {
    for (const template of AGENT_TEMPLATES) {
      const entryPath = resolveTemplateEntryPath(template.id);
      expect(fs.existsSync(entryPath)).toBe(true);
      expect(entryPath).toContain(join("templates", template.entry));
    }
  });

  it("keeps the flattened paths of every template that does not opt in", () => {
    // The path list loadTemplateSources returned before keepSourcePaths existed.
    const legacy = (f: string) => (f.includes("/") ? f.split("/").pop()! : f);
    for (const template of AGENT_TEMPLATES) {
      if (template.keepSourcePaths) continue;
      expect(
        loadTemplateSources(template.id).map((s) => s.path),
        template.id,
      ).toEqual(template.sourceFiles.map(legacy));
    }
    expect(
      AGENT_TEMPLATES.filter((t) => t.keepSourcePaths).map((t) => t.id),
    ).toEqual(["flow-agent", "airline-support"]);
  });

  it("flow-agent keeps its folders and the root-level workflow path", () => {
    const paths = loadTemplateSources("flow-agent").map((s) => s.path);
    expect(paths).toContain("test/fake-invoices-api.ts");
    expect(paths).not.toContain("fake-invoices-api.ts");
    expect(paths).toContain(".github/workflows/flow-tests.yml");
    expect(paths).not.toContain("flow-tests.yml");
    expect(paths).toContain("agent.ts");
    expect(paths).toContain("flow.test.ts");
  });

  it("loads non-empty sources for every template", () => {
    for (const template of AGENT_TEMPLATES) {
      const sources = loadTemplateSources(template.id);
      expect(sources.length).toBeGreaterThan(0);
      expect(sources.length).toBe(template.sourceFiles.length);
      for (const source of sources) {
        expect(source.path.length).toBeGreaterThan(0);
        expect(source.content.length).toBeGreaterThan(50);
      }
      expect(
        sources.some((source) => source.content.includes("defineAgent")),
      ).toBe(true);
    }
  });

  it("loads voice-showcase sources including send-then-play delivery", () => {
    const sources = loadTemplateSources("voice-showcase");
    expect(sources.map((source) => source.path).sort()).toEqual(
      [
        "agent.ts",
        "conversation.ts",
        "delivery.ts",
        "fun-facts.ts",
        "recipes.ts",
        "weather.ts",
      ].sort(),
    );
    const delivery = sources.find(
      (source) => source.path === "delivery.ts",
    )?.content;
    expect(delivery).toContain("spokenThenPlayOps");
    expect(delivery).toContain("greetingOps");
  });

  it("loads redis-sync multi-file sources with world-layout", () => {
    const sources = loadTemplateSources("redis-sync");
    expect(sources.map((source) => source.path).sort()).toEqual(
      ["agent.ts", "quantize.ts", "world-layout.ts"].sort(),
    );
    expect(
      sources.find((source) => source.path === "world-layout.ts")?.content,
    ).toContain("REDIS_WORLD_KEY");
    expect(
      sources.find((source) => source.path === "world-layout.ts")?.content,
    ).toContain("POSITION_BYTE_LENGTH");
    expect(
      sources.find((source) => source.path === "agent.ts")?.content,
    ).toContain("onDataChannelBinary");
  });

  it("loads game-sync multi-file sources with Redis world buffer", () => {
    const sources = loadTemplateSources("game-sync");
    expect(sources.map((source) => source.path).sort()).toEqual(
      [
        "agent.ts",
        "protocol.ts",
        "quantize.ts",
        "redis.ts",
        "sim.ts",
        "world-layout.ts",
      ].sort(),
    );
    const content = sources.map((source) => source.content).join("\n");
    expect(content).toContain("AGENT_REDIS_URL");
    expect(content).toContain("game-sync:world");
  });
});

describe("loadTemplateWorkspaceSources", () => {
  it("preserves registry sourceFiles paths for voice-showcase", () => {
    const sources = loadTemplateWorkspaceSources("voice-showcase");
    expect(sources.map((source) => source.path)).toContain(
      "voice-showcase/agent.ts",
    );
    expect(sources.map((source) => source.path)).not.toContain("agent.ts");
  });

  it("returns echo/agent.ts for echo template", () => {
    const sources = loadTemplateWorkspaceSources("echo");
    expect(sources).toHaveLength(1);
    expect(sources[0]?.path).toBe("echo/agent.ts");
  });
});

describe("seed template bundles", () => {
  const seedIds = listSeedOnCreateTemplates().map((template) => template.id);

  it("marks only product templates as seedOnCreate", () => {
    expect(seedIds.sort()).toEqual(
      [
        "airline-support",
        "echo",
        "echo-dc",
        "flow-agent",
        "game-sync",
        "language-switch",
        "llm-agent",
        "llm-board",
        "llm-docs-rag",
        "llm-language-switch",
        "llm-language-tutor",
        "llm-mcp-service",
        "llm-store-support",
        "llm-support-sticky-user",
        "positional-tts",
        "realtime-agent",
        "spatial-showcase",
        "speaker-gate",
        "recording-consent",
        "voice-showcase",
        "telegram-voice-or-text",
        "whatsapp-voice-or-text",
        "voice-starter",
        "webhooks",
        "webhooks-redis",
        "world-sync",
        "world-sync-binary",
      ].sort(),
    );
  });

  it("has prebuilt bundles after build for every seedOnCreate template", () => {
    for (const id of seedIds) {
      const bundlePath = join(root, "dist", "templates", id, "agent.js");
      expect(fs.existsSync(bundlePath), `missing ${bundlePath}`).toBe(true);
      expect(hasSeedBundle(id)).toBe(true);
      const bundle = loadTemplateBundle(id);
      expect(bundle.byteLength).toBeGreaterThan(500);
      expect(bundle.toString("utf8")).toContain("defineAgent");
    }
  });

  it("rejects loadTemplateBundle for e2e-only templates", () => {
    expect(() => loadTemplateBundle("echo-smoke")).toThrow(
      /does not publish a seed bundle/,
    );
    expect(hasSeedBundle("echo-smoke")).toBe(false);
  });
});

describe("game-sync-smoke env_probe", () => {
  it("loads env_probe handler and allowlist in template sources", () => {
    const sources = loadTemplateSources("game-sync-smoke");
    const content = sources.map((source) => source.content).join("\n");
    expect(content).toContain("env_probe");
    expect(content).toContain("env_probe_ack");
    expect(content).toContain("AGENT_E2E_ENV_PROBE_KEY_PATTERN");
  });
});

describe("game-sync-smoke env_probe helpers", () => {
  it("allowlists AGENT_E2E_* keys only", () => {
    expect(isAllowlistedEnvProbeKey("AGENT_E2E_SMOKE")).toBe(true);
    expect(isAllowlistedEnvProbeKey("AGENT_E2E_SECRET")).toBe(true);
    expect(isAllowlistedEnvProbeKey("AGENT_OPENAI_API_KEY")).toBe(false);
    expect(isAllowlistedEnvProbeKey("AGENT_WEBHOOK_SIGNING_SECRET")).toBe(
      false,
    );
    expect(isAllowlistedEnvProbeKey("AGENT_E2E_lowercase")).toBe(false);
  });

  it("resolveEnvProbeValue returns process.env for allowlisted keys", () => {
    const previous = process.env.AGENT_E2E_SMOKE;
    process.env.AGENT_E2E_SMOKE = "probe-value";
    try {
      expect(resolveEnvProbeValue("AGENT_E2E_SMOKE")).toBe("probe-value");
      expect(resolveEnvProbeValue("AGENT_OPENAI_API_KEY")).toBe(null);
    } finally {
      if (previous === undefined) {
        delete process.env.AGENT_E2E_SMOKE;
      } else {
        process.env.AGENT_E2E_SMOKE = previous;
      }
    }
  });
});
