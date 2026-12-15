import { describe, expect, it } from "vitest";
import {
  compileFlow,
  FlowSession,
  type FlowEffects,
  type FlowImage,
  type FlowLlmCall,
} from "../../src/flow/core/index.js";
import { makeHarness } from "./harness.js";

const model = { provider: "openrouter", model: "m", apiKeySecret: "AGENT_K" };

function flow(llmExtra: Record<string, unknown> = {}): any {
  return {
    version: 2,
    start: "hello",
    channels: ["voice"],
    models: { default: model },
    nodes: [
      { id: "hello", type: "speak", text: "Hi", next: "bye" },
      { id: "wa", type: "channel_entry", channel: "whatsapp", next: "ask" },
      { id: "t", type: "trigger_entry", name: "welcome", next: "think" },
      { id: "ask", type: "msg_listen", saveAs: "heard", next: "think" },
      {
        id: "think",
        type: "llm",
        instructions: "Help.",
        send: "conversation",
        speak: false,
        saveAs: "answer",
        next: "ask",
        onError: "bye",
        ...llmExtra,
      },
      { id: "bye", type: "end", reason: "done" },
    ],
  };
}

const img = (n: number, size = 4): FlowImage => ({
  mimeType: "image/jpeg",
  data: new Uint8Array(size).fill(n),
});

function make(llmExtra: Record<string, unknown> = {}) {
  const h = makeHarness();
  const calls: FlowLlmCall[] = [];
  const effects: FlowEffects = {
    ...h.effects,
    llm: (req) => {
      calls.push(structuredClone(req));
      return (async function* () {
        yield { type: "done", text: "ok" } as const;
      })();
    },
  };
  const s = new FlowSession(compileFlow(flow(llmExtra)), effects, {
    sessionId: "s1",
    channel: "whatsapp",
  });
  return { h, calls, s };
}

const photo = (text: string, image?: FlowImage) => ({
  source: "whatsapp" as const,
  messageType: "media",
  photo: { loaded: image !== undefined, ...(image ? { image } : {}) },
  ...{ text },
});

async function send(
  s: FlowSession,
  text: string,
  o: Record<string, unknown> = {},
): Promise<void> {
  await s.onUserText(text, { source: "whatsapp", ...o });
}

const withImages = (c: FlowLlmCall): number =>
  c.messages.filter((m) => m.images?.length).length;

describe("photo input in the flow interpreter", () => {
  it("a captionless photo sends [Photo] and the image to the llm node", async () => {
    const { s, calls } = make();
    await s.start();
    await send(s, "[Photo]", photo("[Photo]", img(1)));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.messages).toHaveLength(1);
    expect(calls[0]!.messages[0]!.text).toBe("[Photo]");
    expect(calls[0]!.messages[0]!.images).toHaveLength(1);
    expect(s.variables["last.messageType"]).toBe("media");
  });

  it("a caption becomes [Photo] caption in the history and plain in last.transcript", async () => {
    const { s, calls } = make();
    await s.start();
    await send(s, "hello", photo("hello", img(1)));
    expect(calls[0]!.messages[0]!.text).toBe("[Photo] hello");
    expect(s.variables["last.transcript"]).toBe("hello");
  });

  it("a photo that could not be loaded sends a placeholder and no image", async () => {
    const { s, calls } = make();
    await s.start();
    await send(s, "[Photo]", photo("[Photo]"));
    await send(s, "look", photo("look"));
    expect(calls[0]!.messages[0]!.text).toBe(
      "[Photo that could not be loaded]",
    );
    expect(calls[1]!.messages.map((m) => m.text)).toContain(
      "[Photo that could not be loaded] look",
    );
    expect(withImages(calls[0]!)).toBe(0);
    expect(withImages(calls[1]!)).toBe(0);
  });

  it("a follow-up text turn in the same session still carries the photo", async () => {
    const { s, calls } = make();
    await s.start();
    await send(s, "[Photo]", photo("[Photo]", img(1)));
    await send(s, "what is it?");
    const last = calls.at(-1)!;
    expect(last.messages[0]!.text).toBe("[Photo]");
    expect(last.messages.at(-1)!.text).toBe("what is it?");
    expect(last.messages[0]!.images).toHaveLength(1);
  });

  it("five photos keep bytes for the newest four only", async () => {
    const { s, calls } = make();
    await s.start();
    for (let i = 1; i <= 5; i += 1)
      await send(s, "[Photo]", photo("[Photo]", img(i)));
    const last = calls.at(-1)!;
    const photos = last.messages.filter((m) => m.text === "[Photo]");
    expect(photos).toHaveLength(5);
    expect(photos.map((m) => m.images?.[0]?.data[0])).toEqual([
      undefined,
      2,
      3,
      4,
      5,
    ]);
  });

  it("two 6 MB photos keep only the newest", async () => {
    const { s, calls } = make();
    const six = 6 * 1024 * 1024;
    await s.start();
    await send(s, "[Photo]", photo("[Photo]", img(1, six)));
    await send(s, "[Photo]", photo("[Photo]", img(2, six)));
    const photos = calls.at(-1)!.messages.filter((m) => m.text === "[Photo]");
    expect(photos.map((m) => m.images?.[0]?.data[0])).toEqual([undefined, 2]);
  });

  it("a snapshot holds no bytes and a restored session sends text only", async () => {
    const { s, calls } = make();
    await s.start();
    await send(s, "[Photo]", photo("[Photo]", img(7, 64)));
    const snap = s.snapshot();
    const json = JSON.stringify(snap);
    expect(json).not.toContain('"image"');
    expect(json).not.toContain('"data"');
    expect(
      snap.history.every((m) => Object.keys(m).sort().join() === "role,text"),
    ).toBe(true);
    expect(s.conversation.every((m) => !("image" in m))).toBe(true);

    const second = make();
    await second.s.restore(snap);
    await send(second.s, "and now?");
    expect(second.calls[0]!.messages.some((m) => m.text === "[Photo]")).toBe(
      true,
    );
    expect(withImages(second.calls[0]!)).toBe(0);
    void calls;
  });
});

describe("photo input with send: message", () => {
  it("attaches the photo of this turn, not of the next text turn", async () => {
    const { s, calls } = make({ send: "message", message: "Describe it" });
    await s.start();
    await send(s, "[Photo]", photo("[Photo]", img(1)));
    await send(s, "again");
    expect(calls[0]!.messages).toHaveLength(1);
    expect(calls[0]!.messages[0]!.images).toHaveLength(1);
    expect(calls[1]!.messages).toHaveLength(1);
    expect(calls[1]!.messages[0]!.images).toBeUndefined();
  });
});

describe("photo memory rules", () => {
  it("a trigger turn without text does not attach the previous photo", async () => {
    const { s, calls } = make({ send: "message", message: "Describe it" });
    await s.start();
    await send(s, "[Photo]", photo("[Photo]", img(1)));
    await s.onTrigger({
      trigger: {
        entry: "welcome",
        type: "message.received",
        provider: "whatsapp",
        automationId: "a1",
        text: "",
      },
      input: {
        text: "",
        source: "whatsapp",
        messageType: "interactive",
        buttonId: "b1",
      },
    });
    expect(calls).toHaveLength(2);
    expect(calls[0]!.messages[0]!.images).toHaveLength(1);
    expect(calls[1]!.messages[0]!.images).toBeUndefined();
  });

  it("drops the oldest photos first when sizes differ", async () => {
    const { s, calls } = make();
    const MB = 1024 * 1024;
    await s.start();
    await send(s, "[Photo]", photo("[Photo]", img(1, MB)));
    await send(s, "[Photo]", photo("[Photo]", img(2, 5 * MB)));
    await send(s, "[Photo]", photo("[Photo]", img(3, 4 * MB)));
    await send(s, "[Photo]", photo("[Photo]", img(4, 5 * MB)));
    const photos = calls.at(-1)!.messages.filter((m) => m.text === "[Photo]");
    expect(photos.map((m) => m.images?.[0]?.data[0])).toEqual([
      undefined,
      undefined,
      3,
      4,
    ]);
  });
});
