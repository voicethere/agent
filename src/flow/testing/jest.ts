/**
 * `import "@voicethere/agent/flow/testing/jest"` registers the flow matchers
 * on the global `expect` (jest, or vitest with `globals: true`). Under vitest
 * without globals, call `registerFlowMatchers(expect)` with the imported `expect`.
 * In the matcher message for `.not`, the text says what was not expected.
 */
import type {} from "expect";
import type {} from "vitest";
import {
  matchEndedWith,
  matchHandledError,
  matchSaid,
  matchUnhandledError,
  matchVar,
  matchVisited,
  type MatchResult,
  type MatcherRun,
} from "./matchers.js";

type Ctx = object;
const out = (_c: Ctx, r: MatchResult) => ({
  pass: r.pass,
  message: () => r.message,
});

export const flowMatchers = {
  toHaveVisited(this: Ctx, run: MatcherRun, ids: string | string[]) {
    return out(this, matchVisited(run.path, ids));
  },
  toHaveSaid(this: Ctx, run: MatcherRun, expected: string | RegExp) {
    return out(this, matchSaid(run.replies, expected));
  },
  toHaveEndedWith(this: Ctx, run: MatcherRun, reason: string) {
    return out(this, matchEndedWith(run.ended, reason));
  },
  toHaveHandledError(
    this: Ctx,
    run: MatcherRun,
    nodeId: string,
    code?: string,
  ) {
    return out(this, matchHandledError(run.errors, nodeId, code));
  },
  toHaveUnhandledError(this: Ctx, run: MatcherRun, code?: string) {
    return out(this, matchUnhandledError(run.errors, code));
  },
  toHaveVar(
    this: Ctx,
    run: MatcherRun,
    name: string,
    ...value: [] | [unknown]
  ) {
    return out(this, matchVar(run.vars, name, ...value));
  },
};

export function registerFlowMatchers(expectFn: {
  extend(m: object): void;
}): void {
  expectFn.extend(flowMatchers);
}

// Without a global `expect` (vitest without globals) nothing is registered;
// call `registerFlowMatchers(expect)` yourself.
const g = (globalThis as { expect?: { extend?: (m: object) => void } }).expect;
if (g && typeof g.extend === "function")
  registerFlowMatchers(g as { extend(m: object): void });

export interface FlowMatchers<R = unknown> {
  toHaveVisited(ids: string | string[]): R;
  toHaveSaid(expected: string | RegExp): R;
  toHaveEndedWith(reason: string): R;
  toHaveHandledError(nodeId: string, code?: string): R;
  toHaveUnhandledError(code?: string): R;
  toHaveVar(name: string, value?: unknown): R;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace jest {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    interface Matchers<R, T = {}> extends FlowMatchers<R> {}
  }
}

// Jest's documented form; covers `import { expect } from "@jest/globals"`.
declare module "expect" {
  interface AsymmetricMatchers extends FlowMatchers<void> {}
  interface Matchers<R> extends FlowMatchers<R> {}
}

declare module "vitest" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  interface Assertion<T = any> extends FlowMatchers<T> {}
  interface AsymmetricMatchersContaining extends FlowMatchers {}
}
