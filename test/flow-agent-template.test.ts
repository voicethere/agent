import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildAgentBundle } from "../src/build-bundle.js";
import { createFlowAgent } from "../src/flow/create-flow-agent.js";
import { openai } from "../src/llm/openai.js";
import {
  SESSION_START_INIT_DELAY_ENABLED_ENV,
  defineAgent,
  resetAgentIpcStateForTests,
} from "../src/runtime.js";
import { validateFlow, validateMocks } from "../src/flow/core/index.js";
import {
  runFlowTests,
  validateTestsFile,
  type FlowTestsFile,
} from "../src/flow/testing/index.js";
import { loadTemplateWorkspaceSources } from "../src/templates/index.js";
import { existsSync } from "node:fs";
import { LLM_PROVIDERS } from "../src/llm/catalog.js";
import { installProcessMessageCapture } from "./helpers/process-mock.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const templateDir = join(root, "templates", "flow-agent");
const read = (f: string): unknown =>
  JSON.parse(readFileSync(join(templateDir, f), "utf8"));

describe("flow-agent template", () => {
  it("uses the catalog's cheap model and key name for every model it seeds", () => {
    // The route classifier forces a tool call; the catalog's cheapModel is the
    // one checked to support tool_choice (amazon/nova-micro-v1 does not).
    const flow = read("voicethere.flow.json") as {
      models: Record<
        string,
        { provider?: string; model?: string; apiKeySecret?: string }
      >;
    };
    const seeded = Object.values(flow.models).filter((m) => m.provider);
    expect(seeded.length).toBeGreaterThan(0);
    for (const m of seeded) {
      const entry = LLM_PROVIDERS[m.provider as keyof typeof LLM_PROVIDERS];
      expect(m.model).toBe(entry.cheapModel);
      expect(m.apiKeySecret).toBe(entry.apiKeyEnv);
    }
  });

  it("bundles with its json import", async () => {
    const dir = mkdtempSync(join(tmpdir(), "voicethere-flow-template-"));
    const outfile = join(dir, "agent.js");
    try {
      await buildAgentBundle({
        cwd: root,
        entry: "templates/flow-agent/agent.ts",
        outfile,
      });
      const source = readFileSync(outfile, "utf8");
      expect(source).toContain("Is this about billing or support?");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the seeded flow and mocks validate, and createFlowAgent accepts them", () => {
    const v = validateFlow(read("voicethere.flow.json"));
    expect(v.errors).toEqual([]);
    expect(validateMocks(read("voicethere.flow.mocks.json"), v.flow!).ok).toBe(
      true,
    );
    expect(() =>
      createFlowAgent({
        flow: read("voicethere.flow.json"),
        providers: [openai],
      }),
    ).not.toThrow();
  });

  it("ships the test files, and every registered source file exists", () => {
    const paths = loadTemplateWorkspaceSources("flow-agent").map((f) => f.path);
    for (const p of [
      "flow-agent/flow.test.ts",
      "flow-agent/jest.config.js",
      "flow-agent/test/fake-invoices-api.ts",
      "flow-agent/voicethere.flow.tests.json",
      // project-root path, not under flow-agent/
      ".github/workflows/flow-tests.yml",
    ]) {
      expect(paths, p).toContain(p);
      expect(existsSync(join(root, "templates", p)), p).toBe(true);
    }
  });

  it("the shipped voicethere.flow.tests.json is valid and every scenario passes", async () => {
    const file = read("voicethere.flow.tests.json");
    const v = validateTestsFile(file);
    expect(v.ok).toBe(true);
    const results = await runFlowTests(
      file as FlowTestsFile,
      read("voicethere.flow.json"),
      { mocks: read("voicethere.flow.mocks.json") as never },
    );
    expect(results.length).toBeGreaterThanOrEqual(3);
    expect(results.filter((r) => !r.ok)).toEqual([]);
  });

  it("the CI workflow needs no secret", () => {
    const yml = readFileSync(
      join(root, "templates", ".github", "workflows", "flow-tests.yml"),
      "utf8",
    );
    expect(yml).not.toMatch(/secrets\./);
    expect(yml).toContain("flow test --reporter junit");
  });

  describe("voice session on the template mocks", () => {
    const SESSION = "tpl-1";
    let capture: ReturnType<typeof installProcessMessageCapture>;

    beforeEach(() => {
      resetAgentIpcStateForTests();
      process.env[SESSION_START_INIT_DELAY_ENABLED_ENV] = "false";
      process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
      capture = installProcessMessageCapture();
    });
    afterEach(async () => {
      capture.emit({ type: "session_end", sessionId: SESSION });
      await new Promise((r) => setTimeout(r, 50));
      capture.restore();
      resetAgentIpcStateForTests();
      delete process.env[SESSION_START_INIT_DELAY_ENABLED_ENV];
      delete process.env.__CHILD_BUNDLE_PATH__;
    });

    const speaks = (): { text: unknown; requestId: unknown }[] =>
      capture.send.mock.calls
        .map((c) => c[0] as Record<string, unknown>)
        .filter((m) => m.type === "speak")
        .map((m) => ({ text: m.text, requestId: m.requestId }));

    it("greets and routes an invoice question to billing", async () => {
      defineAgent(
        createFlowAgent({
          flow: read("voicethere.flow.json"),
          mocks: read("voicethere.flow.mocks.json"),
          providers: [openai],
          env: () => ({}),
        }),
      );
      capture.emit({
        type: "session_start",
        sessionId: SESSION,
        env: { SESSION_ID: SESSION },
        speakControlAvailable: true,
      });
      await vi.waitFor(() => expect(speaks()).toHaveLength(1));
      expect(speaks()[0]!.text).toBe("Hi! Is this about billing or support?");
      capture.emit({
        type: "speak_result",
        sessionId: SESSION,
        requestId: speaks()[0]!.requestId,
        status: "played",
        playedMs: 100,
      });
      await vi.waitFor(() =>
        expect(
          capture.send.mock.calls.some(
            (c) =>
              (c[0] as any).message === "flow_step" &&
              (c[0] as any).fields?.nodeId === "ask",
          ),
        ).toBe(true),
      );
      capture.emit({
        type: "speech_event",
        sessionId: SESSION,
        event: {
          type: "user_speech_final",
          text: "I have a question about my invoice",
          utteranceId: "u1",
        },
      });
      await vi.waitFor(() => expect(speaks()).toHaveLength(2));
      expect(speaks()[1]!.text).toBe(
        "Thanks. Your latest invoice is paid. A billing specialist will follow up by email.",
      );
    });
  });
});
