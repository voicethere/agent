import { builtinModules } from "node:module";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

import * as esbuild from "esbuild";

import { OPTIONAL_PEER_SDK_VERSIONS } from "./llm/peer-sdk.js";

export {
  readBundleToolNames,
  type BundleToolNames,
  type BundleToolNamesFailReason,
  type ReadBundleToolNamesOptions,
} from "./build/bundle-tool-names.js";

export interface BuildAgentBundleOptions {
  /** Agent source entry (TypeScript or JavaScript). */
  entry: string;
  /** Output bundle path (typically `dist/agent.js`). */
  outfile: string;
  /** Working directory for relative paths. Defaults to `process.cwd()`. */
  cwd?: string;
  /** Also return esbuild's metafile (the inputs of the bundle). Off by default. */
  metafile?: boolean;
  /**
   * Leave a vendor SDK (an optional peer: `openai`, `@anthropic-ai/sdk`, `@google/genai`)
   * that the project has not installed out of the bundle instead of failing the build.
   * The provider loads it on first use and names the missing package then. Local runs
   * only (the local MCP server): a deployable bundle must inline every dependency.
   */
  allowMissingOptionalPeers?: boolean;
}

const NODE_BUILTIN_MODULE_IDS = new Set<string>([
  ...builtinModules,
  ...builtinModules.map((name) => `node:${name}`),
]);

/**
 * Lets bundled CJS deps (ioredis) call `require("events")` under ESM output.
 *
 * The banner is raw text, so esbuild cannot see its identifiers and does not rename
 * bundled modules around them. A bundled module that imports `createRequire` (the LLM
 * MCP tool source does) is hoisted to the same top level, and a plain
 * `import { createRequire }` here would be declared twice ("Identifier 'createRequire'
 * has already been declared"). The import is therefore aliased to a name no module uses.
 * `require` itself is safe: esbuild treats it as a reserved global and renames any
 * bundled top-level `require` (`require2`).
 */
export const AGENT_BUNDLE_BANNER = `import { createRequire as __voicethereCreateRequire } from "node:module";
const require = __voicethereCreateRequire(import.meta.url);
`;

function isNodeBuiltinModuleId(path: string): boolean {
  return NODE_BUILTIN_MODULE_IDS.has(path);
}

/** Optional deps that ioredis/debug resolve dynamically; stub so bundles stay self-contained. */
const BUNDLE_STUB_MODULES: Record<string, string> = {
  "supports-color": "export default false;",
};

function bundleStubPlugin(): esbuild.Plugin {
  return {
    name: "agent-bundle-stub",
    setup(build) {
      build.onResolve({ filter: /^supports-color$/ }, () => ({
        path: "supports-color",
        namespace: "agent-bundle-stub",
      }));
      build.onLoad(
        { filter: /.*/, namespace: "agent-bundle-stub" },
        (args) => ({
          contents: BUNDLE_STUB_MODULES[args.path] ?? "export {};",
          loader: "js",
        }),
      );
    },
  };
}

/**
 * Keep Node built-ins external so bundled CJS deps (e.g. ioredis) use runtime
 * `import` / `createRequire` instead of esbuild's broken `__require` shim
 * ("Dynamic require of \"events\" is not supported").
 */
export function nodeBuiltinExternalPlugin(): esbuild.Plugin {
  return {
    name: "node-builtin-external",
    setup(build) {
      build.onResolve({ filter: /.*/ }, (args) => {
        if (!isNodeBuiltinModuleId(args.path)) {
          return undefined;
        }
        return { path: args.path, external: true };
      });
    },
  };
}

const OPTIONAL_PEER_IDS = new Set<string>(
  Object.keys(OPTIONAL_PEER_SDK_VERSIONS),
);

/**
 * Marks a lazily loaded (`import("openai")`) optional peer SDK external when it does not
 * resolve from the importer. A static import of a missing package still fails the build,
 * and an installed SDK is still bundled.
 */
export function missingOptionalPeerExternalPlugin(): esbuild.Plugin {
  return {
    name: "missing-optional-peer-external",
    setup(build) {
      build.onResolve(
        { filter: /^(openai|@anthropic-ai\/sdk|@google\/genai)$/ },
        async (args) => {
          if (args.kind !== "dynamic-import") return undefined;
          if (!OPTIONAL_PEER_IDS.has(args.path)) return undefined;
          if ((args.pluginData as { probe?: boolean } | undefined)?.probe) {
            return undefined;
          }
          const found = await build.resolve(args.path, {
            kind: args.kind,
            importer: args.importer,
            resolveDir: args.resolveDir,
            pluginData: { probe: true },
          });
          if (found.errors.length === 0) return undefined;
          return { path: args.path, external: true };
        },
      );
    },
  };
}

/**
 * Bundle customer agent source into a single ESM file for the sandboxed child.
 */
export async function buildAgentBundle(
  options: BuildAgentBundleOptions,
): Promise<esbuild.BuildResult> {
  const cwd = options.cwd ?? process.cwd();
  const entry = resolve(cwd, options.entry);
  const outfile = resolve(cwd, options.outfile);

  if (!existsSync(entry)) {
    throw new Error(`Entry not found: ${entry}`);
  }

  mkdirSync(dirname(outfile), { recursive: true });

  return esbuild.build({
    entryPoints: [entry],
    bundle: true,
    platform: "node",
    format: "esm",
    outfile,
    target: "node26",
    logLevel: "warning",
    banner: { js: AGENT_BUNDLE_BANNER },
    loader: { ".md": "text", ".txt": "text" },
    plugins: [
      nodeBuiltinExternalPlugin(),
      ...(options.allowMissingOptionalPeers
        ? [missingOptionalPeerExternalPlugin()]
        : []),
      bundleStubPlugin(),
    ],
    ...(options.metafile ? { metafile: true, absWorkingDir: cwd } : {}),
  });
}
