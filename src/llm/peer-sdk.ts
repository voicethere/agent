import { LlmProviderError } from "./types.js";

/**
 * The vendor SDKs are optional peer dependencies of `@voicethere/agent`. Each pin here is
 * the `peerDependencies` pin in package.json (a test keeps them equal).
 */
export const OPTIONAL_PEER_SDK_VERSIONS = {
  openai: "7.43.0",
  "@anthropic-ai/sdk": "1.3.0",
  "@google/genai": "2.31.0",
} as const;

export type OptionalPeerSdk = keyof typeof OPTIONAL_PEER_SDK_VERSIONS;

/** A provider was used, but the vendor SDK it is served by is not installed. */
export class LlmProviderSdkMissingError extends LlmProviderError {
  readonly packageName: OptionalPeerSdk;

  constructor(packageName: OptionalPeerSdk, provider: string) {
    super(
      "LLM_BAD_REQUEST",
      `The ${provider} provider needs the "${packageName}" package, which is not installed. ` +
        `Install it next to @voicethere/agent: npm install ${packageName}@${OPTIONAL_PEER_SDK_VERSIONS[packageName]}`,
    );
    this.name = "LlmProviderSdkMissingError";
    this.packageName = packageName;
  }
}

function isPackageNotFound(err: unknown, packageName: string): boolean {
  if (typeof err !== "object" || err === null) return false;
  const code = (err as { code?: unknown }).code;
  const message = String((err as { message?: unknown }).message ?? "");
  return (
    (code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND") &&
    message.includes(`'${packageName}'`)
  );
}

/**
 * Loads an optional vendor SDK when a provider first needs it. `load` must be a literal
 * `() => import("<package>")` so a bundler sees the specifier. A missing package becomes
 * `LlmProviderSdkMissingError`, which names the package to install; any other failure is
 * rethrown as it is.
 */
export async function loadPeerSdk<T>(
  packageName: OptionalPeerSdk,
  provider: string,
  load: () => Promise<T>,
): Promise<T> {
  try {
    return await load();
  } catch (err) {
    if (isPackageNotFound(err, packageName)) {
      throw new LlmProviderSdkMissingError(packageName, provider);
    }
    throw err;
  }
}

/** Caches the first successful load; a failed load is tried again on the next call. */
export function lazy<T>(make: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined;
  return () => {
    if (!pending) {
      const p = make();
      pending = p;
      p.catch(() => {
        if (pending === p) pending = undefined;
      });
    }
    return pending;
  };
}
