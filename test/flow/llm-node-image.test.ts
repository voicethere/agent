import { describe, expect, it } from "vitest";
import type { FlowLlmCall } from "../../src/flow/core/index.js";
import { runLlmNode } from "../../src/flow/llm-node.js";
import { LlmProviderError } from "../../src/llm/types.js";
import type {
  LlmProvider,
  LlmRequest,
  LlmStreamEvent,
} from "../../src/llm/types.js";

type Step =
  LlmStreamEvent[] | Error | { events: LlmStreamEvent[]; then: Error };

function provider(steps: Step[]): LlmProvider & { requests: LlmRequest[] } {
  const requests: LlmRequest[] = [];
  let n = 0;
  return {
    id: "openai",
    requests,
    async *stream(req) {
      requests.push(
        structuredClone({ ...req, signal: undefined }) as LlmRequest,
      );
      const step = steps[Math.min(n, steps.length - 1)]!;
      n += 1;
      if (step instanceof Error) throw step;
      if (Array.isArray(step)) {
        for (const ev of step) yield ev;
        return;
      }
      for (const ev of step.events) yield ev;
      throw step.then;
    },
  };
}

const ok = (text: string): LlmStreamEvent[] => [
  { type: "done", stopReason: "end", text, toolCalls: [] },
];

const IMAGE = { mimeType: "image/jpeg", data: new Uint8Array([1, 2, 3]) };

function call(images = true): FlowLlmCall {
  return {
    model: { provider: "openai", model: "m", apiKeySecret: "AGENT_K" },
    system: "sys",
    messages: [
      {
        role: "user",
        text: "[Photo] look",
        ...(images ? { images: [IMAGE] } : {}),
      },
    ],
    tools: "none",
    speak: false,
  };
}

async function run(
  p: LlmProvider,
  c: FlowLlmCall,
  logs: { message: string; fields: Record<string, unknown> }[] = [],
) {
  const out: any[] = [];
  let error: unknown;
  try {
    for await (const ev of runLlmNode(
      p,
      undefined,
      c,
      new AbortController().signal,
      {
        sessionId: "s1",
        log: (_level, message, fields) => logs.push({ message, fields }),
      },
    ))
      out.push(ev);
  } catch (e) {
    error = e;
  }
  return { out, error };
}

const refusal = (status: number) =>
  new LlmProviderError("LLM_BAD_REQUEST", "no images", status);

describe("runLlmNode photo fallback", () => {
  it("sends the image as given on the first call", async () => {
    const p = provider([ok("fine")]);
    await run(p, call());
    expect(p.requests).toHaveLength(1);
    const m = p.requests[0]!.messages[0] as any;
    expect(m.images).toHaveLength(1);
    expect(m.images[0].mimeType).toBe("image/jpeg");
  });

  it("a 404 on the first call repeats once without the image, with a note, one warning", async () => {
    const p = provider([refusal(404), ok("fine")]);
    const logs: { message: string; fields: Record<string, unknown> }[] = [];
    const { out, error } = await run(p, call(), logs);
    expect(error).toBeUndefined();
    expect(p.requests).toHaveLength(2);
    const second = p.requests[1]!.messages[0] as any;
    expect(second.images).toBeUndefined();
    expect(second.text).toBe(
      "[Photo] look\n[This model cannot read the photo.]",
    );
    expect(logs).toEqual([
      {
        message: "flow_image_input_rejected",
        fields: { provider: "openai", status: 404 },
      },
    ]);
    expect(out.at(-1)).toMatchObject({ type: "done", text: "fine" });
  });

  it("a stream error whose vendor code is 400 also repeats without the image", async () => {
    const err = new LlmProviderError("LLM_PROVIDER_ERROR", "bad", undefined, {
      vendorCode: 400,
      stream: true,
    });
    const p = provider([err, ok("fine")]);
    const { error } = await run(p, call());
    expect(error).toBeUndefined();
    expect(p.requests).toHaveLength(2);
  });

  it("a second refusal is reported, not retried again", async () => {
    const p = provider([refusal(400), refusal(400)]);
    const { error } = await run(p, call());
    expect(error).toBeInstanceOf(LlmProviderError);
    expect(p.requests).toHaveLength(2);
  });

  it("a 401 does not repeat", async () => {
    const p = provider([
      new LlmProviderError("LLM_AUTH_FAILED", "key", 401),
      ok("x"),
    ]);
    const { error } = await run(p, call());
    expect(error).toBeInstanceOf(LlmProviderError);
    expect(p.requests).toHaveLength(1);
  });

  it("a failure after a text_delta does not repeat", async () => {
    const p = provider([
      { events: [{ type: "text_delta", text: "Par" }], then: refusal(400) },
      ok("x"),
    ]);
    const { error } = await run(p, call());
    expect(error).toBeInstanceOf(LlmProviderError);
    expect(p.requests).toHaveLength(1);
  });

  it("a 400 without images does not repeat", async () => {
    const p = provider([refusal(400), ok("x")]);
    const { error } = await run(p, call(false));
    expect(error).toBeInstanceOf(LlmProviderError);
    expect(p.requests).toHaveLength(1);
  });
});
