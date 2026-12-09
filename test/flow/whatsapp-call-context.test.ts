import { describe, expect, it } from "vitest";
import { validateFlow } from "../../src/flow/core/index.js";
import { createFlowAgent } from "../../src/flow/create-flow-agent.js";
import { flush, makeHarness } from "./harness.js";

const spoken = (h: ReturnType<typeof makeHarness>) =>
  h.speaks.map((x) => x.text);

const model = { provider: "openrouter", model: "m", apiKeySecret: "AGENT_K" };

function doc(): any {
  return {
    version: 1,
    start: "a",
    models: { default: model },
    nodes: [
      {
        id: "a",
        type: "speak",
        text: "p=[{{session.provider}}] n=[{{session.caller_number}}]",
        next: "fin",
      },
      { id: "fin", type: "end", reason: "ok" },
    ],
  };
}

async function run(ctx: Record<string, unknown>): Promise<string[]> {
  const h = makeHarness();
  const handlers = createFlowAgent({
    flow: doc(),
    provider: {} as any,
    env: () => ({ AGENT_K: "k" }),
    effectsFactory: () => h.effects,
  });
  handlers.onSessionStart!({
    sessionId: "s1",
    env: {},
    channel: "webrtc",
    ...ctx,
  } as any);
  await flush();
  return spoken(h);
}

describe("whatsapp call context in flows", () => {
  it("a flow that references the builtins validates", () => {
    expect(validateFlow(doc()).ok).toBe(true);
  });

  it("session.provider and session.caller_number come from whatsappCall", async () => {
    expect(
      await run({ whatsappCall: { callId: "wacid.1", from: "****1234" } }),
    ).toEqual(["p=[whatsapp] n=[****1234]"]);
  });

  it("both are empty without whatsappCall", async () => {
    expect(await run({})).toEqual(["p=[] n=[]"]);
  });
});
