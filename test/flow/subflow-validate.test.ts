import { describe, expect, it } from "vitest";
import { validateFlow } from "../../src/flow/core/index.js";

const MODELS = {
  default: {
    provider: "openrouter",
    model: "amazon/nova-micro-v1",
    apiKeySecret: "AGENT_OPENROUTER_API_KEY",
  },
};

/** Main flow + isolated, looped, shared and error-handler sub-flows. */
function subFlow(): any {
  return {
    version: 1,
    start: "hi",
    models: MODELS,
    variables: {
      customerId: { type: "string" },
      rounds: { type: "number" },
    },
    errorSubflow: "oops",
    nodes: [
      { id: "hi", type: "speak", text: "Hello", next: "collect" },
      {
        id: "collect",
        type: "subflow",
        flow: "collectAddress",
        inputs: { addr: "{{customerId}}" },
        outputs: { customerId: "result" },
        next: "again",
      },
      {
        id: "again",
        type: "loop",
        flow: "step",
        times: "{{rounds}}",
        until: { all: [{ var: "customerId", op: "exists" }] },
        next: "shared",
      },
      { id: "shared", type: "subflow", flow: "common", next: "bye" },
      { id: "bye", type: "end", reason: "done" },
    ],
    subflows: {
      collectAddress: {
        start: "ask",
        inputs: { addr: { type: "string", required: true } },
        variables: { result: { type: "string" } },
        outputs: ["result"],
        nodes: [
          { id: "ask", type: "speak", text: "Address {{addr}}?", next: "keep" },
          { id: "keep", type: "set", assign: { result: "x" }, next: "back" },
          { id: "back", type: "exit" },
        ],
      },
      step: {
        start: "say",
        nodes: [
          {
            id: "say",
            type: "speak",
            text: "Pass {{loop.index}}",
            next: "back",
          },
          { id: "back", type: "exit" },
        ],
        shareVariables: true,
      },
      common: {
        start: "mark",
        shareVariables: true,
        nodes: [
          {
            id: "mark",
            type: "set",
            assign: { customerId: "c1" },
            next: "back",
          },
          { id: "back", type: "exit" },
        ],
      },
      oops: {
        start: "sorry",
        nodes: [
          {
            id: "sorry",
            type: "speak",
            text: "Error {{lastError.code}}",
            next: "stop",
          },
          { id: "stop", type: "end", reason: "flow_error" },
        ],
      },
    },
  };
}

function expectError(
  mut: (f: any) => void,
  code: string,
  nodeId: string | undefined,
  path: string,
): void {
  const f = subFlow();
  mut(f);
  const r = validateFlow(f);
  const hit = r.errors.find((e) => e.code === code);
  expect(hit, JSON.stringify(r.errors)).toBeDefined();
  expect(hit!.nodeId).toBe(nodeId);
  expect(hit!.path).toBe(path);
}

describe("sub-flow validation", () => {
  it("accepts isolated, looped, shared and error sub-flows", () => {
    const r = validateFlow(subFlow());
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.warnings).toEqual([]);
  });

  it("accepts a nested call and a literal loop count", () => {
    const f = subFlow();
    f.subflows.collectAddress.nodes[1] = {
      id: "keep",
      type: "subflow",
      flow: "deeper",
      next: "back",
    };
    f.subflows.deeper = {
      start: "x",
      nodes: [{ id: "x", type: "exit" }],
    };
    f.nodes[2].times = 100;
    expect(validateFlow(f).errors).toEqual([]);
  });

  it("FLOW_LOOP_TIMES: number out of range", () => {
    expectError(
      (f) => (f.nodes[2].times = 101),
      "FLOW_LOOP_TIMES",
      "again",
      "/nodes/2/times",
    );
    expectError(
      (f) => (f.nodes[2].times = 0),
      "FLOW_LOOP_TIMES",
      "again",
      "/nodes/2/times",
    );
  });

  it("FLOW_LOOP_TIMES: not a declared number variable", () => {
    expectError(
      (f) => (f.nodes[2].times = "{{customerId}}"),
      "FLOW_LOOP_TIMES",
      "again",
      "/nodes/2/times",
    );
    expectError(
      (f) => (f.nodes[2].times = "{{nope}}"),
      "FLOW_LOOP_TIMES",
      "again",
      "/nodes/2/times",
    );
    expectError(
      (f) => (f.nodes[2].times = "3 {{rounds}}"),
      "FLOW_LOOP_TIMES",
      "again",
      "/nodes/2/times",
    );
  });

  it("loop follows the call rules", () => {
    expectError(
      (f) => (f.nodes[2].flow = "gone"),
      "FLOW_SUBFLOW_UNKNOWN",
      "again",
      "/nodes/2/flow",
    );
    expectError(
      (f) => (f.nodes[2].flow = "collectAddress"),
      "FLOW_SUBFLOW_INPUT_MISSING",
      "again",
      "/nodes/2/inputs",
    );
  });

  it("FLOW_SUBFLOW_UNKNOWN: call and errorSubflow", () => {
    expectError(
      (f) => (f.nodes[1].flow = "gone"),
      "FLOW_SUBFLOW_UNKNOWN",
      "collect",
      "/nodes/1/flow",
    );
    expectError(
      (f) => (f.errorSubflow = "gone"),
      "FLOW_SUBFLOW_UNKNOWN",
      undefined,
      "/errorSubflow",
    );
  });

  it("FLOW_EXIT_IN_MAIN", () => {
    expectError(
      (f) => f.nodes.push({ id: "out", type: "exit" }),
      "FLOW_EXIT_IN_MAIN",
      "out",
      "/nodes/5",
    );
  });

  it("FLOW_UNKNOWN_TARGET: a sub-flow cannot target a main node", () => {
    expectError(
      (f) => (f.subflows.collectAddress.nodes[0].next = "bye"),
      "FLOW_UNKNOWN_TARGET",
      "collectAddress/ask",
      "/subflows/collectAddress/nodes/0/next",
    );
  });

  it("FLOW_UNKNOWN_TARGET: start and onError stay inside the sub-flow", () => {
    expectError(
      (f) => (f.subflows.collectAddress.start = "hi"),
      "FLOW_START_MISSING",
      undefined,
      "/subflows/collectAddress/start",
    );
    expectError(
      (f) => (f.subflows.collectAddress.onError = "hi"),
      "FLOW_UNKNOWN_TARGET",
      undefined,
      "/subflows/collectAddress/onError",
    );
  });

  it("FLOW_UNKNOWN_TARGET: a main node cannot target a sub-flow node", () => {
    expectError(
      (f) => (f.nodes[0].next = "ask"),
      "FLOW_UNKNOWN_TARGET",
      "hi",
      "/nodes/0/next",
    );
  });

  it("FLOW_SUBFLOW_CYCLE: self call and mutual call", () => {
    expectError(
      (f) => {
        f.subflows.step.nodes[0] = {
          id: "say",
          type: "subflow",
          flow: "step",
          next: "back",
        };
      },
      "FLOW_SUBFLOW_CYCLE",
      undefined,
      "/subflows/step",
    );
    expectError(
      (f) => {
        f.subflows.collectAddress.nodes[1] = {
          id: "keep",
          type: "subflow",
          flow: "step",
          next: "back",
        };
        f.subflows.step.nodes[0] = {
          id: "say",
          type: "loop",
          flow: "collectAddress",
          times: 2,
          inputs: { addr: "a" },
          next: "back",
        };
      },
      "FLOW_SUBFLOW_CYCLE",
      undefined,
      "/subflows/collectAddress",
    );
  });

  it("FLOW_SUBFLOW_INPUT_UNKNOWN / FLOW_SUBFLOW_INPUT_MISSING", () => {
    expectError(
      (f) => (f.nodes[1].inputs.zip = "1"),
      "FLOW_SUBFLOW_INPUT_UNKNOWN",
      "collect",
      "/nodes/1/inputs/zip",
    );
    expectError(
      (f) => delete f.nodes[1].inputs.addr,
      "FLOW_SUBFLOW_INPUT_MISSING",
      "collect",
      "/nodes/1/inputs",
    );
  });

  it("a required input with a default may be left out", () => {
    const f = subFlow();
    f.subflows.collectAddress.inputs.addr.default = "none";
    delete f.nodes[1].inputs.addr;
    expect(validateFlow(f).errors).toEqual([]);
  });

  it("FLOW_SUBFLOW_OUTPUT_UNKNOWN: output name and caller variable", () => {
    expectError(
      (f) => (f.nodes[1].outputs.customerId = "other"),
      "FLOW_SUBFLOW_OUTPUT_UNKNOWN",
      "collect",
      "/nodes/1/outputs/customerId",
    );
    expectError(
      (f) => (f.nodes[1].outputs = { ghost: "result" }),
      "FLOW_SUBFLOW_OUTPUT_UNKNOWN",
      "collect",
      "/nodes/1/outputs/ghost",
    );
  });

  it("FLOW_SUBFLOW_SHARED_FIELDS: on the sub-flow and on the call", () => {
    expectError(
      (f) => (f.subflows.common.inputs = { a: { type: "string" } }),
      "FLOW_SUBFLOW_SHARED_FIELDS",
      undefined,
      "/subflows/common/inputs",
    );
    expectError(
      (f) => (f.nodes[3].inputs = { a: "1" }),
      "FLOW_SUBFLOW_SHARED_FIELDS",
      "shared",
      "/nodes/3/inputs",
    );
    expectError(
      (f) => (f.nodes[3].outputs = { customerId: "x" }),
      "FLOW_SUBFLOW_SHARED_FIELDS",
      "shared",
      "/nodes/3/outputs",
    );
  });

  it("FLOW_SUBFLOW_SHARED_CALLER: isolated calls shared", () => {
    expectError(
      (f) => {
        f.subflows.collectAddress.nodes[1] = {
          id: "keep",
          type: "subflow",
          flow: "common",
          next: "back",
        };
      },
      "FLOW_SUBFLOW_SHARED_CALLER",
      "collectAddress/keep",
      "/subflows/collectAddress/nodes/1/flow",
    );
  });

  it("FLOW_ERROR_SUBFLOW_EXIT: the error sub-flow cannot return", () => {
    expectError(
      (f) => (f.subflows.oops.nodes[1] = { id: "stop", type: "exit" }),
      "FLOW_ERROR_SUBFLOW_EXIT",
      "oops/stop",
      "/subflows/oops/nodes/1",
    );
  });

  it("FLOW_ERROR_SUBFLOW_INPUTS: required input without default", () => {
    expectError(
      (f) => (f.errorSubflow = "collectAddress"),
      "FLOW_ERROR_SUBFLOW_INPUTS",
      undefined,
      "/errorSubflow",
    );
  });

  it("FLOW_UNKNOWN_VARIABLE: isolated scopes see only their own variables", () => {
    expectError(
      (f) => (f.subflows.collectAddress.nodes[0].text = "{{customerId}}"),
      "FLOW_UNKNOWN_VARIABLE",
      "collectAddress/ask",
      "/subflows/collectAddress/nodes/0/text",
    );
  });

  it("shared scopes see the main variables; lastError.code and loop.index are built in", () => {
    const f = subFlow();
    f.subflows.common.nodes[0].assign = { customerId: "{{customerId}}" };
    expect(validateFlow(f).errors).toEqual([]);
  });

  it("an error node in a sub-flow needs no error target", () => {
    const f = subFlow();
    f.subflows.step.nodes[0] = {
      id: "say",
      type: "mcp",
      source: "service",
      tool: "t",
      next: "back",
    };
    expect(validateFlow(f).errors).toEqual([]);
  });

  it("a main-flow error node needs onError, a flow handler or errorSubflow", () => {
    const f = subFlow();
    f.nodes[0] = {
      id: "hi",
      type: "mcp",
      source: "service",
      tool: "t",
      next: "collect",
    };
    expect(validateFlow(f).errors).toEqual([]);
    delete f.errorSubflow;
    const r = validateFlow(f);
    expect(r.errors.map((e) => e.code)).toContain("FLOW_MISSING_ERROR_TARGET");
  });

  it("FLOW_ERROR_UNHANDLED: call without any handler is a warning", () => {
    const f = subFlow();
    delete f.errorSubflow;
    f.subflows.oops.start = "sorry";
    const r = validateFlow(f);
    expect(r.errors).toEqual([]);
    const w = r.warnings.filter((x) => x.code === "FLOW_ERROR_UNHANDLED");
    expect(w.map((x) => x.nodeId).sort()).toEqual([
      "again",
      "collect",
      "shared",
    ]);
    f.nodes[1].onError = "bye";
    f.nodes[2].onError = "bye";
    f.nodes[3].onError = "bye";
    expect(
      validateFlow(f).warnings.filter((x) => x.code === "FLOW_ERROR_UNHANDLED"),
    ).toEqual([]);
  });

  it("FLOW_SUBFLOW_UNUSED: warning, not an error", () => {
    const f = subFlow();
    f.subflows.spare = { start: "x", nodes: [{ id: "x", type: "exit" }] };
    const r = validateFlow(f);
    expect(r.ok).toBe(true);
    expect(r.warnings).toContainEqual({
      code: "FLOW_SUBFLOW_UNUSED",
      message: expect.any(String),
      path: "/subflows/spare",
    });
  });

  it("a sub-flow node reports unreachable nodes with the qualified id", () => {
    expectError(
      (f) => f.subflows.step.nodes.push({ id: "lost", type: "exit" }),
      "FLOW_UNREACHABLE",
      "step/lost",
      "/subflows/step/nodes/2",
    );
  });

  it("schema: bad sub-flow name and unknown key", () => {
    const f = subFlow();
    f.subflows["bad name"] = f.subflows.step;
    expect(validateFlow(f).errors.map((e) => e.code)).toContain("FLOW_SCHEMA");
    const g = subFlow();
    g.subflows.step.extra = 1;
    expect(validateFlow(g).errors.map((e) => e.code)).toContain("FLOW_SCHEMA");
  });

  it("old flows without subflows are unchanged", () => {
    const f = {
      version: 1,
      start: "a",
      models: MODELS,
      nodes: [{ id: "a", type: "end", reason: "done" }],
    };
    const r = validateFlow(f);
    expect(r.ok).toBe(true);
    expect(r.warnings).toEqual([]);
  });

  it("D1: lastError.code and lastError.node resolve; error.code does not", () => {
    const f = subFlow();
    f.subflows.oops.nodes[0].text = "{{lastError.code}} {{lastError.node}}";
    expect(validateFlow(f).errors).toEqual([]);
    expectError(
      (g) => (g.subflows.oops.nodes[0].text = "{{error.code}}"),
      "FLOW_UNKNOWN_VARIABLE",
      "oops/sorry",
      "/subflows/oops/nodes/0/text",
    );
  });

  it("D1: FLOW_VARIABLE_RESERVED for a declared lastError", () => {
    expectError(
      (f) => (f.variables.lastError = { type: "string" }),
      "FLOW_VARIABLE_RESERVED",
      undefined,
      "/variables/lastError",
    );
    expectError(
      (f) =>
        (f.subflows.collectAddress.variables.lastError = { type: "string" }),
      "FLOW_VARIABLE_RESERVED",
      undefined,
      "/subflows/collectAddress/variables/lastError",
    );
  });

  it("D2: loop.index in the main flow is an error", () => {
    expectError(
      (f) => (f.nodes[0].text = "{{loop.index}}"),
      "FLOW_LOOP_VAR_OUTSIDE_LOOP",
      "hi",
      "/nodes/0/text",
    );
  });

  it("D2: loop.index in a sub-flow no loop calls is a warning", () => {
    const f = subFlow();
    f.subflows.collectAddress.nodes[0].text = "{{loop.count}}";
    const r = validateFlow(f);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toContainEqual({
      code: "FLOW_LOOP_VAR_OUTSIDE_LOOP",
      message: expect.any(String),
      path: "/subflows/collectAddress/nodes/0/text",
      nodeId: "collectAddress/ask",
    });
  });

  it("D2: loop.index in a loop-called sub-flow is fine", () => {
    const r = validateFlow(subFlow());
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
  });

  it("D3: sub-flow rules are scope-checked", () => {
    const rules = { all: [{ var: "customerId", op: "exists" }] };
    expectError(
      (f) => {
        f.subflows.collectAddress.nodes[1] = {
          id: "keep",
          type: "condition",
          rules,
          then: "back",
          else: "back",
        };
      },
      "FLOW_UNKNOWN_VARIABLE",
      "collectAddress/keep",
      "/subflows/collectAddress/nodes/1/rules/all/0/var",
    );
    expectError(
      (f) => {
        f.subflows.collectAddress.nodes[1] = {
          id: "keep",
          type: "decision",
          branches: [{ id: "b", rules, next: "back" }],
          default: "back",
        };
      },
      "FLOW_UNKNOWN_VARIABLE",
      "collectAddress/keep",
      "/subflows/collectAddress/nodes/1/branches/0/rules/all/0/var",
    );
    // pass: a declared local
    const f = subFlow();
    f.subflows.collectAddress.nodes[1] = {
      id: "keep",
      type: "condition",
      rules: { all: [{ var: "result", op: "exists" }] },
      then: "back",
      else: "back",
    };
    expect(validateFlow(f).errors).toEqual([]);
  });

  it("D3: loop until is scope-checked in the caller scope", () => {
    expectError(
      (f) => (f.nodes[2].until = { any: [{ var: "ghost", op: "exists" }] }),
      "FLOW_UNKNOWN_VARIABLE",
      "again",
      "/nodes/2/until/any/0/var",
    );
  });

  it("D3: an old main-flow rule naming an undeclared variable stays ok", () => {
    const f = {
      version: 1,
      start: "c",
      models: MODELS,
      nodes: [
        {
          id: "c",
          type: "condition",
          rules: { all: [{ var: "undeclared", op: "exists" }] },
          then: "e",
          else: "e",
        },
        { id: "e", type: "end", reason: "done" },
      ],
    };
    const r = validateFlow(f);
    expect(r.ok).toBe(true);
    expect(r.errors).toEqual([]);
  });

  it("D4: outputs must name the sub-flow's own inputs or variables", () => {
    expectError(
      (f) => f.subflows.collectAddress.outputs.push("ghost"),
      "FLOW_SUBFLOW_OUTPUT_UNKNOWN",
      undefined,
      "/subflows/collectAddress/outputs/1",
    );
    const f = subFlow();
    f.subflows.collectAddress.outputs.push("addr");
    expect(validateFlow(f).errors).toEqual([]);
  });
});

describe("FLOW_SUBFLOW_ID_CLASH", () => {
  const httpNode = (id: string, next = "back"): any => ({
    id,
    type: "http",
    method: "GET",
    url: "https://api.example.com/x",
    next,
    onError: next,
  });
  const withMainHttp = (): any => {
    const f = subFlow();
    f.nodes.splice(1, 0, { ...httpNode("fetch", "collect") });
    f.nodes[0].next = "fetch";
    return f;
  };

  it("a shared sub-flow reusing a main id is an error at its node", () => {
    const f = withMainHttp();
    f.subflows.common.nodes.splice(0, 1, httpNode("fetch"));
    f.subflows.common.start = "fetch";
    const r = validateFlow(f);
    const hit = r.errors.find((e) => e.code === "FLOW_SUBFLOW_ID_CLASH");
    expect(hit?.nodeId).toBe("common/fetch");
    expect(hit?.path).toBe("/subflows/common/nodes/0/id");
  });

  it("an isolated sub-flow may reuse a main id", () => {
    const f = withMainHttp();
    f.subflows.collectAddress.nodes.splice(1, 0, httpNode("fetch", "keep"));
    f.subflows.collectAddress.nodes[0].next = "fetch";
    const r = validateFlow(f);
    expect(r.errors).toEqual([]);
  });

  it("two shared sub-flows with the same id is an error", () => {
    const f = subFlow();
    f.subflows.common.nodes.splice(0, 1, httpNode("dup"));
    f.subflows.common.start = "dup";
    f.subflows.step.nodes.splice(0, 1, httpNode("dup"));
    f.subflows.step.start = "dup";
    const r = validateFlow(f);
    expect(
      r.errors.filter((e) => e.code === "FLOW_SUBFLOW_ID_CLASH").length,
    ).toBe(1);
  });
  it("FLOW_LANGUAGE_INVALID: a literal that is not ISO 639-1", () => {
    expectError(
      (f) => (f.nodes[1].language = "spanish"),
      "FLOW_LANGUAGE_INVALID",
      "collect",
      "/nodes/1/language",
    );
  });

  it("accepts an ISO literal and one {{variable}} language", () => {
    const f = subFlow();
    f.variables.lang = { type: "string" };
    f.nodes[1].language = "es";
    f.nodes[2].language = "{{lang}}";
    expect(validateFlow(f).errors).toEqual([]);
  });

  it("FLOW_LANGUAGE_INVALID: a translations key that is not ISO 639-1", () => {
    expectError(
      (f) => (f.nodes[0].translations = { ES: "Hola" }),
      "FLOW_LANGUAGE_INVALID",
      "hi",
      "/nodes/0/translations/ES",
    );
  });

  it("FLOW_TRANSLATION_EMPTY: an empty translation is a warning", () => {
    const f = subFlow();
    f.nodes[0].translations = { es: " " };
    const r = validateFlow(f);
    expect(r.errors).toEqual([]);
    expect(r.warnings.map((w) => w.code)).toContain("FLOW_TRANSLATION_EMPTY");
  });
});
