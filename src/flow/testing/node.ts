import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { FlowMocks } from "../core/index.js";
import { createNodeEffects } from "../effects-node.js";
import type { FlowTestHttp } from "./run.js";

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
  /** Rewrites a request URL that starts with a key to start with its value (e.g. a production origin to a local test server). */
  baseUrl?: Record<string, string>;
}

/**
 * The runtime's http node effect, with the global `fetch` looked up on every
 * call so nock (14+) and msw can intercept it.
 */
export function realHttp(opts: RealHttpOptions = {}): FlowTestHttp {
  const only = opts.only ? new Set(opts.only) : undefined;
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
        let url = req.url;
        for (const [from, to] of Object.entries(opts.baseUrl ?? {}))
          if (url.startsWith(from)) {
            url = to + url.slice(from.length);
            break;
          }
        return fx.http({ ...req, url }, signal);
      };
    },
  };
}
