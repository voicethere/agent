import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createRealtimeAgent } from "../../../src/llm/agent/create-realtime-agent.js";
import { defineTool } from "../../../src/llm/agent/define-tool.js";
import {
  defineAgent,
  resetAgentIpcStateForTests,
} from "../../../src/runtime.js";
import { installProcessMessageCapture } from "../../helpers/process-mock.js";

type Capture = ReturnType<typeof installProcessMessageCapture>;
type Msg = Record<string, unknown>;

const SESSION = "peer-rt";

const echoSchema = {
  type: "object",
  properties: { text: { type: "string" } },
  required: ["text"],
};

describe("createRealtimeAgent", () => {
  let capture: Capture;
  beforeEach(() => {
    capture = installProcessMessageCapture();
  });
  afterEach(() => {
    capture.emit({ type: "session_end", sessionId: SESSION });
    capture.restore();
    resetAgentIpcStateForTests();
  });

  const sent = (type: string): Msg[] =>
    capture.send.mock.calls
      .map((c) => c[0] as Msg)
      .filter((m) => m.type === type);

  async function boot(
    opts: Parameters<typeof createRealtimeAgent>[0],
    endUser?: unknown,
  ) {
    defineAgent(createRealtimeAgent(opts));
    capture.emit({
      type: "session_start",
      sessionId: SESSION,
      env: { SESSION_ID: SESSION },
      ...(endUser ? { endUser } : {}),
    });
    await vi.waitFor(() => expect(sent("session_start_ack")).toHaveLength(1));
  }

  const callTool = async (callId: string, name: string, args: string) => {
    capture.emit({
      type: "realtime_tool_call",
      sessionId: SESSION,
      callId,
      name,
      arguments: args,
    });
    await vi.waitFor(() =>
      expect(
        sent("realtime_tool_result").some((m) => m.callId === callId),
      ).toBe(true),
    );
    return sent("realtime_tool_result").find((m) => m.callId === callId)!;
  };

  const tools = () => [
    defineTool<{ text: string }>({
      name: "echo",
      description: "Echo the text.",
      inputSchema: echoSchema,
      handler: ({ text }) => JSON.stringify({ echoed: text }),
    }),
    defineTool({
      name: "boom",
      description: "Always fails.",
      inputSchema: { type: "object" },
      handler: () => {
        throw new Error("kaput");
      },
    }),
    defineTool({
      name: "secret",
      description: "Needs a verified user.",
      inputSchema: { type: "object" },
      requiresVerifiedUser: true,
      handler: () => "ok",
    }),
  ];

  it("sends the config before the ack, tools as name/description/inputSchema", async () => {
    await boot({ instructions: "Be brief.", tools: tools() });
    const all = capture.send.mock.calls.map((c) => (c[0] as Msg).type);
    expect(all.indexOf("realtime_session_config")).toBeLessThan(
      all.indexOf("session_start_ack"),
    );
    expect(sent("realtime_session_config")).toEqual([
      {
        type: "realtime_session_config",
        sessionId: SESSION,
        instructions: "Be brief.",
        tools: [
          {
            name: "echo",
            description: "Echo the text.",
            inputSchema: echoSchema,
          },
          {
            name: "boom",
            description: "Always fails.",
            inputSchema: { type: "object" },
          },
        ],
      },
    ]);
  });

  it("offers a requiresVerifiedUser tool to a verified user", async () => {
    await boot(
      { instructions: "x", tools: tools() },
      { id: "u1", verified: true },
    );
    const names = (
      sent("realtime_session_config")[0].tools as { name: string }[]
    ).map((t) => t.name);
    expect(names).toContain("secret");
  });

  it("runs a tool call and returns the handler result", async () => {
    await boot({ instructions: "x", tools: tools() });
    const r = await callTool("c1", "echo", '{"text":"hi"}');
    expect(r).toMatchObject({
      sessionId: SESSION,
      callId: "c1",
      output: '{"echoed":"hi"}',
      isError: false,
    });
  });

  it("answers isError when the handler throws", async () => {
    await boot({ instructions: "x", tools: tools() });
    const r = await callTool("c2", "boom", "{}");
    expect(r).toMatchObject({ output: "kaput", isError: true });
  });

  it("answers isError for an unknown tool", async () => {
    await boot({ instructions: "x", tools: tools() });
    const r = await callTool("c3", "nope", "{}");
    expect(r.isError).toBe(true);
    expect(String(r.output)).toContain("nope");
  });

  it("answers isError for arguments that are not JSON", async () => {
    await boot({ instructions: "x", tools: tools() });
    const r = await callTool("c4", "echo", "{not json");
    expect(r.isError).toBe(true);
  });

  it("refuses a requiresVerifiedUser tool for an unverified session", async () => {
    await boot({ instructions: "x", tools: tools() });
    const r = await callTool("c5", "secret", "{}");
    expect(r).toMatchObject({
      output: "this tool needs a verified user",
      isError: true,
    });
  });

  it("calls the hooks", async () => {
    const onUserTranscript = vi.fn();
    const onAgentTranscript = vi.fn();
    const onInterrupted = vi.fn();
    const onError = vi.fn();
    await boot({
      instructions: "x",
      hooks: { onUserTranscript, onAgentTranscript, onInterrupted, onError },
    });
    const ev = (e: Msg) =>
      capture.emit({ type: "realtime_event", sessionId: SESSION, ...e });
    ev({ kind: "user_transcript_final", text: "hello" });
    ev({ kind: "agent_transcript_final", text: "hi there" });
    ev({ kind: "interrupted" });
    ev({ kind: "error", code: "E1", message: "bad" });
    ev({ kind: "agent_speaking_start" });
    await vi.waitFor(() => expect(onError).toHaveBeenCalled());
    const ctx = { sessionId: SESSION };
    expect(onUserTranscript).toHaveBeenCalledWith("hello", ctx);
    expect(onAgentTranscript).toHaveBeenCalledWith("hi there", ctx);
    expect(onInterrupted).toHaveBeenCalledWith(ctx);
    expect(onError).toHaveBeenCalledWith({ code: "E1", message: "bad" }, ctx);
  });

  it("keeps going when a hook throws", async () => {
    const onUserTranscript = vi.fn(() => {
      throw new Error("hook broke");
    });
    const onInterrupted = vi.fn();
    await boot({
      instructions: "x",
      hooks: { onUserTranscript, onInterrupted },
    });
    capture.emit({
      type: "realtime_event",
      sessionId: SESSION,
      kind: "user_transcript_final",
      text: "a",
    });
    capture.emit({
      type: "realtime_event",
      sessionId: SESSION,
      kind: "interrupted",
    });
    await vi.waitFor(() => expect(onInterrupted).toHaveBeenCalled());
  });
});
