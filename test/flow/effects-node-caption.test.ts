import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createNodeEffects } from "../../src/flow/effects-node.js";
import {
  SESSION_START_INIT_DELAY_ENABLED_ENV,
  defineAgent,
  resetAgentIpcStateForTests,
} from "../../src/runtime.js";
import { installProcessMessageCapture } from "../helpers/process-mock.js";

type Msg = Record<string, unknown>;

const SESSION = "peer-caption";

describe("createNodeEffects spoken caption", () => {
  let capture: ReturnType<typeof installProcessMessageCapture>;

  beforeEach(() => {
    resetAgentIpcStateForTests();
    process.env[SESSION_START_INIT_DELAY_ENABLED_ENV] = "false";
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    capture = installProcessMessageCapture();
  });

  afterEach(async () => {
    capture.emit({ type: "session_end", sessionId: SESSION });
    await new Promise((r) => setTimeout(r, 50));
    capture.restore();
    resetAgentIpcStateForTests();
    delete process.env[SESSION_START_INIT_DELAY_ENABLED_ENV];
    delete process.env.__CHILD_BUNDLE_PATH__;
  });

  async function start(speakControlAvailable = true) {
    defineAgent({});
    capture.emit({
      type: "session_start",
      sessionId: SESSION,
      env: { SESSION_ID: SESSION },
      speakControlAvailable,
    });
    await vi.waitFor(() =>
      expect(all().filter((m) => m.type === "session_start_ack")).toHaveLength(
        1,
      ),
    );
    return createNodeEffects({
      sessionId: SESSION,
      env: {},
      providerFor: () => {
        throw new Error("unused");
      },
      log: () => {},
    });
  }

  const all = (): Msg[] => capture.send.mock.calls.map((c) => c[0] as Msg);
  /** speak messages and client payloads, in the order the child sent them. */
  const timeline = (): Msg[] =>
    all()
      .filter((m) => m.type === "speak" || m.type === "send_to_client")
      .map((m) =>
        m.type === "speak" ? { speak: m.text } : (m.payload as Msg),
      );
  const finish = (status: string): void => {
    for (const m of all().filter((x) => x.type === "speak")) {
      capture.emit({
        type: "speak_result",
        sessionId: SESSION,
        requestId: m.requestId,
        turnId: m.turnId,
        status,
        playedMs: 10,
      });
    }
  };

  it("a spoken text reaches the client as assistant_delta before the audio, then assistant_done", async () => {
    const fx = await start();
    const h = fx.speak("hello", { interruptible: true, turnId: "t1" });
    expect(timeline()).toEqual([
      { type: "assistant_delta", turnId: "t1", text: "hello", spoken: true },
      { speak: "hello" },
    ]);
    finish("played");
    await h.done;
    await vi.waitFor(() =>
      expect(timeline().at(-1)).toEqual({
        type: "assistant_done",
        turnId: "t1",
        text: "hello",
        spoken: true,
        status: "completed",
      }),
    );
    expect(timeline().filter((m) => m.type === "assistant_done")).toHaveLength(
      1,
    );
  });

  it("overlapping speaks of a turn share one caption; a later speak starts the next one", async () => {
    const fx = await start();
    fx.speak("One.", { interruptible: true, turnId: "t1" });
    const h2 = fx.speak("Two.", { interruptible: true, turnId: "t1" });
    fx.speak("um", { interruptible: true, turnId: "t1", filler: true });
    finish("played");
    await h2.done;
    await vi.waitFor(() =>
      expect(timeline().filter((m) => m.type === "assistant_done")).toEqual([
        {
          type: "assistant_done",
          turnId: "t1",
          text: "One. Two.",
          spoken: true,
          status: "completed",
        },
      ]),
    );
    const before = all().length;
    const h3 = fx.speak("Three.", { interruptible: true, turnId: "t1" });
    expect(timeline().slice(-2)).toEqual([
      { type: "assistant_delta", turnId: "t1:1", text: "Three.", spoken: true },
      { speak: "Three." },
    ]);
    expect(all().length).toBe(before + 2);
    // The filler never reaches the caption.
    expect(
      timeline().filter((m) => m.type === "assistant_delta" && m.text === "um"),
    ).toEqual([]);
    void h3;
  });

  it("an interrupted speak closes its caption with that status", async () => {
    const fx = await start();
    const h = fx.speak("Long answer.", { interruptible: true, turnId: "t2" });
    finish("interrupted");
    await h.done;
    await vi.waitFor(() =>
      expect(timeline().at(-1)).toMatchObject({
        type: "assistant_done",
        turnId: "t2",
        status: "interrupted",
      }),
    );
  });

  it("a runner without speak control still completes the caption", async () => {
    const fx = await start(false);
    const h = fx.speak("hi", { interruptible: true, turnId: "t3" });
    await h.done;
    await vi.waitFor(() =>
      expect(timeline().at(-1)).toEqual({
        type: "assistant_done",
        turnId: "t3",
        text: "hi",
        spoken: true,
        status: "completed",
      }),
    );
  });

  it("a rejected speak closes its caption as failed", async () => {
    const fx = await start();
    const h = fx.speak("Bye.", { interruptible: true, turnId: "t4" });
    // The runtime's speak handle never rejects; a failed speak arrives as status "failed".
    finish("failed");
    await h.done;
    await vi.waitFor(() =>
      expect(timeline().at(-1)).toMatchObject({
        type: "assistant_done",
        turnId: "t4",
        text: "Bye.",
        status: "failed",
      }),
    );
  });
});
