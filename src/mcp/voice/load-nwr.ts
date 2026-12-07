import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { McpToolError } from "../errors.js";

export const MIN_SDK_VERSION = "0.23.5";
export const VOICE_PACKAGES = [
  "@node-webrtc-rust/sdk",
  "@node-webrtc-rust/helpers",
  "@node-webrtc-rust/signaling",
  "@node-webrtc-rust/voice-catalog",
] as const;
export const VOICE_DEPS_MESSAGE =
  "Install the voice packages in your project: npm i -D @node-webrtc-rust/sdk@0.23.5 @node-webrtc-rust/helpers@0.23.5 @node-webrtc-rust/signaling@0.23.5 @node-webrtc-rust/voice-catalog@0.23.5";

type Helpers = typeof import("@node-webrtc-rust/helpers");
type Signaling = typeof import("@node-webrtc-rust/signaling");
type VoiceCatalog = typeof import("@node-webrtc-rust/voice-catalog");

export interface VoiceStack {
  helpers: Helpers;
  signaling: Signaling;
  catalog: VoiceCatalog;
  sdkVersion: string;
}

/** `VOICE_DEPS_MISSING` with the packages that could not be loaded. */
export class VoiceDepsMissingError extends McpToolError {
  readonly missing: { packages: string[] };
  constructor(packages: string[]) {
    super("VOICE_DEPS_MISSING", VOICE_DEPS_MESSAGE);
    this.missing = { packages };
  }
}

/** a >= b for plain x.y.z versions (a pre-release counts as lower). */
export function versionAtLeast(a: string, b: string): boolean {
  const parse = (v: string): number[] => {
    const core = v.split("-")[0] ?? "";
    return core.split(".").map((n) => Number.parseInt(n, 10) || 0);
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  }
  return !a.includes("-");
}

/** Walks up from a resolved entry file to the package.json named `name`. */
function packageJsonOf(
  entry: string,
  name: string,
): { version: string } | null {
  let dir = dirname(entry);
  for (let i = 0; i < 8; i++) {
    try {
      const pkg = JSON.parse(
        readFileSync(join(dir, "package.json"), "utf8"),
      ) as {
        name?: unknown;
        version?: unknown;
      };
      if (pkg.name === name && typeof pkg.version === "string") {
        return { version: pkg.version };
      }
    } catch {
      // keep walking
    }
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

/** Resolves a package from the project dir first, then from the agent package. */
export function resolveFrom(root: string, name: string): string | null {
  const bases = [
    createRequire(join(root, "package.json")),
    createRequire(import.meta.url),
  ];
  for (const req of bases) {
    try {
      return req.resolve(name);
    } catch {
      // try the next base
    }
  }
  return null;
}

export type ModuleImporter = (url: string) => Promise<unknown>;

/**
 * Loads the optional nwr voice stack with `import()`; nothing here is reachable from
 * the package root. Fails with `VOICE_DEPS_MISSING` naming every package that is
 * missing or older than the SDK floor.
 */
export async function loadVoiceStack(
  root: string,
  importer: ModuleImporter = (u) => import(u),
): Promise<VoiceStack> {
  const missing: string[] = [];
  const loaded = new Map<string, unknown>();
  let sdkVersion = "";
  for (const name of VOICE_PACKAGES) {
    const entry = resolveFrom(root, name);
    if (!entry) {
      missing.push(name);
      continue;
    }
    if (name === "@node-webrtc-rust/sdk") {
      const v = packageJsonOf(entry, name)?.version ?? "";
      if (!v || !versionAtLeast(v, MIN_SDK_VERSION)) {
        missing.push(name);
        continue;
      }
      sdkVersion = v;
      continue;
    }
    try {
      loaded.set(name, await importer(pathToFileURL(entry).href));
    } catch {
      missing.push(name);
    }
  }
  if (missing.length > 0) throw new VoiceDepsMissingError(missing);
  return {
    helpers: loaded.get("@node-webrtc-rust/helpers") as Helpers,
    signaling: loaded.get("@node-webrtc-rust/signaling") as Signaling,
    catalog: loaded.get("@node-webrtc-rust/voice-catalog") as VoiceCatalog,
    sdkVersion,
  };
}
