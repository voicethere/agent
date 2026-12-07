import { afterEach, describe, expect, it } from "vitest";
import {
  FLOW_TOOL_CAPTURE_KEY,
  FlowToolCaptureDone,
  createFlowAgent,
} from "../../src/flow/create-flow-agent.js";
import { openai } from "../../src/llm/openai.js";
import { baseFlow } from "./fixtures.js";

const g = globalThis as Record<symbol, unknown>;

afterEach(() => {
  delete g[FLOW_TOOL_CAPTURE_KEY];
});

const tool = (name: string) => ({
  name,
  description: "d",
  inputSchema: {},
  handler: async () => "handler result",
});

describe("createFlowAgent tool capture hook", () => {
  it("without a hook it returns handlers as before", () => {
    const handlers = createFlowAgent({
      flow: baseFlow(),
      tools: [tool("a")],
      providers: [openai],
    });
    expect(handlers.flow).toBe(true);
  });

  it("with a hook it receives only the names and throws FlowToolCaptureDone", () => {
    const seen: unknown[] = [];
    g[FLOW_TOOL_CAPTURE_KEY] = (names: unknown) => seen.push(names);
    expect(() =>
      createFlowAgent({ flow: baseFlow(), tools: [tool("a"), tool("b")] }),
    ).toThrow(FlowToolCaptureDone);
    expect(seen).toEqual([["a", "b"]]);
  });

  it("with a hook and no tools it receives an empty list", () => {
    const seen: unknown[] = [];
    g[FLOW_TOOL_CAPTURE_KEY] = (names: unknown) => seen.push(names);
    expect(() => createFlowAgent({ flow: baseFlow() })).toThrow(
      FlowToolCaptureDone,
    );
    expect(seen).toEqual([[]]);
  });
});
