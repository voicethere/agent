import { accessSync, constants, readFileSync } from "node:fs";
import { delimiter, join } from "node:path";

import { OPTIONAL_PEER_SDK_VERSIONS } from "../llm/peer-sdk.js";
import type { OptionalPeerSdk } from "../llm/peer-sdk.js";
import type { McpContext } from "./context.js";
import { detect } from "./tools/project.js";
import {
  MIN_SDK_VERSION,
  VOICE_PACKAGES,
  resolveFrom,
} from "./voice/load-nwr.js";

const PROVIDER_SDK: Record<string, OptionalPeerSdk> = {
  openai: "openai",
  anthropic: "@anthropic-ai/sdk",
  gemini: "@google/genai",
};

export type ResolvePackage = (root: string, name: string) => string | null;

/**
 * One line per feature that needs an optional package the project has not installed:
 * voice (the `@node-webrtc-rust/*` packages) and the LLM providers the agent entry
 * imports (`@voicethere/agent/llm/<provider>`; only the entry file is read). Nothing
 * fails here: the server starts either way.
 */
export function optionalPeerLines(
  ctx: Pick<McpContext, "root" | "workspace">,
  resolve: ResolvePackage = resolveFrom,
): string[] {
  const lines: string[] = [];
  const voice = VOICE_PACKAGES.filter((name) => !resolve(ctx.root, name));
  if (voice.length > 0) {
    lines.push(
      `voice calls need ${voice.join(", ")}: npm install ${voice.map((n) => `${n}@${MIN_SDK_VERSION}`).join(" ")}`,
    );
  }
  let source = "";
  try {
    const entryPath = detect(ctx as McpContext).entryPath;
    if (entryPath)
      source = readFileSync(join(ctx.root, entryPath), "utf8")
        // Comments name other providers ("to use another provider, import ...").
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");
  } catch {
    source = "";
  }
  const seen = new Set<string>();
  for (const m of source.matchAll(
    /["']@voicethere\/agent\/llm\/(openai|anthropic|gemini)["']/g,
  )) {
    const provider = m[1]!;
    if (seen.has(provider)) continue;
    seen.add(provider);
    const sdk = PROVIDER_SDK[provider]!;
    if (resolve(ctx.root, sdk)) continue;
    lines.push(
      `the agent imports @voicethere/agent/llm/${provider}; its LLM calls need ${sdk}: npm install ${sdk}@${OPTIONAL_PEER_SDK_VERSIONS[sdk]}`,
    );
  }
  return lines;
}

/** True when an executable `name` is on PATH. */
export function onPath(
  name: string,
  pathEnv = process.env.PATH ?? "",
): boolean {
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    try {
      accessSync(join(dir, name), constants.X_OK);
      return true;
    } catch {
      // keep looking
    }
  }
  return false;
}

/**
 * Hint lines for system tools the agent shells out to. `bzip2` unpacks the local speech
 * model bundles on Linux (macOS tar has it built in; Windows is not covered). Never fails.
 */
export function systemToolLines(
  platform: NodeJS.Platform = process.platform,
  hasTool: (name: string) => boolean = onPath,
): string[] {
  if (platform === "darwin" || platform === "win32") return [];
  return hasTool("bzip2")
    ? []
    : ["missing system tool: bzip2 (needed to unpack local speech models)"];
}
