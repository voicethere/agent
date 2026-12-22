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

  it("logs one llm tool call line per call", async () => {
    const logLines = () =>
      capture.send.mock.calls
        .map((c) => c[0] as Msg)
        .filter((m) => m.type === "log" && m.message === "llm tool call");
    await boot({ instructions: "x", tools: tools() });
    await callTool("c1", "echo", '{"text":"hi"}');
    expect(logLines()).toHaveLength(1);
    expect(logLines()[0].fields).toMatchObject({ tool: "echo", callId: "c1" });
  });

  it("writes no log line with toolCallLogs off", async () => {
    await boot({ instructions: "x", tools: tools(), toolCallLogs: "off" });
    await callTool("c1", "echo", '{"text":"hi"}');
    const lines = capture.send.mock.calls
      .map((c) => c[0] as Msg)
      .filter((m) => m.type === "log" && m.message === "llm tool call");
    expect(lines).toHaveLength(0);
  });

  it("aborts a running tool at session end and sends no result", async () => {
    let aborted = false;
    const waiting = defineTool({
      name: "wait",
      description: "Waits.",
      inputSchema: { type: "object" },
      handler: (_a, ctx) =>
        new Promise<string>((_resolve, reject) => {
          ctx.signal?.addEventListener("abort", () => {
            aborted = true;
            reject(new Error("aborted"));
          });
        }),
    });
    await boot({ instructions: "x", tools: [waiting] });
    capture.emit({
      type: "realtime_tool_call",
      sessionId: SESSION,
      callId: "c9",
      name: "wait",
      arguments: "{}",
    });
    await new Promise((r) => setTimeout(r, 20));
    capture.emit({ type: "session_end", sessionId: SESSION });
    await vi.waitFor(() => expect(aborted).toBe(true));
    await new Promise((r) => setTimeout(r, 50));
    expect(sent("realtime_tool_result").some((m) => m.callId === "c9")).toBe(
      false,
    );
  });

  it("a slow tool does not hold back realtime events", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = defineTool({
      name: "slow",
      description: "Slow.",
      inputSchema: { type: "object" },
      handler: async () => {
        await gate;
        return "done";
      },
    });
    const onUserTranscript = vi.fn();
    await boot({
      instructions: "x",
      tools: [slow],
      hooks: { onUserTranscript },
    });
    capture.emit({
      type: "realtime_tool_call",
      sessionId: SESSION,
      callId: "c10",
      name: "slow",
      arguments: "{}",
    });
    capture.emit({
      type: "realtime_event",
      sessionId: SESSION,
      kind: "user_transcript_final",
      text: "hello",
    });
    await vi.waitFor(() => expect(onUserTranscript).toHaveBeenCalled());
    expect(sent("realtime_tool_result")).toHaveLength(0);
    release();
    await vi.waitFor(() =>
      expect(sent("realtime_tool_result")[0]).toMatchObject({
        callId: "c10",
        output: "done",
        isError: false,
      }),
    );
  });
});
