import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const templatesDir = fileURLToPath(new URL("../templates", import.meta.url));

// Models without hidden reasoning tokens. Every other model is treated as a
// thinking model.
const MODELS_WITHOUT_HIDDEN_REASONING = new Set(["amazon/nova-micro-v1"]);

interface TemplateConfig {
  model?: string;
  maxOutputTokens?: number;
}

const templates = readdirSync(templatesDir, { withFileTypes: true })
  .filter(
    (e) =>
      e.isDirectory() &&
      existsSync(join(templatesDir, e.name, "voicethere.llm.json")),
  )
  .map((e) => e.name)
  .sort();

function readConfig(name: string): TemplateConfig {
  return JSON.parse(
    readFileSync(join(templatesDir, name, "voicethere.llm.json"), "utf8"),
  ) as TemplateConfig;
}

// Thinking models spend hidden reasoning tokens against maxOutputTokens. At
// 256 or 512 a share of replies came back empty or cut off.
describe("llm templates output cap", () => {
  it("finds every llm template", () => {
    expect(templates.length).toBeGreaterThanOrEqual(8);
    expect(templates).toEqual(
      expect.arrayContaining([
        "llm-agent",
        "llm-board",
        "llm-docs-rag",
        "llm-language-switch",
        "llm-language-tutor",
        "llm-mcp-service",
        "llm-store-support",
        "llm-support-sticky-user",
      ]),
    );
  });

  describe.each(templates)("%s", (name) => {
    const config = readConfig(name);
    const exempt = MODELS_WITHOUT_HIDDEN_REASONING.has(config.model ?? "");

    it.skipIf(exempt)("sets maxOutputTokens of at least 1024", () => {
      expect(config.maxOutputTokens).toBeGreaterThanOrEqual(1024);
    });

    it.skipIf(exempt)(
      "README explains why the cap is not used to keep replies short",
      () => {
        const readme = readFileSync(
          join(templatesDir, name, "README.md"),
          "utf8",
        );
        expect(readme).toContain(
          "Thinking models count hidden reasoning against `maxOutputTokens`",
        );
      },
    );
  });
});
