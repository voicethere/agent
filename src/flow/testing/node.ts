import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { FlowMocks } from "../core/index.js";
import { createNodeEffects } from "../effects-node.js";
import type { FlowTestHttp } from "./run.js";

/** Wall-clock bound of a real call when the request carries no `timeoutMs`. */
export const DEFAULT_HTTP_TIMEOUT_MS = 10_000;

export const FLOW_FILE = "voicethere.flow.json";
export const MOCKS_FILE = "voicethere.flow.mocks.json";

/** Reads `voicethere.flow.json` and `voicethere.flow.mocks.json` (missing mocks: none). */
export function loadFlowFiles(dir: string = process.cwd()): {
  flow: unknown;
  mocks: FlowMocks;
} {
  const flow: unknown = JSON.parse(readFileSync(join(dir, FLOW_FILE), "utf8"));
  const mp = join(dir, MOCKS_FILE);
  const mocks: FlowMocks = existsSync(mp)
    ? (JSON.parse(readFileSync(mp, "utf8")) as FlowMocks)
    : { version: 1, nodes: {} };
  return { flow, mocks };
}

export interface RealHttpOptions {
  /** Node ids that call out for real; every other http node keeps its mock. Default: all. */
  only?: string[];
  /** Keys are origins (e.g. `https://api.example.com`). A request to exactly that origin is sent to the value instead (e.g. a local test server); path and query are kept. */
  baseUrl?: Record<string, string>;
}

/**
 * The runtime's http node effect, with the global `fetch` looked up on every
 * call so nock (14+) and msw can intercept it.
 */
export function realHttp(opts: RealHttpOptions = {}): FlowTestHttp {
  const only = opts.only ? new Set(opts.only) : undefined;
  const rewrites = Object.entries(opts.baseUrl ?? {}).map(
    ([from, to]) => [new URL(from).origin, to.replace(/\/+$/, "")] as const,
  );
  const fx = createNodeEffects({
    sessionId: "flow-test",
    env: process.env,
    providerFor: () => {
      throw new Error("realHttp serves http nodes only");
    },
    log: () => {},
    fetchImpl: (input, init) => globalThis.fetch(input, init),
  });
  return {
    forNode(nodeId) {
      if (only && !only.has(nodeId)) return undefined;
      return (req, signal) => {
        const u = new URL(req.url);
        const hit = rewrites.find(([o]) => o === u.origin);
        const url = hit ? hit[1] + u.pathname + u.search : req.url;
        // The node's own timeout runs on the virtual clock, which stands still
        // while a call is in flight, so bound the call by wall-clock time.
        // `createNodeEffects` maps an aborted signal to HTTP_TIMEOUT.
        const ms = req.timeoutMs > 0 ? req.timeoutMs : DEFAULT_HTTP_TIMEOUT_MS;
        return fx.http(
          { ...req, url },
          AbortSignal.any([signal, AbortSignal.timeout(ms)]),
        );
      };
    },
  };
}
