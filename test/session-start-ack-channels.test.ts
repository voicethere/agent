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
});
