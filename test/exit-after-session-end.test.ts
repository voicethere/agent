import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  defineAgent,
  EXIT_AFTER_SESSION_END_ENV,
  resetAgentIpcStateForTests,
} from "../src/runtime.js";
import { installProcessMessageCapture } from "./helpers/process-mock.js";

describe("child exit after session_end", () => {
  let capture: ReturnType<typeof installProcessMessageCapture>;
  let disconnect: ReturnType<typeof vi.fn>;
  const origConnected = Object.getOwnPropertyDescriptor(process, "connected");
  const origDisconnect = process.disconnect;
  const childBundleEnv = process.env.__CHILD_BUNDLE_PATH__;

  beforeEach(() => {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    capture = installProcessMessageCapture();
    disconnect = vi.fn();
    process.disconnect = disconnect as unknown as typeof process.disconnect;
    Object.defineProperty(process, "connected", {
      value: true,
      configurable: true,
    });
  });

  afterEach(() => {
    resetAgentIpcStateForTests();
    capture.restore();
    process.disconnect = origDisconnect;
    if (origConnected)
      Object.defineProperty(process, "connected", origConnected);
    else delete (process as { connected?: boolean }).connected;
    delete process.env[EXIT_AFTER_SESSION_END_ENV];
    if (childBundleEnv === undefined) delete process.env.__CHILD_BUNDLE_PATH__;
    else process.env.__CHILD_BUNDLE_PATH__ = childBundleEnv;
  });

  it("closes the IPC channel after onSessionEnd settles when the host opted in", async () => {
    process.env[EXIT_AFTER_SESSION_END_ENV] = "1";
    const order: string[] = [];
    disconnect.mockImplementation(() => order.push("disconnect"));
    defineAgent({
      onSessionEnd: async () => {
        await Promise.resolve();
        order.push("onSessionEnd");
      },
    });
    capture.emit({ type: "session_end", sessionId: "s1" });
    await vi.waitFor(() => expect(disconnect).toHaveBeenCalledTimes(1));
    expect(order).toEqual(["onSessionEnd", "disconnect"]);
  });

  it("keeps the channel open without the opt-in (cloud child serves several sessions)", async () => {
    const onSessionEnd = vi.fn();
    defineAgent({ onSessionEnd });
    capture.emit({ type: "session_end", sessionId: "s1" });
    await vi.waitFor(() => expect(onSessionEnd).toHaveBeenCalledTimes(1));
    expect(disconnect).not.toHaveBeenCalled();
  });
});
