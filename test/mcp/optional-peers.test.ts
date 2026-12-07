import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildAgentBundle } from "../../src/build-bundle.js";
import { buildProject, removeBuiltBundle } from "../../src/mcp/host/build.js";
import { loadCustomToolNames } from "../../src/mcp/load-tool-names.js";
import { createWorkspace } from "../../src/mcp/workspace.js";
import {
  optionalPeerLines,
  systemToolLines,
} from "../../src/mcp/optional-peers.js";
import {
  LlmProviderSdkMissingError,
  OPTIONAL_PEER_SDK_VERSIONS,
} from "../../src/llm/peer-sdk.js";

const PKG_ROOT = join(__dirname, "../..");
const TEMPLATES = join(PKG_ROOT, "templates");
const OPTIONAL_PEERS = ["openai", "@anthropic-ai", "@google"];

let root: string;
let logs: string[];

/**
 * A project as a customer gets it after `npm i @voicethere/agent` alone: the package is a
 * real copy (not a symlink into this checkout, whose node_modules has the vendor SDKs),
 * and every other dependency is there, but no optional vendor SDK is installed.
 */
function useTemplateWithoutVendorSdks(name: string): void {
  cpSync(join(TEMPLATES, name), root, { recursive: true });
  const nm = join(root, "node_modules");
  mkdirSync(join(nm, "@voicethere", "agent"), { recursive: true });
  for (const entry of readdirSync(join(PKG_ROOT, "node_modules"))) {
    if (entry.startsWith(".") || entry === "@voicethere") continue;
    if (OPTIONAL_PEERS.includes(entry)) continue;
    symlinkSync(join(PKG_ROOT, "node_modules", entry), join(nm, entry));
  }
  const agent = join(nm, "@voicethere", "agent");
  cpSync(join(PKG_ROOT, "package.json"), join(agent, "package.json"));
  cpSync(join(PKG_ROOT, "dist"), join(agent, "dist"), {
    recursive: true,
    filter: (src) => !src.endsWith(".map"),
  });
}

function ctx() {
  return {
    root,
    workspace: createWorkspace(root),
    transport: "stdio" as const,
    log: (line: string) => logs.push(line),
  };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vt-optional-peers-"));
  logs = [];
});

afterEach(() => {
  removeBuiltBundle(root);
  rmSync(root, { recursive: true, force: true });
});

describe("optional vendor SDKs in local MCP builds", () => {
  it("the fixture really has no openai SDK", () => {
    useTemplateWithoutVendorSdks("flow-agent");
    expect(() =>
      execFileSync(
        process.execPath,
        ["--input-type=module", "-e", 'await import("openai")'],
        { cwd: root, stdio: "pipe" },
      ),
    ).toThrow(/Cannot find package 'openai'/);
  });

  it("a flow-agent project without openai installed builds and lists its tool names", async () => {
    useTemplateWithoutVendorSdks("flow-agent");
    writeFileSync(
      join(root, "tools.ts"),
      `import type { CustomTool } from "@voicethere/agent/llm";
export const tools: CustomTool[] = [
  { name: "lookup_invoice", description: "d", inputSchema: {}, handler: async () => "" },
];
`,
    );
    const result = await loadCustomToolNames(ctx(), {
      entryPath: "agent.ts",
      timeoutMs: 20_000,
    });
    expect(result.error).toBeUndefined();
    expect(result.complete).toBe(true);
    expect(result.names).toEqual(["lookup_invoice"]);
    expect(logs.filter((l) => /tool names: \w+ failed/.test(l))).toEqual([]);
  }, 60_000);

  it("the session build of the same project succeeds and leaves openai out", async () => {
    useTemplateWithoutVendorSdks("flow-agent");
    const { bundlePath } = await buildProject(ctx(), "agent.ts");
    expect(existsSync(bundlePath)).toBe(true);
    expect(readFileSync(bundlePath, "utf8")).toMatch(/import\("openai"\)/);
  }, 60_000);

  it("using the provider without the SDK names the package to install", () => {
    useTemplateWithoutVendorSdks("flow-agent");
    const script = join(root, "use-provider.mjs");
    writeFileSync(
      script,
      `import { openai } from "@voicethere/agent/llm/openai";
const p = openai.create({ id: "openrouter", apiKey: "k" });
try {
  for await (const _ of p.stream({ model: "m", system: "", messages: [], tools: [] })) {}
  console.log("no error");
} catch (err) {
  console.log(JSON.stringify({ name: err.name, code: err.code, packageName: err.packageName, message: err.message }));
}
`,
    );
    const out = JSON.parse(
      execFileSync(process.execPath, [script], { cwd: root }).toString(),
    );
    expect(out).toEqual({
      name: "LlmProviderSdkMissingError",
      code: "LLM_BAD_REQUEST",
      packageName: "openai",
      message:
        'The openrouter provider needs the "openai" package, which is not installed. ' +
        "Install it next to @voicethere/agent: npm install openai@7.43.0",
    });
  }, 30_000);

  it("a static import of a missing vendor SDK still fails the build", async () => {
    writeFileSync(
      join(root, "agent.ts"),
      'import OpenAI from "openai";\nconsole.log(OpenAI);\n',
    );
    await expect(
      buildAgentBundle({
        cwd: root,
        entry: "agent.ts",
        outfile: "out.js",
        allowMissingOptionalPeers: true,
      }),
    ).rejects.toThrow(/Could not resolve "openai"/);
  });

  it("a deployable build (cloud, CLI) still fails when the SDK is missing", async () => {
    useTemplateWithoutVendorSdks("flow-agent");
    await expect(
      buildAgentBundle({ cwd: root, entry: "agent.ts", outfile: "out.js" }),
    ).rejects.toThrow(/Could not resolve "openai"/);
  }, 60_000);

  it("an installed SDK is still bundled into the local build", async () => {
    cpSync(join(TEMPLATES, "flow-agent"), root, { recursive: true });
    mkdirSync(join(root, "node_modules", "@voicethere"), { recursive: true });
    symlinkSync(PKG_ROOT, join(root, "node_modules", "@voicethere", "agent"));
    const { bundlePath } = await buildProject(ctx(), "agent.ts");
    expect(readFileSync(bundlePath, "utf8")).not.toMatch(/import\("openai"\)/);
  }, 60_000);
});

describe("LlmProviderSdkMissingError", () => {
  it("pins match the peerDependencies of package.json", () => {
    const pkg = JSON.parse(
      readFileSync(join(PKG_ROOT, "package.json"), "utf8"),
    ) as { peerDependencies: Record<string, string> };
    for (const [name, version] of Object.entries(OPTIONAL_PEER_SDK_VERSIONS)) {
      expect(pkg.peerDependencies[name]).toBe(version);
    }
  });

  it("is an LlmProviderError that names the package", () => {
    const err = new LlmProviderSdkMissingError(
      "@anthropic-ai/sdk",
      "anthropic",
    );
    expect(err.name).toBe("LlmProviderSdkMissingError");
    expect(err.packageName).toBe("@anthropic-ai/sdk");
    expect(err.message).toContain("npm install @anthropic-ai/sdk@1.3.0");
  });
});

describe("optionalPeerLines (agent mcp startup)", () => {
  const project = () => ({ root, workspace: createWorkspace(root) });

  it("names the voice packages and the SDK of the provider the entry imports", () => {
    cpSync(join(TEMPLATES, "flow-agent"), root, { recursive: true });
    expect(optionalPeerLines(project(), () => null)).toEqual([
      "voice calls need @node-webrtc-rust/sdk, @node-webrtc-rust/helpers, @node-webrtc-rust/signaling, @node-webrtc-rust/voice-catalog: npm install @node-webrtc-rust/sdk@0.23.5 @node-webrtc-rust/helpers@0.23.5 @node-webrtc-rust/signaling@0.23.5 @node-webrtc-rust/voice-catalog@0.23.5",
      "the agent imports @voicethere/agent/llm/openai; its LLM calls need openai: npm install openai@7.43.0",
    ]);
  });

  it("prints only what is missing", () => {
    cpSync(join(TEMPLATES, "flow-agent"), root, { recursive: true });
    const lines = optionalPeerLines(project(), (_root, name) =>
      name === "@node-webrtc-rust/helpers" ? null : `/x/${name}`,
    );
    expect(lines).toEqual([
      "voice calls need @node-webrtc-rust/helpers: npm install @node-webrtc-rust/helpers@0.23.5",
    ]);
  });

  it("says nothing when everything is installed or the entry imports no provider", () => {
    writeFileSync(
      join(root, "agent.ts"),
      'import { defineAgent } from "@voicethere/agent";\ndefineAgent({});\n',
    );
    expect(optionalPeerLines(project(), (_r, n) => `/x/${n}`)).toEqual([]);
    expect(
      optionalPeerLines(project(), (_r, n) =>
        n.startsWith("@node-webrtc-rust/") ? `/x/${n}` : null,
      ),
    ).toEqual([]);
  });
});

describe("systemToolLines (agent mcp startup)", () => {
  const LINE =
    "missing system tool: bzip2 (needed to unpack local speech models)";

  it("hints on linux when bzip2 is not on PATH", () => {
    expect(systemToolLines("linux", () => false)).toEqual([LINE]);
  });

  it("is silent when bzip2 is found", () => {
    const asked: string[] = [];
    expect(
      systemToolLines("linux", (n) => {
        asked.push(n);
        return true;
      }),
    ).toEqual([]);
    expect(asked).toEqual(["bzip2"]);
  });

  it("is silent on darwin and win32 without looking", () => {
    const never = () => {
      throw new Error("must not look");
    };
    expect(systemToolLines("darwin", never)).toEqual([]);
    expect(systemToolLines("win32", never)).toEqual([]);
  });
});
