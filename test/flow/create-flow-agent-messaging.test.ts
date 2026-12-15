import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createFlowAgent,
  FLOW_SESSION_END_TURN_WAIT_MS,
} from "../../src/flow/create-flow-agent.js";
import { FlowSession } from "../../src/flow/core/index.js";
import type { FlowEffects, FlowLlmCall } from "../../src/flow/core/index.js";
import {
  defineAgent,
  resetAgentIpcStateForTests,
  setMessagingStateProvider,
} from "../../src/runtime.js";
import { installProcessMessageCapture } from "../helpers/process-mock.js";
import { makeHarness } from "./harness.js";

type Sent = { type: string; [key: string]: unknown };

const model = { provider: "openrouter", model: "m", apiKeySecret: "AGENT_K" };

function waFlow(): any {
  return {
    version: 2,
    start: "hello",
    models: { default: model },
    nodes: [
      { id: "hello", type: "speak", text: "Hi on the phone", next: "bye" },
      { id: "wa", type: "channel_entry", channel: "whatsapp", next: "waHi" },
      {
        id: "waHi",
        type: "msg_send_text",
        text: "Hi on WhatsApp",
        next: "waAsk",
        onError: "bye",
      },
      { id: "waAsk", type: "msg_listen", saveAs: "answer", next: "waEcho" },
      {
        id: "waEcho",
        type: "msg_send_text",
        text: "You said {{answer}}",
        next: "waAsk",
        onError: "bye",
      },
      { id: "bye", type: "end", reason: "done" },
    ],
  };
}

/** A v1 flow: start serves voice and chat only. */
function voiceOnlyV1(): any {
  return {
    version: 1,
    start: "hello",
    models: { default: model },
    nodes: [
      { id: "hello", type: "speak", text: "Hi", next: "bye" },
      { id: "bye", type: "end", reason: "done" },
    ],
  };
}

describe("flow agent on a messaging channel", () => {
  let capture: ReturnType<typeof installProcessMessageCapture>;
  const sentTexts: string[] = [];
  let failEffects = false;

  const sentOf = (type: string): Sent[] =>
    capture.send.mock.calls
      .map((call) => call[0] as Sent)
      .filter((m) => m?.type === type);

  const inbound = (over: Record<string, unknown> = {}) => ({
    type: "messaging_message",
    sessionId: "s1",
    conversationId: "c1",
    channel: "whatsapp",
    messageId: "m1",
    kind: "text",
    text: "hello",
    receivedAt: "2026-12-07T10:00:00.000Z",
    user: { key: "u1" },
    ...over,
  });

  /** When set, sendText waits on this gate. */
  let sendGate: Promise<void> | undefined;
  const flowLogs: { message: string; fields: Record<string, unknown> }[] = [];
  const llmCalls: FlowLlmCall[] = [];
  const effectsFactory = (): FlowEffects => {
    if (failEffects) throw new Error("effects failed");
    return {
      ...makeHarness().effects,
      llm: (req) => {
        llmCalls.push(structuredClone(req));
        return (async function* () {
          yield { type: "done", text: "ok" } as const;
        })();
      },
      log: (_level, message, fields) => {
        flowLogs.push({ message, fields });
      },
      sendText: async (text: string) => {
        sentTexts.push(text);
        if (sendGate) await sendGate;
      },
    };
  };

  function boot(flow: unknown, startExtra: Record<string, unknown> = {}) {
    defineAgent(
      createFlowAgent({
        flow,
        effectsFactory,
        provider: {} as any,
        env: () => ({}),
      }),
    );
    capture.emit({
      type: "session_start",
      sessionId: "s1",
      env: { SESSION_ID: "s1" },
      channel: "whatsapp",
      ...startExtra,
    });
  }

  async function turnDone(n: number): Promise<Sent> {
    await vi.waitFor(() =>
      expect(sentOf("messaging_turn_done")).toHaveLength(n),
    );
    return sentOf("messaging_turn_done")[n - 1]!;
  }

  beforeEach(() => {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    capture = installProcessMessageCapture();
    sentTexts.length = 0;
    flowLogs.length = 0;
    llmCalls.length = 0;
    failEffects = false;
    sendGate = undefined;
  });

  afterEach(async () => {
    resetAgentIpcStateForTests();
    setMessagingStateProvider(null);
    await new Promise((r) => setTimeout(r, 20));
    capture.restore();
    delete process.env.__CHILD_BUNDLE_PATH__;
  });

  const triggerFlow = (): any => ({
    version: 2,
    start: "hello",
    models: { default: model },
    nodes: [
      { id: "hello", type: "speak", text: "Hi on the phone", next: "bye" },
      { id: "wa", type: "channel_entry", channel: "whatsapp", next: "ask" },
      { id: "ask", type: "msg_listen", saveAs: "answer", next: "echo" },
      {
        id: "echo",
        type: "msg_send_text",
        text: "echo {{answer}}",
        next: "ask",
        onError: "bye",
      },
      { id: "t", type: "trigger_entry", name: "welcome", next: "greet" },
      {
        id: "greet",
        type: "msg_send_text",
        text: "[{{trigger.entry}}|{{trigger.type}}|{{trigger.provider}}|{{trigger.automationId}}|{{trigger.text}}]",
        next: "ask",
        onError: "bye",
      },
      { id: "bye", type: "end", reason: "done" },
    ],
  });
  const trig = (over: Record<string, unknown> = {}) => ({
    entry: "welcome",
    type: "message.received",
    provider: "whatsapp",
    automationId: "auto-1",
    text: "hello",
    ...over,
  });

  it("a trigger turn starts at the entry and templates read trigger.*", async () => {
    boot(triggerFlow());
    capture.emit(inbound({ trigger: trig() }));
    await turnDone(1);
    expect(sentTexts).toEqual([
      "[welcome|message.received|whatsapp|auto-1|hello]",
    ]);
    expect(sentOf("messaging_turn_done")[0]!.error).toBeUndefined();
  });

  it("a trigger turn carries the photo", async () => {
    const flow = triggerFlow();
    flow.nodes = flow.nodes.filter((n: any) => n.id !== "greet");
    flow.nodes.find((n: any) => n.id === "t").next = "think";
    flow.nodes.push({
      id: "think",
      type: "llm",
      instructions: "Help.",
      send: "conversation",
      speak: false,
      next: "ask",
      onError: "bye",
    });
    boot(flow);
    capture.emit(photoMsg({ text: "hi", trigger: trig() }));
    const done = await turnDone(1);
    expect(done.error).toBeUndefined();
    expect(llmCalls).toHaveLength(1);
    const m = llmCalls[0]!.messages.find((x) => x.images)!;
    expect(m.text).toBe("[Photo] hi");
    expect(m.images).toHaveLength(1);
  });

  it("a trigger turn with an unknown entry ends the turn with FLOW_TRIGGER_ENTRY_MISSING", async () => {
    boot(triggerFlow());
    capture.emit(inbound({ trigger: trig({ entry: "nope" }) }));
    const done = await turnDone(1);
    expect(done.error).toBe("FLOW_TRIGGER_ENTRY_MISSING");
    expect(sentTexts).toEqual([]);
  });

  it("a trigger turn replaces the parked position and a plain message after it continues the flow", async () => {
    boot(triggerFlow());
    capture.emit(inbound({ messageId: "m1", text: "one" }));
    await turnDone(1);
    capture.emit(inbound({ messageId: "m2", text: "two", trigger: trig() }));
    await turnDone(2);
    capture.emit(inbound({ messageId: "m3", text: "three" }));
    await turnDone(3);
    expect(sentTexts).toEqual([
      "echo one",
      "[welcome|message.received|whatsapp|auto-1|hello]",
      "echo three",
    ]);
  });

  it("session.transport is empty on a whatsapp session", async () => {
    boot(
      {
        version: 2,
        start: "hello",
        models: { default: model },
        nodes: [
          { id: "hello", type: "speak", text: "Hi on the phone", next: "bye" },
          { id: "wa", type: "channel_entry", channel: "whatsapp", next: "t" },
          {
            id: "t",
            type: "msg_send_text",
            text: "[{{session.transport}}]",
            next: "bye",
            onError: "bye",
          },
          { id: "bye", type: "end", reason: "done" },
        ],
      },
      { transport: "sip" },
    );
    capture.emit(inbound());
    await vi.waitFor(() => expect(sentTexts).toHaveLength(1));
    expect(sentTexts[0]).toBe("[]");
  });

  it("session.provider is empty (not undefined) on a messaging session", async () => {
    boot({
      version: 2,
      start: "hello",
      models: { default: model },
      nodes: [
        { id: "hello", type: "speak", text: "Hi on the phone", next: "bye" },
        { id: "wa", type: "channel_entry", channel: "whatsapp", next: "c" },
        {
          id: "c",
          type: "condition",
          rules: { all: [{ var: "session.provider", op: "eq", value: "" }] },
          then: "yes",
          else: "no",
        },
        {
          id: "yes",
          type: "msg_send_text",
          text: "empty",
          next: "bye",
          onError: "bye",
        },
        {
          id: "no",
          type: "msg_send_text",
          text: "other",
          next: "bye",
          onError: "bye",
        },
        { id: "bye", type: "end", reason: "done" },
      ],
    });
    capture.emit(inbound());
    await vi.waitFor(() => expect(sentTexts).toHaveLength(1));
    expect(sentTexts[0]).toBe("empty");
  });

  it("a telegram flow's tg_call_button sends messaging_send kind call_button", async () => {
    boot({
      version: 2,
      start: "hello",
      models: { default: model },
      nodes: [
        { id: "hello", type: "speak", text: "Hi on the phone", next: "bye" },
        { id: "tg", type: "channel_entry", channel: "telegram", next: "btn" },
        {
          id: "btn",
          type: "tg_call_button",
          text: "Call us",
          buttonLabel: "Call",
          next: "bye",
          onError: "bye",
        },
        { id: "bye", type: "end", reason: "done" },
      ],
    });
    capture.emit(
      inbound({
        channel: "telegram",
        user: { key: "42", telegramId: "42" },
      }),
    );
    await vi.waitFor(() => expect(sentOf("messaging_send")).toHaveLength(1));
    const req = sentOf("messaging_send")[0]!;
    expect(req).toMatchObject({
      kind: "call_button",
      payload: { text: "Call us", label: "Call" },
    });
    capture.emit({
      type: "messaging_send_result",
      sessionId: "s1",
      requestId: req.requestId,
      ok: true,
      messageId: "tg-1",
      status: "sent",
    });
    const done = await turnDone(1);
    expect(done.error).toBeUndefined();
  });

  it("a button tap without text answers msg_buttons and routes by its id", async () => {
    boot({
      version: 2,
      start: "hello",
      models: { default: model },
      nodes: [
        { id: "hello", type: "speak", text: "Hi on the phone", next: "bye" },
        { id: "wa", type: "channel_entry", channel: "whatsapp", next: "first" },
        { id: "first", type: "msg_listen", next: "ask" },
        {
          id: "ask",
          type: "msg_buttons",
          body: "Order?",
          buttons: [
            { id: "yes", title: "Yes", next: "yes" },
            { id: "no", title: "No", next: "no" },
          ],
          onOther: "other",
          onError: "bye",
        },
        { id: "yes", type: "end", reason: "yes", text: "Ordered" },
        { id: "no", type: "end", reason: "no", text: "Cancelled" },
        { id: "other", type: "end", reason: "other", text: "Other" },
        { id: "bye", type: "end", reason: "done" },
      ],
    });
    capture.emit(inbound({ text: "hi" }));
    await vi.waitFor(() => expect(sentOf("messaging_send")).toHaveLength(1));
    const req = sentOf("messaging_send")[0]!;
    expect(req).toMatchObject({
      kind: "interactive_buttons",
      payload: {
        body: "Order?",
        buttons: [
          { id: "yes", title: "Yes" },
          { id: "no", title: "No" },
        ],
      },
    });
    capture.emit({
      type: "messaging_send_result",
      sessionId: "s1",
      requestId: req.requestId,
      ok: true,
      messageId: "w-1",
      status: "sent",
    });
    const first = await turnDone(1);
    expect(first.flowState).toMatchObject({ v: 1, nodeId: "ask" });

    capture.emit(
      inbound({
        messageId: "m2",
        kind: "interactive",
        text: undefined,
        interactiveReplyId: "no",
      }),
    );
    await turnDone(2);
    expect(sentTexts).toEqual(["Cancelled"]);
  });

  it("a button tap without text at msg_listen is ignored and the listen keeps waiting", async () => {
    boot(waFlow());
    capture.emit(inbound({ text: "pizza" }));
    const first = await turnDone(1);
    const textsBefore = [...sentTexts];
    capture.emit(
      inbound({
        messageId: "m2",
        kind: "interactive",
        text: undefined,
        interactiveReplyId: "yes",
      }),
    );
    const second = await turnDone(2);
    expect(second.error).toBeUndefined();
    expect(sentTexts).toEqual(textsBefore);
    expect(sentOf("messaging_send")).toHaveLength(0);
    expect(second.flowState).toEqual(first.flowState);
    const vars = (second.flowState as any).vars;
    expect(vars.answer).toBe("pizza");
    expect(vars["last.buttonId"]).toBe("");
    expect(
      (second.flowState as any).history.filter((h: any) => h.text === ""),
    ).toEqual([]);
    expect(flowLogs.filter((l) => l.message === "flow_tap_ignored")).toEqual([
      {
        message: "flow_tap_ignored",
        fields: { nodeId: "waAsk", buttonId: "yes" },
      },
    ]);

    capture.emit(inbound({ messageId: "m3", text: "tea" }));
    const third = await turnDone(3);
    expect((third.flowState as any).vars.answer).toBe("tea");
    expect(sentTexts.at(-1)).toBe("You said tea");
  });

  it("runs the WhatsApp entry, waits at msg_listen and returns the snapshot", async () => {
    boot(waFlow());
    capture.emit(inbound({ text: "pizza" }));
    const done = await turnDone(1);
    expect(done.error).toBeUndefined();
    expect(sentTexts).toEqual(["Hi on WhatsApp", "You said pizza"]);
    expect(done.flowState).toMatchObject({
      v: 1,
      nodeId: "waAsk",
      vars: { answer: "pizza" },
    });
    // The voice start never ran for the messaging session.
    expect(sentOf("speak")).toHaveLength(0);

    capture.emit(inbound({ messageId: "m2", text: "pasta" }));
    const second = await turnDone(2);
    expect(sentTexts.at(-1)).toBe("You said pasta");
    expect(second.flowState).toMatchObject({ vars: { answer: "pasta" } });
  });

  /** waFlow with an llm node between the listen and the echo. */
  function photoFlow(): any {
    const flow = waFlow();
    flow.nodes.splice(
      flow.nodes.findIndex((n: any) => n.id === "waAsk") + 1,
      0,
      {
        id: "think",
        type: "llm",
        instructions: "Help.",
        send: "conversation",
        speak: false,
        saveAs: "answer",
        next: "waEcho",
        onError: "bye",
      },
    );
    flow.nodes.find((n: any) => n.id === "waAsk").next = "think";
    return flow;
  }
  const photoMsg = (over: Record<string, unknown> = {}) =>
    inbound({
      kind: "media",
      text: "what is this?",
      media: { mimeType: "image/jpeg", bytes: 3, data: Buffer.from([9, 8, 7]) },
      ...over,
    });
  const userTexts = (): string[] =>
    llmCalls[0]!.messages.filter((m) => m.role === "user").map((m) => m.text);

  it("a WhatsApp photo reaches the llm node with its bytes and caption", async () => {
    boot(photoFlow());
    capture.emit(photoMsg());
    const done = await turnDone(1);
    expect(done.error).toBeUndefined();
    expect(llmCalls).toHaveLength(1);
    const m = llmCalls[0]!.messages.find((x) => x.images)!;
    expect(m.text).toBe("[Photo] what is this?");
    expect(Array.from(m.images![0]!.data)).toEqual([9, 8, 7]);
    expect(m.images![0]!.mimeType).toBe("image/jpeg");
    const state = JSON.stringify(done.flowState);
    expect(state).not.toContain('"image"');
    expect(state).not.toContain('"data"');
  });

  it("a captionless photo still runs a turn", async () => {
    boot(photoFlow());
    capture.emit(photoMsg({ text: undefined }));
    const done = await turnDone(1);
    expect(done.error).toBeUndefined();
    expect(llmCalls).toHaveLength(1);
    expect(llmCalls[0]!.messages.find((x) => x.images)!.text).toBe("[Photo]");
  });

  const placeholderCase = async (media: unknown): Promise<void> => {
    boot(photoFlow());
    capture.emit(photoMsg({ media }));
    await turnDone(1);
    expect(userTexts()).toContain(
      "[Photo that could not be loaded] what is this?",
    );
    expect(llmCalls[0]!.messages.some((m) => m.images)).toBe(false);
  };

  it("a photo without bytes reaches the llm node as a placeholder", () =>
    placeholderCase({ mimeType: "image/jpeg", bytes: 3 }));

  it("a photo with no media field reaches the llm node as a placeholder", () =>
    placeholderCase(undefined));

  it("media that is not an image is not treated as a photo", async () => {
    boot(photoFlow());
    capture.emit(
      photoMsg({
        text: "hi",
        media: { mimeType: "application/pdf", bytes: 3 },
      }),
    );
    await turnDone(1);
    expect(userTexts()).toContain("hi");
    expect(llmCalls[0]!.messages.some((m) => m.images)).toBe(false);
  });

  it("restores from the inbound flowState", async () => {
    boot(waFlow());
    const flowState = {
      v: 1,
      nodeId: "waAsk",
      vars: { answer: "old" },
      history: [{ role: "assistant", text: "Hi on WhatsApp" }],
    };
    capture.emit(inbound({ text: "again", flowState }));
    const done = await turnDone(1);
    expect(sentTexts).toEqual(["You said again"]);
    expect(done.flowState).toMatchObject({ vars: { answer: "again" } });
  });

  it("a handler error returns the snapshot from before the turn, never null", async () => {
    boot(waFlow());
    failEffects = true;
    const flowState = {
      v: 1,
      nodeId: "waAsk",
      vars: { answer: "kept" },
      history: [],
    };
    capture.emit(inbound({ flowState }));
    const done = await turnDone(1);
    expect(done.error).toBe("effects failed");
    expect(done.flowState).toEqual(flowState);
  });

  it("a flow that does not serve whatsapp answers FLOW_CHANNEL_UNSERVED with the unchanged flowState", async () => {
    boot(voiceOnlyV1());
    const flowState = { v: 1, nodeId: "hello", vars: {}, history: [] };
    capture.emit(inbound({ flowState }));
    const done = await turnDone(1);
    expect(done.error).toBe("FLOW_CHANNEL_UNSERVED");
    expect(done.flowState).toEqual(flowState);
    expect(sentTexts).toEqual([]);
  });

  it("a session_end during a pending turn still reports the snapshot in turn_done", async () => {
    boot(waFlow());
    let open!: () => void;
    sendGate = new Promise<void>((r) => (open = r));
    capture.emit(inbound({ text: "pizza" }));
    await vi.waitFor(() => expect(sentTexts).toEqual(["Hi on WhatsApp"]));
    capture.emit({ type: "session_end", sessionId: "s1" });
    await new Promise((r) => setTimeout(r, 10));
    expect(sentOf("messaging_turn_done")).toHaveLength(0);
    sendGate = undefined;
    open();
    const done = await turnDone(1);
    expect(done.flowState).not.toBeNull();
    expect(done.flowState).toMatchObject({ v: 1, nodeId: "waAsk" });
  });

  describe("onSessionEnd turn wait", () => {
    const msgCtx: any = {
      sessionId: "s1",
      conversationId: "c1",
      channel: "whatsapp",
      messageId: "m1",
      type: "text",
      text: "pizza",
      receivedAt: "2026-12-07T10:00:00.000Z",
      user: { key: "u1" },
    };
    const waitLogs = () =>
      capture.send.mock.calls
        .map((c) => c[0] as Sent)
        .filter((m) => m?.message === "flow_session_end_turn_wait_timeout");

    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    it("a turn that never settles: stop() runs after the bound and the wait is logged", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const stop = vi.spyOn(FlowSession.prototype, "stop");
      const handlers = createFlowAgent({
        flow: waFlow(),
        effectsFactory,
        provider: {} as any,
        env: () => ({}),
      });
      sendGate = new Promise<void>(() => {});
      void handlers.onMessage!(msgCtx);
      await vi
        .waitFor(() => expect(sentTexts).toEqual(["Hi on WhatsApp"]), {
          interval: 1,
        })
        .catch(async () => {
          await vi.advanceTimersByTimeAsync(0);
          expect(sentTexts).toEqual(["Hi on WhatsApp"]);
        });
      const ended = handlers.onSessionEnd!({ sessionId: "s1" } as any);
      await vi.advanceTimersByTimeAsync(FLOW_SESSION_END_TURN_WAIT_MS - 1);
      expect(stop).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await ended;
      expect(stop).toHaveBeenCalledTimes(1);
      const logs = waitLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({
        level: "warn",
        fields: { waitedMs: FLOW_SESSION_END_TURN_WAIT_MS },
      });
      expect(vi.getTimerCount()).toBe(0);
    });

    it("a turn that settles at once: stop() runs, no warn and no pending timer", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const stop = vi.spyOn(FlowSession.prototype, "stop");
      const handlers = createFlowAgent({
        flow: waFlow(),
        effectsFactory,
        provider: {} as any,
        env: () => ({}),
      });
      let open!: () => void;
      sendGate = new Promise<void>((r) => (open = r));
      const turn = handlers.onMessage!(msgCtx);
      await vi.advanceTimersByTimeAsync(0);
      const ended = handlers.onSessionEnd!({ sessionId: "s1" } as any);
      open();
      await turn;
      await ended;
      expect(stop).toHaveBeenCalledTimes(1);
      expect(waitLogs()).toEqual([]);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it("a code agent without onMessage answers FLOW_CHANNEL_UNSERVED", async () => {
    defineAgent({});
    capture.emit(inbound());
    const done = await turnDone(1);
    expect(done.error).toBe("FLOW_CHANNEL_UNSERVED");
    expect(done.flowState).toBeNull();
  });
});
