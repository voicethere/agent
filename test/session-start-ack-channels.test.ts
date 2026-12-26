import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  SESSION_START_INIT_DELAY_ENABLED_ENV,
  defineAgent,
  resetAgentIpcStateForTests,
} from "../src/runtime.js";
import { installProcessMessageCapture } from "./helpers/process-mock.js";

type Capture = ReturnType<typeof installProcessMessageCapture>;

const ALL_MESSAGING_CHANNELS = [
  "whatsapp",
  "telegram",
  "instagram",
  "facebook",
];

describe("session_start_ack announces the messaging channels", () => {
  let capture: Capture;

  beforeEach(() => {
    resetAgentIpcStateForTests();
    process.env[SESSION_START_INIT_DELAY_ENABLED_ENV] = "false";
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    capture = installProcessMessageCapture();
  });

  afterEach(() => {
    capture.restore();
    resetAgentIpcStateForTests();
    delete process.env[SESSION_START_INIT_DELAY_ENABLED_ENV];
    delete process.env.__CHILD_BUNDLE_PATH__;
  });

  const ackOf = async (id: string) => {
    await vi.waitFor(() =>
      expect(
        capture.send.mock.calls.some(
          (c) => c[0].type === "session_start_ack" && c[0].sessionId === id,
        ),
      ).toBe(true),
    );
    return capture.send.mock.calls
      .map((c) => c[0] as Record<string, unknown>)
      .find((m) => m.type === "session_start_ack" && m.sessionId === id)!;
  };

  it.each([
    ["a voice session", undefined],
    ["a whatsapp session", "whatsapp"],
    ["a facebook session", "facebook"],
  ])(
    "%s: the ack names every messaging channel of this version",
    async (_n, channel) => {
      defineAgent({});
      capture.emit({
        type: "session_start",
        sessionId: "s1",
        env: {},
        ...(channel ? { channel } : {}),
      });
      const ack = await ackOf("s1");
      expect(ack.messagingChannels).toEqual(ALL_MESSAGING_CHANNELS);
    },
  );

  const sentTypes = (id: string) =>
    capture.send.mock.calls
      .map((c) => c[0] as { type: string; sessionId?: string })
      .filter((m) => m.sessionId === id)
      .map((m) => m.type);

  it("a messaging session announces its channels before onSessionStart runs, and the ack comes after the handler", async () => {
    let release!: () => void;
    const handlerBlocked = new Promise<void>((r) => {
      release = r;
    });
    const seenAtHandler: string[] = [];
    defineAgent({
      onSessionStart: async ({ sessionId }) => {
        seenAtHandler.push(...sentTypes(sessionId));
        await handlerBlocked;
      },
    });
    capture.emit({
      type: "session_start",
      sessionId: "s2",
      env: {},
      channel: "facebook",
    });
    await vi.waitFor(() =>
      expect(seenAtHandler).toContain("messaging_channels"),
    );
    const announced = capture.send.mock.calls
      .map((c) => c[0] as Record<string, unknown>)
      .find((m) => m.type === "messaging_channels")!;
    expect(announced).toEqual({
      type: "messaging_channels",
      sessionId: "s2",
      messagingChannels: ALL_MESSAGING_CHANNELS,
    });
    // The handler has not returned: no ack yet.
    expect(sentTypes("s2")).not.toContain("session_start_ack");
    release();
    await ackOf("s2");
  });

  it.each([["a voice session", undefined]])(
    "%s sends no messaging_channels",
    async (_n, channel) => {
      defineAgent({});
      capture.emit({
        type: "session_start",
        sessionId: "s3",
        env: {},
        ...(channel ? { channel } : {}),
      });
      await ackOf("s3");
      expect(sentTypes("s3")).not.toContain("messaging_channels");
    },
  );
});
