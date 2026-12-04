// Type-only fixture: checked by `npm run typecheck` (tsconfig.test.json).
import { expect } from "expect";
import "../../../src/flow/testing/jest.js";
import type { FlowTestRun } from "../../../src/flow/testing/index.js";

declare const run: FlowTestRun;

expect(run).toHaveVisited("a");
expect(run).toHaveSaid(/x/);
expect(run).toHaveVar("v", 1);
// @ts-expect-error toHaveVisited takes a node id or ids
expect(run).toHaveVisited(42);
