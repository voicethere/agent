import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  agentLog,
  broadCastBinaryToClients,
  defineAgent,
  disableConversationHistory,
  disconnectClient,
  enableConversationHistory,
  getPlay,
  getUserHistory,
  getSessionUser,
  getVoiceLanguageSwitchSettings,
  pauseRecording,
  play,
  prepareVoiceLanguage,
  replayLastUtterance,
  resetAgentIpcStateForTests,
  resumeRecording,
  sendBinaryToClient,
  sendToClient,
  setConversationHistoryEnabled,
  setPlayPose,
  speak,
  startRecording,
  stopPlay,
  stopRecording,
  getService,
  isMessagingSession,
  serviceFetch,
  PLAY_BYTES_MAX_DECODED_LENGTH,
  SESSION_START_INIT_DELAY_MS_ENV,
  SESSION_START_INIT_DELAY_ENABLED_ENV,
} from "../src/runtime.js";
import {
  installProcessMessageCapture,
  installProcessSendMock,
} from "./helpers/process-mock.js";

const SPEECH_EVENT_TYPES = [
  "user_speaking_start",
  "user_speaking_end",
  "vad_triggered",
  "stt_stream_start",
  "stt_stream_end",
  "user_stt_start",
  "user_stt_end",
  "user_stt_not_found",
  "user_speech_partial",
  "user_speech_final",
  "user_language",
  "agent_speaking_start",
  "agent_speaking_end",
  "barge_in",
  "error",
] as const;

describe("defineAgent", () => {
  let capture: ReturnType<typeof installProcessMessageCapture>;

  afterEach(() => {
    capture?.restore();
    resetAgentIpcStateForTests();
  });

  it("runs onAgentStart once before session IPC handlers", async () => {
    const originalEnabled = process.env[SESSION_START_INIT_DELAY_ENABLED_ENV];
    process.env[SESSION_START_INIT_DELAY_ENABLED_ENV] = "false";
    try {
      const order: string[] = [];
      let releaseStart!: () => void;
      const startGate = new Promise<void>((resolve) => {
        releaseStart = resolve;
      });

      capture = installProcessMessageCapture();
      defineAgent({
        onAgentStart: async () => {
          order.push("start");
          await startGate;
          order.push("start-done");
        },
        onSessionStart: async () => {
          order.push("session");
        },
      });

      capture.emit({
        type: "session_start",
        sessionId: "peer-agent-start",
        env: { SESSION_ID: "peer-agent-start" },
      });

      await vi.waitFor(() => {
        expect(order).toContain("start");
      });
      expect(order).not.toContain("session");

      releaseStart();

      await vi.waitFor(() => {
        expect(order).toEqual(["start", "start-done", "session"]);
        expect(capture.send).toHaveBeenCalledWith({
          type: "session_start_ack",
          sessionId: "peer-agent-start",
          sessionUpdate: true,
          messagingChannels: ["whatsapp", "telegram", "instagram", "facebook"],
        });
      });
    } finally {
      if (originalEnabled === undefined) {
        delete process.env[SESSION_START_INIT_DELAY_ENABLED_ENV];
      } else {
        process.env[SESSION_START_INIT_DELAY_ENABLED_ENV] = originalEnabled;
      }
    }
  });

  it("reports onAgentStart errors without blocking later session IPC", async () => {
    const originalEnabled = process.env[SESSION_START_INIT_DELAY_ENABLED_ENV];
    process.env[SESSION_START_INIT_DELAY_ENABLED_ENV] = "false";
    try {
      capture = installProcessMessageCapture();
      const onSessionStart = vi.fn();
      defineAgent({
        onAgentStart: async () => {
          throw new Error("redis unavailable");
        },
        onSessionStart,
      });

      capture.emit({
        type: "session_start",
        sessionId: "peer-after-fail",
        env: { SESSION_ID: "peer-after-fail" },
      });

      await vi.waitFor(() => {
        expect(capture.send).toHaveBeenCalledWith(
          expect.objectContaining({
            type: "log",
            level: "error",
            message: expect.stringContaining("onAgentStart failed"),
          }),
        );
        expect(capture.send).toHaveBeenCalledWith(
          expect.objectContaining({
            type: "agent_error",
            message: "redis unavailable",
          }),
        );
        expect(onSessionStart).toHaveBeenCalled();
        expect(capture.send).toHaveBeenCalledWith({
          type: "session_start_ack",
          sessionId: "peer-after-fail",
          sessionUpdate: true,
          messagingChannels: ["whatsapp", "telegram", "instagram", "facebook"],
        });
      });
    } finally {
      if (originalEnabled === undefined) {
        delete process.env[SESSION_START_INIT_DELAY_ENABLED_ENV];
      } else {
        process.env[SESSION_START_INIT_DELAY_ENABLED_ENV] = originalEnabled;
      }
    }
  });

  it("passes process.env snapshot to onAgentStart", async () => {
    const previous = process.env.AGENT_REDIS_URL;
    const originalEnabled = process.env[SESSION_START_INIT_DELAY_ENABLED_ENV];
    process.env.AGENT_REDIS_URL = "redis://127.0.0.1:6379/0";
    process.env[SESSION_START_INIT_DELAY_ENABLED_ENV] = "false";
    try {
      const onAgentStart = vi.fn().mockResolvedValue(undefined);
      capture = installProcessMessageCapture();
      defineAgent({ onAgentStart });

      capture.emit({
        type: "session_start",
        sessionId: "peer-env",
        env: { SESSION_ID: "peer-env" },
      });

      await vi.waitFor(() => {
        expect(onAgentStart).toHaveBeenCalledWith(
          expect.objectContaining({
            env: expect.objectContaining({
              AGENT_REDIS_URL: "redis://127.0.0.1:6379/0",
            }),
          }),
        );
      });
    } finally {
      if (previous === undefined) {
        delete process.env.AGENT_REDIS_URL;
      } else {
        process.env.AGENT_REDIS_URL = previous;
      }
      if (originalEnabled === undefined) {
        delete process.env[SESSION_START_INIT_DELAY_ENABLED_ENV];
      } else {
        process.env[SESSION_START_INIT_DELAY_ENABLED_ENV] = originalEnabled;
      }
    }
  });

  it("passes via to onSessionStart only when sent", async () => {
    const onSessionStart = vi.fn();
    capture = installProcessMessageCapture();
    defineAgent({ onSessionStart });

    capture.emit({
      type: "session_start",
      sessionId: "peer-via",
      env: { SESSION_ID: "peer-via" },
      via: "telegram_miniapp",
      conversationId: "conv-1",
    } as never);
    capture.emit({
      type: "session_start",
      sessionId: "peer-plain",
      env: { SESSION_ID: "peer-plain" },
    });

    await vi.waitFor(() => expect(onSessionStart).toHaveBeenCalledTimes(2));
    const byId = (id: string) =>
      onSessionStart.mock.calls
        .map((c) => c[0])
        .find((c) => c.sessionId === id);
    expect(byId("peer-via")).toMatchObject({ via: "telegram_miniapp" });
    expect(byId("peer-via")).not.toHaveProperty("conversationId");
    expect(byId("peer-plain")).not.toHaveProperty("via");
    expect(byId("peer-plain")).not.toHaveProperty("conversationId");
  });

  it("dispatches onSessionStart with sessionId and env", async () => {
    const onSessionStart = vi.fn();
    capture = installProcessMessageCapture();
    defineAgent({ onSessionStart });

    capture.emit({
      type: "session_start",
      sessionId: "peer-1",
      env: { SESSION_ID: "peer-1", PROJECT_ID: "proj", BUILD_ID: "build-1" },
    });

    await vi.waitFor(() => {
      expect(onSessionStart).toHaveBeenCalledWith({
        sessionId: "peer-1",
        env: {
          SESSION_ID: "peer-1",
          PROJECT_ID: "proj",
          BUILD_ID: "build-1",
        },
        channel: "webrtc",
        recordingAvailable: false,
        conversationHistoryAvailable: false,
        mixAvailable: false,
        voiceLanguageSwitchAvailable: false,
        ttsPoseAvailable: false,
        speakControlAvailable: false,
        sessionTimeLimitAvailable: false,
      });
      expect(capture.send).toHaveBeenCalledWith({
        type: "session_start_ack",
        sessionId: "peer-1",
        sessionUpdate: true,
        messagingChannels: ["whatsapp", "telegram", "instagram", "facebook"],
      });
    });
  });

  it("applies the default session_start init delay when enabled by default", async () => {
    vi.useFakeTimers();
    const originalEnabled = process.env[SESSION_START_INIT_DELAY_ENABLED_ENV];
    const originalMs = process.env[SESSION_START_INIT_DELAY_MS_ENV];
    delete process.env[SESSION_START_INIT_DELAY_ENABLED_ENV];
    delete process.env[SESSION_START_INIT_DELAY_MS_ENV];

    try {
      const onSessionStart = vi.fn();
      capture = installProcessMessageCapture();
      defineAgent({ onSessionStart });

      capture.emit({
        type: "session_start",
        sessionId: "peer-delay-default",
        env: { SESSION_ID: "peer-delay-default" },
      });

      await Promise.resolve();
      await Promise.resolve();
      expect(onSessionStart).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(499);
      expect(onSessionStart).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      expect(onSessionStart).toHaveBeenCalledWith({
        sessionId: "peer-delay-default",
        env: { SESSION_ID: "peer-delay-default" },
        channel: "webrtc",
        recordingAvailable: false,
        conversationHistoryAvailable: false,
        mixAvailable: false,
        voiceLanguageSwitchAvailable: false,
        ttsPoseAvailable: false,
        speakControlAvailable: false,
        sessionTimeLimitAvailable: false,
      });
    } finally {
      if (originalEnabled === undefined) {
        delete process.env[SESSION_START_INIT_DELAY_ENABLED_ENV];
      } else {
        process.env[SESSION_START_INIT_DELAY_ENABLED_ENV] = originalEnabled;
      }
      if (originalMs === undefined) {
        delete process.env[SESSION_START_INIT_DELAY_MS_ENV];
      } else {
        process.env[SESSION_START_INIT_DELAY_MS_ENV] = originalMs;
      }
      vi.useRealTimers();
    }
  });

  it("supports overriding session_start init delay via env", async () => {
    vi.useFakeTimers();
    const originalEnabled = process.env[SESSION_START_INIT_DELAY_ENABLED_ENV];
    const originalMs = process.env[SESSION_START_INIT_DELAY_MS_ENV];
    process.env[SESSION_START_INIT_DELAY_ENABLED_ENV] = "true";
    process.env[SESSION_START_INIT_DELAY_MS_ENV] = "120";

    try {
      const onSessionStart = vi.fn();
      capture = installProcessMessageCapture();
      defineAgent({ onSessionStart });

      capture.emit({
        type: "session_start",
        sessionId: "peer-delay-custom",
        env: { SESSION_ID: "peer-delay-custom" },
      });

      await Promise.resolve();
      await Promise.resolve();
      expect(onSessionStart).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(119);
      expect(onSessionStart).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      expect(onSessionStart).toHaveBeenCalledWith({
        sessionId: "peer-delay-custom",
        env: { SESSION_ID: "peer-delay-custom" },
        channel: "webrtc",
        recordingAvailable: false,
        conversationHistoryAvailable: false,
        mixAvailable: false,
        voiceLanguageSwitchAvailable: false,
        ttsPoseAvailable: false,
        speakControlAvailable: false,
        sessionTimeLimitAvailable: false,
      });
    } finally {
      if (originalEnabled === undefined) {
        delete process.env[SESSION_START_INIT_DELAY_ENABLED_ENV];
      } else {
        process.env[SESSION_START_INIT_DELAY_ENABLED_ENV] = originalEnabled;
      }
      if (originalMs === undefined) {
        delete process.env[SESSION_START_INIT_DELAY_MS_ENV];
      } else {
        process.env[SESSION_START_INIT_DELAY_MS_ENV] = originalMs;
      }
      vi.useRealTimers();
    }
  });

  it("supports disabling session_start init delay via env", async () => {
    const originalEnabled = process.env[SESSION_START_INIT_DELAY_ENABLED_ENV];
    const originalMs = process.env[SESSION_START_INIT_DELAY_MS_ENV];
    process.env[SESSION_START_INIT_DELAY_ENABLED_ENV] = "false";
    process.env[SESSION_START_INIT_DELAY_MS_ENV] = "500";

    try {
      const onSessionStart = vi.fn();
      capture = installProcessMessageCapture();
      defineAgent({ onSessionStart });

      capture.emit({
        type: "session_start",
        sessionId: "peer-delay-disabled",
        env: { SESSION_ID: "peer-delay-disabled" },
      });

      // Queue containment adds terminal catch microtasks; wait until the handler runs.
      await vi.waitFor(() => {
        expect(onSessionStart).toHaveBeenCalledWith({
          sessionId: "peer-delay-disabled",
          env: { SESSION_ID: "peer-delay-disabled" },
          channel: "webrtc",
          recordingAvailable: false,
          conversationHistoryAvailable: false,
          mixAvailable: false,
          voiceLanguageSwitchAvailable: false,
          ttsPoseAvailable: false,
          speakControlAvailable: false,
          sessionTimeLimitAvailable: false,
        });
      });
    } finally {
      if (originalEnabled === undefined) {
        delete process.env[SESSION_START_INIT_DELAY_ENABLED_ENV];
      } else {
        process.env[SESSION_START_INIT_DELAY_ENABLED_ENV] = originalEnabled;
      }
      if (originalMs === undefined) {
        delete process.env[SESSION_START_INIT_DELAY_MS_ENV];
      } else {
        process.env[SESSION_START_INIT_DELAY_MS_ENV] = originalMs;
      }
    }
  });

  it("dispatches onSessionEnd", async () => {
    const onSessionEnd = vi.fn();
    capture = installProcessMessageCapture();
    defineAgent({ onSessionEnd });

    capture.emit({ type: "session_end", sessionId: "peer-2" });

    await vi.waitFor(() => {
      expect(onSessionEnd).toHaveBeenCalledWith({ sessionId: "peer-2" });
    });
  });

  it("dispatches onSpeechEvent and onUserSpeechFinal for user_speech_final", async () => {
    const onSpeechEvent = vi.fn();
    const onUserSpeechFinal = vi.fn();
    capture = installProcessMessageCapture();
    defineAgent({ onSpeechEvent, onUserSpeechFinal });

    capture.emit({
      type: "speech_event",
      sessionId: "peer-1",
      event: { type: "user_speech_final", text: "hello" },
    });

    await vi.waitFor(() => {
      expect(onSpeechEvent).toHaveBeenCalledWith(
        { sessionId: "peer-1" },
        { type: "user_speech_final", text: "hello" },
      );
      expect(onUserSpeechFinal).toHaveBeenCalledWith({
        sessionId: "peer-1",
        text: "hello",
      });
    });
  });

  it("speech final passes utteranceId to onUserSpeechFinal", async () => {
    const onUserSpeechFinal = vi.fn();
    capture = installProcessMessageCapture();
    defineAgent({ onUserSpeechFinal });
    const fire = (extra: Record<string, unknown>) =>
      capture.emit({
        type: "speech_event",
        sessionId: "peer-1",
        event: { type: "user_speech_final", text: "hello", ...extra },
      });
    fire({ utteranceId: "utt-7" });
    fire({});
    fire({ utteranceId: "  " });
    fire({ utteranceId: 7 });
    await vi.waitFor(() => expect(onUserSpeechFinal).toHaveBeenCalledTimes(4));
    expect(onUserSpeechFinal.mock.calls[0][0].utteranceId).toBe("utt-7");
    expect(onUserSpeechFinal.mock.calls[1][0].utteranceId).toBeUndefined();
    expect(onUserSpeechFinal.mock.calls[2][0].utteranceId).toBeUndefined();
    expect(onUserSpeechFinal.mock.calls[3][0].utteranceId).toBeUndefined();
  });

  it("trims whitespace for onUserSpeechFinal", async () => {
    const onUserSpeechFinal = vi.fn();
    capture = installProcessMessageCapture();
    defineAgent({ onUserSpeechFinal });

    capture.emit({
      type: "speech_event",
      sessionId: "peer-1",
      event: { type: "user_speech_final", text: "  hello  " },
    });

    await vi.waitFor(() => {
      expect(onUserSpeechFinal).toHaveBeenCalledWith({
        sessionId: "peer-1",
        text: "hello",
      });
    });
  });

  it("dispatches lifecycle events without text", async () => {
    const onSpeechEvent = vi.fn();
    capture = installProcessMessageCapture();
    defineAgent({ onSpeechEvent });

    capture.emit({
      type: "speech_event",
      sessionId: "peer-1",
      event: { type: "barge_in" },
    });

    await vi.waitFor(() => {
      expect(onSpeechEvent).toHaveBeenCalledWith(
        { sessionId: "peer-1" },
        { type: "barge_in" },
      );
    });
  });

  it.each(SPEECH_EVENT_TYPES)(
    "forwards speech_event type %s to onSpeechEvent",
    async (eventType) => {
      const onSpeechEvent = vi.fn();
      capture = installProcessMessageCapture();
      defineAgent({ onSpeechEvent });

      const event =
        eventType === "user_speech_final" || eventType === "user_speech_partial"
          ? { type: eventType, text: "sample" }
          : eventType === "user_language"
            ? { type: eventType, text: "de", language: "de" }
            : eventType === "error"
              ? { type: eventType, error: "vendor failed" }
              : { type: eventType };

      capture.emit({
        type: "speech_event",
        sessionId: "peer-x",
        event,
      });

      await vi.waitFor(() => {
        expect(onSpeechEvent).toHaveBeenCalledWith(
          { sessionId: "peer-x" },
          event,
        );
      });
    },
  );

  it("ignores user_speech_final with empty text for onUserSpeechFinal", async () => {
    const onUserSpeechFinal = vi.fn();
    capture = installProcessMessageCapture();
    defineAgent({ onUserSpeechFinal });

    capture.emit({
      type: "speech_event",
      sessionId: "peer-1",
      event: { type: "user_speech_final", text: "   " },
    });

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(onUserSpeechFinal).not.toHaveBeenCalled();
  });

  it("dispatches onSpeechEvent and onUserLanguage for user_language", async () => {
    const onSpeechEvent = vi.fn();
    const onUserLanguage = vi.fn();
    capture = installProcessMessageCapture();
    defineAgent({ onSpeechEvent, onUserLanguage });

    capture.emit({
      type: "speech_event",
      sessionId: "peer-1",
      event: { type: "user_language", text: "de", language: "de" },
    });

    await vi.waitFor(() => {
      expect(onSpeechEvent).toHaveBeenCalledWith(
        { sessionId: "peer-1" },
        { type: "user_language", text: "de", language: "de" },
      );
      expect(onUserLanguage).toHaveBeenCalledWith({
        sessionId: "peer-1",
        language: "de",
      });
    });
  });

  it("prefers event.language over text for onUserLanguage", async () => {
    const onUserLanguage = vi.fn();
    capture = installProcessMessageCapture();
    defineAgent({ onUserLanguage });

    capture.emit({
      type: "speech_event",
      sessionId: "peer-1",
      event: { type: "user_language", text: "ignored", language: "  es  " },
    });

    await vi.waitFor(() => {
      expect(onUserLanguage).toHaveBeenCalledWith({
        sessionId: "peer-1",
        language: "es",
      });
    });
  });

  it("falls back to event.text when language is missing for onUserLanguage", async () => {
    const onUserLanguage = vi.fn();
    capture = installProcessMessageCapture();
    defineAgent({ onUserLanguage });

    capture.emit({
      type: "speech_event",
      sessionId: "peer-1",
      event: { type: "user_language", text: "fr" },
    });

    await vi.waitFor(() => {
      expect(onUserLanguage).toHaveBeenCalledWith({
        sessionId: "peer-1",
        language: "fr",
      });
    });
  });

  it("ignores user_language without language or text for onUserLanguage", async () => {
    const onUserLanguage = vi.fn();
    capture = installProcessMessageCapture();
    defineAgent({ onUserLanguage });

    capture.emit({
      type: "speech_event",
      sessionId: "peer-1",
      event: { type: "user_language" },
    });

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(onUserLanguage).not.toHaveBeenCalled();
  });

  it("ignores user_speech_final without text for onUserSpeechFinal", async () => {
    const onUserSpeechFinal = vi.fn();
    capture = installProcessMessageCapture();
    defineAgent({ onUserSpeechFinal });

    capture.emit({
      type: "speech_event",
      sessionId: "peer-1",
      event: { type: "user_speech_final" },
    });

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(onUserSpeechFinal).not.toHaveBeenCalled();
  });

  it("ignores unknown IPC messages", async () => {
    const onSessionStart = vi.fn();
    const onSpeechEvent = vi.fn();
    capture = installProcessMessageCapture();
    defineAgent({ onSessionStart, onSpeechEvent });

    capture.emit(null);
    capture.emit("not-json");
    capture.emit({ type: "speak", sessionId: "x", text: "hi" });
    capture.emit({ type: "log", level: "info", message: "child-only" });
    capture.emit({ foo: "bar" });

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(onSessionStart).not.toHaveBeenCalled();
    expect(onSpeechEvent).not.toHaveBeenCalled();
  });

  it("awaits async handlers", async () => {
    const order: string[] = [];
    capture = installProcessMessageCapture();
    defineAgent({
      onSessionStart: async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        order.push("start");
      },
    });

    capture.emit({
      type: "session_start",
      sessionId: "peer-1",
      env: {},
    });

    await vi.waitFor(() => expect(order).toEqual(["start"]));
  });

  it("invalidates session_start immediately when session_end arrives", async () => {
    const order: string[] = [];
    capture = installProcessMessageCapture();
    defineAgent({
      onSessionStart: async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        order.push("start");
      },
      onSessionEnd: async () => {
        order.push("end");
      },
    });

    capture.emit({
      type: "session_start",
      sessionId: "peer-1",
      env: {},
    });
    // Immediate clear must cancel the not-yet-run start; only end runs.
    capture.emit({ type: "session_end", sessionId: "peer-1" });

    await vi.waitFor(() => expect(order).toEqual(["end"]));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(order).toEqual(["end"]);
  });

  it("processes different sessions independently", async () => {
    const order: string[] = [];
    capture = installProcessMessageCapture();
    defineAgent({
      onSessionStart: async ({ sessionId }) => {
        await new Promise((resolve) =>
          setTimeout(resolve, sessionId === "slow" ? 30 : 5),
        );
        order.push(`start:${sessionId}`);
      },
    });

    capture.emit({ type: "session_start", sessionId: "slow", env: {} });
    capture.emit({ type: "session_start", sessionId: "fast", env: {} });

    await vi.waitFor(() => expect(order).toEqual(["start:fast", "start:slow"]));
  });

  it("reports handler errors as agent_error IPC", async () => {
    capture = installProcessMessageCapture();
    const sendMock = installProcessSendMock();
    defineAgent({
      onSessionStart: () => {
        throw new Error("boom");
      },
    });

    capture.emit({
      type: "session_start",
      sessionId: "peer-err",
      env: {},
    });

    await vi.waitFor(() => {
      expect(sendMock.send).toHaveBeenCalledWith({
        type: "agent_error",
        sessionId: "peer-err",
        message: "boom",
        stack: expect.stringContaining("boom"),
      });
    });

    sendMock.restore();
  });

  it("reports awaited handler rejection once (not doubled by unhandledRejection guard)", async () => {
    capture = installProcessMessageCapture();
    defineAgent({
      onSessionStart: () => {
        throw new Error("once");
      },
    });

    capture.emit({
      type: "session_start",
      sessionId: "peer-once",
      env: {},
    });

    await vi.waitFor(() => {
      const agentErrors = capture.send.mock.calls.filter(
        ([message]) =>
          message !== null &&
          typeof message === "object" &&
          (message as { type?: string }).type === "agent_error",
      );
      expect(agentErrors).toHaveLength(1);
      expect(agentErrors[0]?.[0]).toEqual(
        expect.objectContaining({
          type: "agent_error",
          sessionId: "peer-once",
          message: "once",
        }),
      );
    });

    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));

    const agentErrors = capture.send.mock.calls.filter(
      ([message]) =>
        message !== null &&
        typeof message === "object" &&
        (message as { type?: string }).type === "agent_error",
    );
    expect(agentErrors).toHaveLength(1);
  });

  it("reports detached unhandledRejection as one agent_error", async () => {
    capture = installProcessMessageCapture();
    defineAgent({});

    const reason = new Error("detached boom");
    process.emit("unhandledRejection", reason, Promise.resolve());

    await vi.waitFor(() => {
      const agentErrors = capture.send.mock.calls.filter(
        ([message]) =>
          message !== null &&
          typeof message === "object" &&
          (message as { type?: string }).type === "agent_error",
      );
      expect(agentErrors).toHaveLength(1);
      expect(agentErrors[0]?.[0]).toEqual(
        expect.objectContaining({
          type: "agent_error",
          sessionId: "",
          message: "detached boom",
          stack: expect.stringContaining("detached boom"),
        }),
      );
      expect(capture.send).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "log",
          level: "error",
          message: expect.stringContaining("unhandledRejection: detached boom"),
        }),
      );
    });
  });

  it("does not install duplicate unhandledRejection listeners across defineAgent calls", () => {
    capture = installProcessMessageCapture();
    defineAgent({});
    const afterFirst = process.listenerCount("unhandledRejection");
    defineAgent({});
    expect(process.listenerCount("unhandledRejection")).toBe(afterFirst);
  });

  it("reports rejected async handlers as agent_error IPC", async () => {
    capture = installProcessMessageCapture();
    const sendMock = installProcessSendMock();
    defineAgent({
      onSpeechEvent: async () => {
        throw new Error("async fail");
      },
    });

    capture.emit({
      type: "speech_event",
      sessionId: "peer-async",
      event: { type: "barge_in" },
    });

    await vi.waitFor(() => {
      expect(sendMock.send).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "agent_error",
          sessionId: "peer-async",
          message: "async fail",
        }),
      );
    });

    sendMock.restore();
  });

  it("runs errorHook before agent_error IPC and swallows hook throws", async () => {
    const errorHook = vi.fn().mockRejectedValue(new Error("hook fail"));
    capture = installProcessMessageCapture();
    const sendMock = installProcessSendMock();
    defineAgent({
      errorHook,
      onSessionStart: () => {
        throw new Error("handler fail");
      },
    });

    capture.emit({
      type: "session_start",
      sessionId: "peer-hook",
      env: { PROJECT_ID: "p1", AGENT_CUSTOMER_CONTEXT: '{"tier":"pro"}' },
    });

    await vi.waitFor(() => {
      expect(errorHook).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: "peer-hook",
          projectId: "p1",
          customerContext: { tier: "pro" },
          error: expect.objectContaining({ message: "handler fail" }),
        }),
      );
      expect(sendMock.send).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "agent_error",
          sessionId: "peer-hook",
          message: "handler fail",
        }),
      );
    });

    sendMock.restore();
  });

  it("sends idle_timeout_done immediately when onIdleTimeout is not defined", async () => {
    const onClientJoin = vi.fn();
    capture = installProcessMessageCapture();
    const sendMock = installProcessSendMock();
    defineAgent({ onClientJoin });

    capture.emit({
      type: "idle_timeout",
      sessionId: "peer-no-hook",
      maxGraceMs: 30_000,
    });

    await vi.waitFor(() => {
      expect(sendMock.send).toHaveBeenCalledWith({
        type: "idle_timeout_done",
        sessionId: "peer-no-hook",
      });
    });
    expect(sendMock.send).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "log",
        level: "info",
        message: expect.stringContaining("idle_timeout ipc received"),
        sessionId: "peer-no-hook",
      }),
    );
    expect(sendMock.send).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "log",
        level: "info",
        message: expect.stringContaining("idle_timeout_done ipc sent"),
        sessionId: "peer-no-hook",
      }),
    );
    expect(onClientJoin).not.toHaveBeenCalled();

    sendMock.restore();
  });

  it("dispatches onIdleTimeout and sends idle_timeout_done", async () => {
    const onIdleTimeout = vi.fn().mockResolvedValue(undefined);
    capture = installProcessMessageCapture();
    const sendMock = installProcessSendMock();
    defineAgent({ onIdleTimeout });

    capture.emit({
      type: "session_start",
      sessionId: "peer-idle",
      env: { SESSION_ID: "peer-idle", IDLE_TIMEOUT_SEC: "120" },
    });

    capture.emit({
      type: "idle_timeout",
      sessionId: "peer-idle",
      maxGraceMs: 30_000,
    });

    await vi.waitFor(() => {
      expect(onIdleTimeout).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: "peer-idle",
          idleTimeoutSeconds: 120,
        }),
      );
      expect(sendMock.send).toHaveBeenCalledWith({
        type: "idle_timeout_done",
        sessionId: "peer-idle",
        error: undefined,
      });
    });

    sendMock.restore();
  });

  it("dispatches onDataChannelBinary with rawBinary and channel", async () => {
    const onDataChannelBinary = vi.fn();
    capture = installProcessMessageCapture();
    defineAgent({ onDataChannelBinary });

    const data = Buffer.from([0xca, 0xfe]);
    capture.emit({
      type: "data_channel_binary",
      sessionId: "peer-1",
      data,
      channel: "sync",
    });

    await vi.waitFor(() => {
      expect(onDataChannelBinary).toHaveBeenCalledWith({
        sessionId: "peer-1",
        message: null,
        raw: null,
        rawBinary: data,
        channel: "sync",
      });
    });
  });

  it("dispatches onWebhook with identical body bytes and forwarded headers", async () => {
    const onWebhook = vi.fn();
    const body = Buffer.from('{"type":"ping","text":"hello"}');
    capture = installProcessMessageCapture();
    defineAgent({ onWebhook });

    capture.emit({
      type: "webhook",
      eventId: "evt-1",
      projectId: "proj-1",
      method: "POST",
      path: "/hooks/custom",
      headers: {
        "x-agent-webhook-signature": "abc123",
        "content-type": "application/json",
      },
      body,
      contentType: "application/json",
      receivedAt: "2026-08-25T12:00:00.000Z",
    });

    await vi.waitFor(() => {
      expect(onWebhook).toHaveBeenCalledWith({
        eventId: "evt-1",
        projectId: "proj-1",
        method: "POST",
        path: "/hooks/custom",
        headers: {
          "x-agent-webhook-signature": "abc123",
          "content-type": "application/json",
        },
        body,
        contentType: "application/json",
        receivedAt: "2026-08-25T12:00:00.000Z",
        sessionIds: [],
      });
      expect(onWebhook.mock.calls[0]?.[0]?.body.equals(body)).toBe(true);
    });
  });

  it("forwards sessionIds from webhook IPC to onWebhook context", async () => {
    const onWebhook = vi.fn();
    const body = Buffer.from("{}");
    capture = installProcessMessageCapture();
    defineAgent({ onWebhook });

    capture.emit({
      type: "webhook",
      eventId: "evt-sessions",
      projectId: "proj-1",
      method: "POST",
      path: "/hooks",
      headers: {},
      body,
      contentType: null,
      receivedAt: "2026-08-26T00:00:00.000Z",
      sessionIds: ["sess-a", "sess-b"],
    });

    await vi.waitFor(() => {
      expect(onWebhook).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionIds: ["sess-a", "sess-b"],
        }),
      );
    });
  });

  it("decodes serialized Buffer body for onWebhook", async () => {
    const onWebhook = vi.fn();
    const body = Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x31, 0x7d]);
    capture = installProcessMessageCapture();
    defineAgent({ onWebhook });

    capture.emit({
      type: "webhook",
      eventId: "evt-buffer",
      projectId: "proj-1",
      method: "POST",
      path: "/",
      headers: {},
      body: { type: "Buffer", data: [...body] },
      contentType: null,
      receivedAt: "2026-08-25T12:00:00.000Z",
    });

    await vi.waitFor(() => {
      expect(onWebhook.mock.calls[0]?.[0]?.body.equals(body)).toBe(true);
    });
  });

  it("is no-op when onWebhook is not defined", async () => {
    const onSessionStart = vi.fn();
    capture = installProcessMessageCapture();
    defineAgent({ onSessionStart });

    capture.emit({
      type: "webhook",
      eventId: "evt-noop",
      projectId: "proj-1",
      method: "POST",
      path: "/",
      headers: {},
      body: Buffer.from("{}"),
      contentType: null,
      receivedAt: "2026-08-25T12:00:00.000Z",
    });

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(onSessionStart).not.toHaveBeenCalled();
    expect(capture.send).not.toHaveBeenCalled();
  });
});

describe("disconnectClient", () => {
  let sendMock: ReturnType<typeof installProcessSendMock>;

  afterEach(() => {
    sendMock?.restore();
  });

  it("sends disconnect_client IPC to parent", () => {
    sendMock = installProcessSendMock();
    disconnectClient("peer-1", { reason: "stale" });
    expect(sendMock.send).toHaveBeenCalledWith({
      type: "disconnect_client",
      sessionId: "peer-1",
      reason: "stale",
    });
  });
});

describe("speak", () => {
  let sendMock: ReturnType<typeof installProcessSendMock>;

  beforeEach(() => {
    resetAgentIpcStateForTests();
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
  });

  afterEach(() => {
    sendMock?.restore();
    delete process.env.__CHILD_BUNDLE_PATH__;
  });

  it("sends speak IPC to parent", () => {
    sendMock = installProcessSendMock();
    speak("peer-1", "Hello there");
    expect(sendMock.send).toHaveBeenCalledWith({
      type: "speak",
      sessionId: "peer-1",
      text: "Hello there",
    });
  });

  it("speak sends interruptible false when requested", () => {
    sendMock = installProcessSendMock();
    speak("peer-1", "Hello there", { interruptible: false });
    expect(sendMock.send).toHaveBeenCalledWith({
      type: "speak",
      sessionId: "peer-1",
      text: "Hello there",
      interruptible: false,
    });
  });

  it("speak without options sends no interruptible field", () => {
    sendMock = installProcessSendMock();
    speak("peer-1", "Hello there");
    const msg = sendMock.send.mock.calls[0]![0] as Record<string, unknown>;
    expect(msg).toStrictEqual({
      type: "speak",
      sessionId: "peer-1",
      text: "Hello there",
    });
    expect("interruptible" in msg).toBe(false);
  });

  it("speak with interruptible true sends no field", () => {
    sendMock = installProcessSendMock();
    speak("peer-1", "Hello there", { interruptible: true });
    const msg = sendMock.send.mock.calls[0]![0] as Record<string, unknown>;
    expect("interruptible" in msg).toBe(false);
  });

  it("does not speak after session_end for the same session", async () => {
    const capture = installProcessMessageCapture();
    const onSessionEnd = vi.fn();
    defineAgent({
      onSessionStart: async ({ sessionId }) => {
        speak(sessionId, "ready");
      },
      onSessionEnd,
    });

    capture.emit({
      type: "session_start",
      sessionId: "peer-1",
      env: { SESSION_ID: "peer-1", PEER_ID: "p1" },
    });
    await vi.waitFor(() => expect(capture.send).toHaveBeenCalled());
    capture.send.mockClear();

    capture.emit({ type: "session_end", sessionId: "peer-1" });
    await vi.waitFor(() => expect(onSessionEnd).toHaveBeenCalled());
    capture.send.mockClear();

    speak("peer-1", "too late");
    expect(capture.send).not.toHaveBeenCalled();
    capture.restore();
  });
});

describe("recording control", () => {
  const childBundleEnv = process.env.__CHILD_BUNDLE_PATH__;

  beforeEach(() => {
    resetAgentIpcStateForTests();
    delete process.env.__CHILD_BUNDLE_PATH__;
  });

  afterEach(() => {
    if (childBundleEnv === undefined) {
      delete process.env.__CHILD_BUNDLE_PATH__;
    } else {
      process.env.__CHILD_BUNDLE_PATH__ = childBundleEnv;
    }
  });

  it("resolves local_mock when not a forked agent child", async () => {
    const result = await startRecording("peer-1");
    expect(result).toMatchObject({ ok: true, reason: "local_mock" });
  });

  it("sends recording_control IPC and awaits matching ack", async () => {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    const capture = installProcessMessageCapture();
    defineAgent({});

    capture.emit({
      type: "session_start",
      sessionId: "peer-1",
      env: { SESSION_ID: "peer-1" },
      recordingAvailable: true,
      mixAvailable: false,
    });
    await vi.waitFor(() =>
      expect(capture.send).toHaveBeenCalledWith(
        expect.objectContaining({ type: "session_start_ack" }),
      ),
    );
    capture.send.mockClear();

    const ackPromise = startRecording("peer-1");
    await vi.waitFor(() => expect(capture.send).toHaveBeenCalled());
    const sent = capture.send.mock.calls[0]?.[0] as {
      type: string;
      sessionId: string;
      action: string;
      requestId: string;
    };
    expect(sent).toEqual(
      expect.objectContaining({
        type: "recording_control",
        sessionId: "peer-1",
        action: "start",
      }),
    );

    capture.emit({
      type: "recording_control_ack",
      sessionId: "peer-1",
      action: "start",
      requestId: sent.requestId,
      ok: true,
      reason: "applied",
    });

    await expect(ackPromise).resolves.toEqual({
      ok: true,
      reason: "applied",
      requestId: sent.requestId,
    });
    capture.restore();
  });

  it("sends recording_control IPC to parent for all actions", async () => {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    const capture = installProcessMessageCapture();
    defineAgent({});

    capture.emit({
      type: "session_start",
      sessionId: "peer-1",
      env: { SESSION_ID: "peer-1" },
      recordingAvailable: true,
      mixAvailable: false,
    });
    await vi.waitFor(() =>
      expect(capture.send).toHaveBeenCalledWith(
        expect.objectContaining({ type: "session_start_ack" }),
      ),
    );
    capture.send.mockClear();

    const startPromise = startRecording("peer-1");
    await vi.waitFor(() => expect(capture.send).toHaveBeenCalled());
    const startCall = capture.send.mock.calls[0]?.[0] as {
      action: string;
      requestId: string;
    };
    capture.emit({
      type: "recording_control_ack",
      sessionId: "peer-1",
      action: "start",
      requestId: startCall.requestId,
      ok: true,
      reason: "applied",
    });
    await startPromise;

    capture.send.mockClear();
    const pausePromise = pauseRecording("peer-1");
    await vi.waitFor(() => expect(capture.send).toHaveBeenCalled());
    const pauseCall = capture.send.mock.calls[0]?.[0] as { requestId: string };
    capture.emit({
      type: "recording_control_ack",
      sessionId: "peer-1",
      action: "pause",
      requestId: pauseCall.requestId,
      ok: true,
      reason: "applied",
    });
    await pausePromise;

    capture.send.mockClear();
    const resumePromise = resumeRecording("peer-1");
    await vi.waitFor(() => expect(capture.send).toHaveBeenCalled());
    const resumeCall = capture.send.mock.calls[0]?.[0] as { requestId: string };
    capture.emit({
      type: "recording_control_ack",
      sessionId: "peer-1",
      action: "resume",
      requestId: resumeCall.requestId,
      ok: true,
      reason: "applied",
    });
    await resumePromise;

    capture.send.mockClear();
    const stopPromise = stopRecording("peer-1");
    await vi.waitFor(() => expect(capture.send).toHaveBeenCalled());
    const stopCall = capture.send.mock.calls[0]?.[0] as { requestId: string };
    capture.emit({
      type: "recording_control_ack",
      sessionId: "peer-1",
      action: "stop",
      requestId: stopCall.requestId,
      ok: true,
      reason: "applied",
    });
    await stopPromise;
    capture.restore();
  });

  it("denies start and resume when recordingAvailable is false after session_start", async () => {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    const capture = installProcessMessageCapture();
    defineAgent({});

    capture.emit({
      type: "session_start",
      sessionId: "peer-1",
      env: { SESSION_ID: "peer-1" },
      recordingAvailable: false,
    });
    await vi.waitFor(() =>
      expect(capture.send).toHaveBeenCalledWith(
        expect.objectContaining({ type: "session_start_ack" }),
      ),
    );
    capture.send.mockClear();

    const startResult = await startRecording("peer-1");
    expect(startResult).toMatchObject({ ok: false, reason: "disabled" });
    expect(capture.send).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "recording_control", action: "start" }),
    );

    const resumeResult = await resumeRecording("peer-1");
    expect(resumeResult).toMatchObject({ ok: false, reason: "disabled" });
    expect(capture.send).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "recording_control", action: "resume" }),
    );

    capture.send.mockClear();
    const pausePromise = pauseRecording("peer-1");
    await vi.waitFor(() => expect(capture.send).toHaveBeenCalled());
    const pauseCall = capture.send.mock.calls[0]?.[0] as { requestId: string };
    capture.emit({
      type: "recording_control_ack",
      sessionId: "peer-1",
      action: "pause",
      requestId: pauseCall.requestId,
      ok: true,
      reason: "applied",
    });
    await pausePromise;
    capture.restore();
  });

  it("denies start locally when recordingAvailable is false (non-child)", async () => {
    const capture = installProcessMessageCapture();
    defineAgent({});

    capture.emit({
      type: "session_start",
      sessionId: "peer-1",
      env: { SESSION_ID: "peer-1" },
      recordingAvailable: false,
    });
    await vi.waitFor(() =>
      expect(capture.send).toHaveBeenCalledWith(
        expect.objectContaining({ type: "session_start_ack" }),
      ),
    );
    capture.send.mockClear();

    const startResult = await startRecording("peer-1");
    expect(startResult).toMatchObject({ ok: false, reason: "disabled" });
    expect(capture.send).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "recording_control" }),
    );
    capture.restore();
  });

  it("does not send recording_control after session_end for the same session", async () => {
    const capture = installProcessMessageCapture();
    const onSessionEnd = vi.fn();
    defineAgent({
      onSessionStart: async ({ sessionId }) => {
        await startRecording(sessionId);
      },
      onSessionEnd,
    });

    capture.emit({
      type: "session_start",
      sessionId: "peer-1",
      env: { SESSION_ID: "peer-1", PEER_ID: "p1" },
      recordingAvailable: true,
      mixAvailable: false,
    });
    await vi.waitFor(() => expect(capture.send).not.toHaveBeenCalled());
    await vi.waitFor(() => expect(onSessionEnd).toHaveBeenCalledTimes(0));

    capture.emit({ type: "session_end", sessionId: "peer-1" });
    await vi.waitFor(() => expect(onSessionEnd).toHaveBeenCalled());

    const result = await stopRecording("peer-1");
    expect(capture.send).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, reason: "session_ended" });
    capture.restore();
  });
});

describe("conversation history control", () => {
  const childBundleEnv = process.env.__CHILD_BUNDLE_PATH__;

  beforeEach(() => {
    resetAgentIpcStateForTests();
    delete process.env.__CHILD_BUNDLE_PATH__;
  });

  afterEach(() => {
    if (childBundleEnv === undefined) {
      delete process.env.__CHILD_BUNDLE_PATH__;
    } else {
      process.env.__CHILD_BUNDLE_PATH__ = childBundleEnv;
    }
  });

  it("resolves local_mock when not a forked agent child", async () => {
    const result = await setConversationHistoryEnabled("peer-1", true);
    expect(result).toMatchObject({ ok: true, reason: "local_mock" });
  });

  it("passes endUser from session_start into ctx.user and onUserIdentified updates it once", async () => {
    const capture = installProcessMessageCapture();
    const onSessionStart = vi.fn();
    const onUserIdentified = vi.fn();
    defineAgent({ onSessionStart, onUserIdentified });
    capture.emit({
      type: "session_start",
      sessionId: "peer-u",
      env: { SESSION_ID: "peer-u" },
      endUser: { id: "u1", verified: false },
    });
    await vi.waitFor(() => expect(onSessionStart).toHaveBeenCalled());
    expect(onSessionStart.mock.calls[0]![0].user).toEqual({
      id: "u1",
      verified: false,
    });
    capture.emit({
      type: "user_identified",
      sessionId: "peer-u",
      endUser: { id: "u1", verified: true, attributes: { plan: "pro" } },
    });
    await vi.waitFor(() => expect(onUserIdentified).toHaveBeenCalledTimes(1));
    expect(onUserIdentified.mock.calls[0]![0]).toMatchObject({
      sessionId: "peer-u",
      user: { id: "u1", verified: true, attributes: { plan: "pro" } },
    });
    capture.restore();
  });

  it("passes channel, call and client to onClientJoin and client to onClientLeave", async () => {
    const capture = installProcessMessageCapture();
    const onClientJoin = vi.fn();
    const onClientLeave = vi.fn();
    defineAgent({ onClientJoin, onClientLeave });
    const call = {
      callId: "c-1",
      direction: "inbound" as const,
      from: { number: "+15550001", displayName: "Ann" },
      to: { number: "+15550002" },
      headers: { "X-Plan": "pro" },
    };
    const client = { clientId: "client-1", kind: "phone" as const, call };
    capture.emit({
      type: "session_start",
      sessionId: "peer-sip",
      env: {},
      channel: "sip",
      call,
      client,
    });
    await vi.waitFor(() => expect(onClientJoin).toHaveBeenCalled());
    expect(onClientJoin.mock.calls[0]![0]).toMatchObject({
      channel: "sip",
      call,
      client,
    });
    capture.emit({ type: "session_end", sessionId: "peer-sip" });
    await vi.waitFor(() => expect(onClientLeave).toHaveBeenCalled());
    expect(onClientLeave.mock.calls[0]![0]).toEqual({
      sessionId: "peer-sip",
      client,
    });
    capture.restore();
  });

  it("session_start whatsappCall reaches onSessionStart, and is absent otherwise", async () => {
    const capture = installProcessMessageCapture();
    const onSessionStart = vi.fn();
    defineAgent({ onSessionStart });
    capture.emit({
      type: "session_start",
      sessionId: "peer-wa1",
      env: {},
      transport: "webrtc",
      whatsappCall: { callId: "wacid.1", from: "****1234" },
    });
    capture.emit({
      type: "session_start",
      sessionId: "peer-wa2",
      env: {},
      transport: "webrtc",
    });
    await vi.waitFor(() => expect(onSessionStart).toHaveBeenCalledTimes(2));
    const byId = (id: string) =>
      onSessionStart.mock.calls
        .map((c) => c[0])
        .find((c) => c.sessionId === id);
    expect(byId("peer-wa1").whatsappCall).toEqual({
      callId: "wacid.1",
      from: "****1234",
    });
    expect(byId("peer-wa1").channel).toBe("webrtc");
    expect(byId("peer-wa2")).not.toHaveProperty("whatsappCall");
    capture.restore();
  });

  it("whatsappCall keeps a valid direction and drops an unknown one", async () => {
    const capture = installProcessMessageCapture();
    const onSessionStart = vi.fn();
    defineAgent({ onSessionStart });
    const cases: Array<[string, unknown]> = [
      ["peer-d1", "business_initiated"],
      ["peer-d2", "user_initiated"],
      ["peer-d3", "sideways"],
      ["peer-d4", 7],
    ];
    for (const [sessionId, direction] of cases)
      capture.emit({
        type: "session_start",
        sessionId,
        env: {},
        transport: "webrtc",
        whatsappCall: { callId: "c", from: "****1", direction },
      });
    await vi.waitFor(() =>
      expect(onSessionStart).toHaveBeenCalledTimes(cases.length),
    );
    const call = (id: string) =>
      onSessionStart.mock.calls.map((c) => c[0]).find((c) => c.sessionId === id)
        .whatsappCall;
    expect(call("peer-d1")).toEqual({
      callId: "c",
      from: "****1",
      direction: "business_initiated",
    });
    expect(call("peer-d2").direction).toBe("user_initiated");
    expect(call("peer-d3")).toEqual({ callId: "c", from: "****1" });
    expect(call("peer-d4")).toEqual({ callId: "c", from: "****1" });
    capture.restore();
  });

  it("whatsappCall is picked as exactly { callId, from }, and malformed values mean none", async () => {
    const capture = installProcessMessageCapture();
    const onSessionStart = vi.fn();
    defineAgent({ onSessionStart });
    const bad: Array<[string, unknown]> = [
      ["peer-wx", { callId: "c", from: "****1", phoneNumberId: "p1" }],
      ["peer-wn", { callId: "c" }],
      ["peer-wm", { callId: 5, from: "****1" }],
      ["peer-we", { callId: "c", from: "" }],
      ["peer-ws", "nope"],
    ];
    for (const [sessionId, whatsappCall] of bad)
      capture.emit({
        type: "session_start",
        sessionId,
        env: {},
        transport: "webrtc",
        whatsappCall,
      });
    await vi.waitFor(() =>
      expect(onSessionStart).toHaveBeenCalledTimes(bad.length),
    );
    const byId = (id: string) =>
      onSessionStart.mock.calls
        .map((c) => c[0])
        .find((c) => c.sessionId === id);
    expect(byId("peer-wx").whatsappCall).toEqual({
      callId: "c",
      from: "****1",
    });
    expect(Object.keys(byId("peer-wx").whatsappCall).sort()).toEqual([
      "callId",
      "from",
    ]);
    for (const id of ["peer-wn", "peer-wm", "peer-we", "peer-ws"])
      expect(byId(id)).not.toHaveProperty("whatsappCall");
    capture.restore();
  });

  it("a sip session_start (transport) is not a messaging session", async () => {
    const capture = installProcessMessageCapture();
    const onSessionStart = vi.fn();
    defineAgent({ onSessionStart });
    capture.emit({
      type: "session_start",
      sessionId: "peer-t",
      env: {},
      transport: "sip",
    });
    await vi.waitFor(() => expect(onSessionStart).toHaveBeenCalled());
    expect(isMessagingSession("peer-t")).toBe(false);
    expect(onSessionStart.mock.calls[0]![0].channel).toBe("sip");
    capture.restore();
  });

  it('legacy channel:"sip" still means sip', async () => {
    const capture = installProcessMessageCapture();
    const onSessionStart = vi.fn();
    defineAgent({ onSessionStart });
    capture.emit({
      type: "session_start",
      sessionId: "peer-l",
      env: {},
      channel: "sip",
    });
    await vi.waitFor(() => expect(onSessionStart).toHaveBeenCalled());
    expect(isMessagingSession("peer-l")).toBe(false);
    expect(onSessionStart.mock.calls[0]![0].channel).toBe("sip");
    capture.restore();
  });

  it("a messaging channel wins over a transport on the same session_start", async () => {
    const capture = installProcessMessageCapture();
    const onSessionStart = vi.fn();
    defineAgent({ onSessionStart });
    capture.emit({
      type: "session_start",
      sessionId: "peer-mt",
      env: {},
      channel: "whatsapp",
      transport: "sip",
    });
    await vi.waitFor(() => expect(onSessionStart).toHaveBeenCalled());
    expect(isMessagingSession("peer-mt")).toBe(true);
    const ctx = onSessionStart.mock.calls[0]![0];
    expect(ctx.channel).toBe("whatsapp");
    expect(ctx).not.toHaveProperty("call");
    capture.restore();
  });

  it("transport webrtc with no channel is webrtc", async () => {
    const capture = installProcessMessageCapture();
    const onSessionStart = vi.fn();
    defineAgent({ onSessionStart });
    capture.emit({
      type: "session_start",
      sessionId: "peer-tw",
      env: {},
      transport: "webrtc",
    });
    await vi.waitFor(() => expect(onSessionStart).toHaveBeenCalled());
    expect(onSessionStart.mock.calls[0]![0].channel).toBe("webrtc");
    expect(isMessagingSession("peer-tw")).toBe(false);
    capture.restore();
  });

  it.each(["whatsapp", "telegram"] as const)(
    "a %s session_start is a messaging session and never sip",
    async (channel) => {
      const capture = installProcessMessageCapture();
      const onSessionStart = vi.fn();
      defineAgent({ onSessionStart });
      capture.emit({
        type: "session_start",
        sessionId: "peer-m",
        env: {},
        channel,
      });
      await vi.waitFor(() => expect(onSessionStart).toHaveBeenCalled());
      expect(isMessagingSession("peer-m")).toBe(true);
      const ctx = onSessionStart.mock.calls[0]![0];
      expect(ctx.channel).toBe(channel);
      expect(ctx).not.toHaveProperty("call");
      capture.restore();
    },
  );

  it("defaults channel to webrtc and omits call and client when session_start has none", async () => {
    const capture = installProcessMessageCapture();
    const onSessionStart = vi.fn();
    defineAgent({ onSessionStart });
    capture.emit({ type: "session_start", sessionId: "peer-w", env: {} });
    await vi.waitFor(() => expect(onSessionStart).toHaveBeenCalled());
    const ctx = onSessionStart.mock.calls[0]![0];
    expect(ctx.channel).toBe("webrtc");
    expect(ctx).not.toHaveProperty("call");
    expect(ctx).not.toHaveProperty("client");
    capture.restore();
  });

  it("reads ctx.user from AGENT_END_USER when session_start has no endUser", async () => {
    const capture = installProcessMessageCapture();
    const onSessionStart = vi.fn();
    defineAgent({ onSessionStart });
    capture.emit({
      type: "session_start",
      sessionId: "peer-e",
      env: { AGENT_END_USER: '{"id":"u9","verified":true}' },
    });
    await vi.waitFor(() => expect(onSessionStart).toHaveBeenCalled());
    expect(onSessionStart.mock.calls[0]![0].user).toEqual({
      id: "u9",
      verified: true,
    });
    capture.restore();
  });

  it("ignores user_identified after session_end", async () => {
    const capture = installProcessMessageCapture();
    const onUserIdentified = vi.fn();
    defineAgent({ onUserIdentified });
    const acks = () =>
      capture.send.mock.calls.filter(
        (c) => (c[0] as { type: string }).type === "session_start_ack",
      ).length;
    capture.emit({ type: "session_start", sessionId: "peer-x", env: {} });
    capture.emit({ type: "session_start", sessionId: "peer-y", env: {} });
    await vi.waitFor(() => expect(acks()).toBe(2));
    capture.emit({ type: "session_end", sessionId: "peer-x" });
    capture.emit({
      type: "user_identified",
      sessionId: "peer-x",
      endUser: { id: "u1", verified: true },
    });
    // Barrier: a later message for a live session is observed by its handler.
    capture.emit({
      type: "user_identified",
      sessionId: "peer-y",
      endUser: { id: "y", verified: true },
    });
    await vi.waitFor(() => expect(onUserIdentified).toHaveBeenCalledTimes(1));
    expect(onUserIdentified.mock.calls[0]![0].sessionId).toBe("peer-y");
    expect(getSessionUser("peer-x")).toBeUndefined();
    capture.restore();
  });

  it("user_identified for one session leaves another unchanged", async () => {
    const capture = installProcessMessageCapture();
    const onUserIdentified = vi.fn();
    defineAgent({ onUserIdentified });
    for (const id of ["a", "b"]) {
      capture.emit({
        type: "session_start",
        sessionId: id,
        env: {},
        endUser: { id, verified: false },
      });
    }
    await vi.waitFor(() =>
      expect(
        capture.send.mock.calls.filter(
          (c) => (c[0] as { type: string }).type === "session_start_ack",
        ),
      ).toHaveLength(2),
    );
    capture.emit({
      type: "user_identified",
      sessionId: "a",
      endUser: { id: "a", verified: true },
    });
    await vi.waitFor(() => expect(onUserIdentified).toHaveBeenCalledTimes(1));
    expect(onUserIdentified.mock.calls[0]![0].sessionId).toBe("a");
    expect(getSessionUser("b")).toEqual({ id: "b", verified: false });
    capture.restore();
  });

  it("parseEndUserInfo rejects malformed endUser", async () => {
    const capture = installProcessMessageCapture();
    const seen: Array<unknown> = [];
    defineAgent({ onSessionStart: (ctx) => void seen.push(ctx.user) });
    capture.emit({
      type: "session_start",
      sessionId: "m1",
      env: {},
      endUser: { id: "", verified: true },
    });
    capture.emit({
      type: "session_start",
      sessionId: "m2",
      env: {},
      endUser: { id: "u1", verified: "true" },
    });
    capture.emit({
      type: "session_start",
      sessionId: "m3",
      env: { AGENT_END_USER: "not json" },
    });
    await vi.waitFor(() => expect(seen).toHaveLength(3));
    expect(seen[0]).toBeUndefined();
    expect((seen[1] as { verified: boolean }).verified).toBe(false);
    expect(seen[2]).toBeUndefined();
    capture.restore();
  });

  it("getUserHistory is a local mock outside a runner child", async () => {
    delete process.env.__CHILD_BUNDLE_PATH__;
    await expect(getUserHistory("peer-1")).resolves.toEqual({
      ok: true,
      reason: "local_mock",
      conversations: [],
    });
  });

  it("getUserHistory sends a request without a user id and resolves the response", async () => {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    const capture = installProcessMessageCapture();
    defineAgent({});
    capture.emit({
      type: "session_start",
      sessionId: "peer-h",
      env: { SESSION_ID: "peer-h" },
    });
    await vi.waitFor(() =>
      expect(capture.send).toHaveBeenCalledWith(
        expect.objectContaining({ type: "session_start_ack" }),
      ),
    );
    capture.send.mockClear();
    const p = getUserHistory("peer-h", { limit: 2 });
    await vi.waitFor(() => expect(capture.send).toHaveBeenCalled());
    const req = capture.send.mock.calls[0]![0] as Record<string, unknown>;
    expect(req).toMatchObject({
      type: "user_history_request",
      sessionId: "peer-h",
      limit: 2,
      maxTurnsPerConversation: 50,
    });
    expect(req).not.toHaveProperty("userId");
    expect(req).not.toHaveProperty("endUserId");
    const conversations = [
      {
        sessionStartedAt: "2026-11-01T10:00:00Z",
        turns: [{ role: "user", text: "hi", at: "2026-11-01T10:00:01Z" }],
      },
    ];
    capture.emit({
      type: "user_history_response",
      requestId: req.requestId,
      ok: true,
      conversations,
    });
    await expect(p).resolves.toEqual({ ok: true, conversations });
    capture.restore();
  });

  it("getUserHistory resolves reason timeout when the runner does not answer", async () => {
    vi.useFakeTimers();
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    const capture = installProcessMessageCapture();
    try {
      defineAgent({});
      capture.emit({
        type: "session_start",
        sessionId: "peer-t",
        env: { SESSION_ID: "peer-t" },
      });
      await vi.advanceTimersByTimeAsync(1000);
      const p = getUserHistory("peer-t");
      await vi.advanceTimersByTimeAsync(5001);
      await expect(p).resolves.toEqual({
        ok: false,
        reason: "timeout",
        conversations: [],
      });
    } finally {
      vi.useRealTimers();
      capture.restore();
    }
  });

  it("sends conversation_history_control IPC and awaits matching ack (enabled true)", async () => {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    const capture = installProcessMessageCapture();
    defineAgent({});

    capture.emit({
      type: "session_start",
      sessionId: "peer-1",
      env: { SESSION_ID: "peer-1" },
      conversationHistoryAvailable: true,
    });
    await vi.waitFor(() =>
      expect(capture.send).toHaveBeenCalledWith(
        expect.objectContaining({ type: "session_start_ack" }),
      ),
    );
    capture.send.mockClear();

    const ackPromise = enableConversationHistory("peer-1");
    await vi.waitFor(() => expect(capture.send).toHaveBeenCalled());
    const sent = capture.send.mock.calls[0]?.[0] as {
      type: string;
      sessionId: string;
      enabled: boolean;
      requestId: string;
    };
    expect(sent).toEqual(
      expect.objectContaining({
        type: "conversation_history_control",
        sessionId: "peer-1",
        enabled: true,
      }),
    );

    capture.emit({
      type: "conversation_history_control_ack",
      sessionId: "peer-1",
      enabled: true,
      requestId: sent.requestId,
      ok: true,
      reason: "applied",
    });

    await expect(ackPromise).resolves.toEqual({
      ok: true,
      reason: "applied",
      requestId: sent.requestId,
    });
    capture.restore();
  });

  it("sends conversation_history_control IPC and awaits matching ack (enabled false)", async () => {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    const capture = installProcessMessageCapture();
    defineAgent({});

    capture.emit({
      type: "session_start",
      sessionId: "peer-1",
      env: { SESSION_ID: "peer-1" },
      conversationHistoryAvailable: true,
    });
    await vi.waitFor(() =>
      expect(capture.send).toHaveBeenCalledWith(
        expect.objectContaining({ type: "session_start_ack" }),
      ),
    );
    capture.send.mockClear();

    const ackPromise = disableConversationHistory("peer-1");
    await vi.waitFor(() => expect(capture.send).toHaveBeenCalled());
    const sent = capture.send.mock.calls[0]?.[0] as {
      type: string;
      sessionId: string;
      enabled: boolean;
      requestId: string;
    };
    expect(sent).toEqual(
      expect.objectContaining({
        type: "conversation_history_control",
        sessionId: "peer-1",
        enabled: false,
      }),
    );

    capture.emit({
      type: "conversation_history_control_ack",
      sessionId: "peer-1",
      enabled: false,
      requestId: sent.requestId,
      ok: true,
      reason: "applied",
    });

    await expect(ackPromise).resolves.toEqual({
      ok: true,
      reason: "applied",
      requestId: sent.requestId,
    });
    capture.restore();
  });

  it("denies enable when conversationHistoryAvailable is false after session_start", async () => {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    const capture = installProcessMessageCapture();
    defineAgent({});

    capture.emit({
      type: "session_start",
      sessionId: "peer-1",
      env: { SESSION_ID: "peer-1" },
      conversationHistoryAvailable: false,
    });
    await vi.waitFor(() =>
      expect(capture.send).toHaveBeenCalledWith(
        expect.objectContaining({ type: "session_start_ack" }),
      ),
    );
    capture.send.mockClear();

    const enableResult = await enableConversationHistory("peer-1");
    expect(enableResult).toMatchObject({ ok: false, reason: "disabled" });
    expect(capture.send).not.toHaveBeenCalledWith(
      expect.objectContaining({
        type: "conversation_history_control",
        enabled: true,
      }),
    );

    capture.send.mockClear();
    const disablePromise = disableConversationHistory("peer-1");
    await vi.waitFor(() => expect(capture.send).toHaveBeenCalled());
    const disableCall = capture.send.mock.calls[0]?.[0] as {
      requestId: string;
    };
    capture.emit({
      type: "conversation_history_control_ack",
      sessionId: "peer-1",
      enabled: false,
      requestId: disableCall.requestId,
      ok: true,
      reason: "applied",
    });
    await disablePromise;
    capture.restore();
  });

  it("does not send conversation_history_control after session_end for the same session", async () => {
    const capture = installProcessMessageCapture();
    const onSessionEnd = vi.fn();
    defineAgent({ onSessionEnd });

    capture.emit({
      type: "session_start",
      sessionId: "peer-1",
      env: { SESSION_ID: "peer-1" },
      conversationHistoryAvailable: true,
    });
    await vi.waitFor(() =>
      expect(capture.send).toHaveBeenCalledWith(
        expect.objectContaining({ type: "session_start_ack" }),
      ),
    );
    capture.send.mockClear();

    capture.emit({ type: "session_end", sessionId: "peer-1" });
    await vi.waitFor(() => expect(onSessionEnd).toHaveBeenCalled());

    const result = await disableConversationHistory("peer-1");
    expect(capture.send).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, reason: "session_ended" });
    capture.restore();
  });
});

describe("play control", () => {
  const childBundleEnv = process.env.__CHILD_BUNDLE_PATH__;

  beforeEach(() => {
    resetAgentIpcStateForTests();
    delete process.env.__CHILD_BUNDLE_PATH__;
  });

  afterEach(() => {
    if (childBundleEnv === undefined) {
      delete process.env.__CHILD_BUNDLE_PATH__;
    } else {
      process.env.__CHILD_BUNDLE_PATH__ = childBundleEnv;
    }
  });

  it("resolves local_mock when not a forked agent child", async () => {
    const result = await play({
      url: "https://cdn.example.com/notify.mp3",
    });
    expect(result).toMatchObject({ ok: true, reason: "local_mock" });
    expect(result.playId).toMatch(/^local-mock-/);
  });

  it("sends play IPC and awaits matching play_ack with playId", async () => {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    const capture = installProcessMessageCapture();
    defineAgent({});

    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const ackPromise = play({
      url: "https://cdn.example.com/notify.mp3",
      sessionIds: ["peer-1", "peer-2"],
      volume: 0.8,
    });
    await vi.waitFor(() => expect(capture.send).toHaveBeenCalled());
    const sent = capture.send.mock.calls[0]?.[0] as {
      type: string;
      requestId: string;
      url: string;
      sessionIds?: string[];
      volume?: number;
    };
    expect(sent).toEqual(
      expect.objectContaining({
        type: "play",
        url: "https://cdn.example.com/notify.mp3",
        sessionIds: ["peer-1", "peer-2"],
        volume: 0.8,
      }),
    );
    expect(typeof sent.requestId).toBe("string");

    capture.emit({
      type: "play_ack",
      requestId: sent.requestId,
      ok: true,
      playId: "play-abc",
      reason: "applied",
    });

    await expect(ackPromise).resolves.toEqual({
      ok: true,
      playId: "play-abc",
      reason: "applied",
      requestId: sent.requestId,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
    capture.restore();
  });

  it("sends play_status and play_stop IPC and awaits matching acks", async () => {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    const capture = installProcessMessageCapture();
    defineAgent({});

    const statusPromise = getPlay("play-abc");
    await vi.waitFor(() => expect(capture.send).toHaveBeenCalled());
    const statusSent = capture.send.mock.calls[0]?.[0] as {
      type: string;
      requestId: string;
      playId: string;
    };
    expect(statusSent).toEqual(
      expect.objectContaining({
        type: "play_status",
        playId: "play-abc",
      }),
    );

    capture.emit({
      type: "play_status_ack",
      requestId: statusSent.requestId,
      ok: true,
      playId: "play-abc",
      status: "playing",
      reason: "applied",
    });

    await expect(statusPromise).resolves.toEqual({
      ok: true,
      playId: "play-abc",
      status: "playing",
      reason: "applied",
      requestId: statusSent.requestId,
    });

    capture.send.mockClear();
    const stopPromise = stopPlay("play-abc");
    await vi.waitFor(() => expect(capture.send).toHaveBeenCalled());
    const stopSent = capture.send.mock.calls[0]?.[0] as {
      type: string;
      requestId: string;
      playId: string;
    };
    expect(stopSent).toEqual(
      expect.objectContaining({
        type: "play_stop",
        playId: "play-abc",
      }),
    );

    capture.emit({
      type: "play_stop_ack",
      requestId: stopSent.requestId,
      ok: true,
      playId: "play-abc",
      reason: "applied",
    });

    await expect(stopPromise).resolves.toEqual({
      ok: true,
      playId: "play-abc",
      reason: "applied",
      requestId: stopSent.requestId,
    });
    capture.restore();
  });

  it("sends play_pose IPC and awaits matching play_pose_ack", async () => {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    const capture = installProcessMessageCapture();
    defineAgent({});

    const pose = {
      position: { x: 2, y: 0, z: 0 },
      orientation: { x: 0, y: 0, z: 0, w: 1 },
    };
    const posePromise = setPlayPose("play-abc", pose);
    await vi.waitFor(() => expect(capture.send).toHaveBeenCalled());
    const poseSent = capture.send.mock.calls[0]?.[0] as {
      type: string;
      requestId: string;
      playId: string;
      pose: typeof pose;
    };
    expect(poseSent).toEqual(
      expect.objectContaining({
        type: "play_pose",
        playId: "play-abc",
        pose,
      }),
    );

    capture.emit({
      type: "play_pose_ack",
      requestId: poseSent.requestId,
      ok: true,
      playId: "play-abc",
      reason: "applied",
    });

    await expect(posePromise).resolves.toEqual({
      ok: true,
      playId: "play-abc",
      reason: "applied",
      requestId: poseSent.requestId,
    });
    capture.restore();
  });

  it("times out when play_ack is not received", async () => {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    vi.useFakeTimers();
    const capture = installProcessMessageCapture();
    defineAgent({});

    const ackPromise = play({ url: "https://cdn.example.com/notify.mp3" });
    await vi.waitFor(() => expect(capture.send).toHaveBeenCalled());

    await vi.advanceTimersByTimeAsync(5000);

    await expect(ackPromise).resolves.toEqual({
      ok: false,
      reason: "timeout",
      requestId: expect.any(String),
    });
    vi.useRealTimers();
    capture.restore();
  });

  it("rejects oversized inline bytes without sending IPC", async () => {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    const capture = installProcessMessageCapture();
    defineAgent({});

    const oversized = Buffer.alloc(PLAY_BYTES_MAX_DECODED_LENGTH + 1, 1);
    const result = await play({
      url: "https://cdn.example.com/notify.mp3",
      bytes: oversized.toString("base64"),
    });

    expect(result).toMatchObject({ ok: false, reason: "invalid_payload" });
    expect(capture.send).not.toHaveBeenCalled();
    capture.restore();
  });

  it("rejects empty url without sending IPC", async () => {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    const capture = installProcessMessageCapture();
    defineAgent({});

    const result = await play({ url: "   " });
    expect(result).toMatchObject({ ok: false, reason: "invalid_payload" });
    expect(capture.send).not.toHaveBeenCalled();
    capture.restore();
  });

  it("rejects play when placement and pose are both set", async () => {
    const result = await play({
      url: "https://cdn.example.com/a.wav",
      placement: "left",
      pose: {
        position: { x: 0, y: 0, z: 0 },
        orientation: { x: 0, y: 0, z: 0, w: 1 },
      },
    });
    expect(result).toMatchObject({ ok: false, reason: "invalid_payload" });
  });

  it("sends placement on play IPC", async () => {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    const capture = installProcessMessageCapture();
    defineAgent({});

    const ackPromise = play({
      url: "https://cdn.example.com/notify.mp3",
      placement: "right",
    });
    await vi.waitFor(() => expect(capture.send).toHaveBeenCalled());
    const sent = capture.send.mock.calls[0]?.[0] as {
      type: string;
      placement?: string;
      requestId: string;
    };
    expect(sent).toMatchObject({ type: "play", placement: "right" });
    capture.emit({
      type: "play_ack",
      requestId: sent.requestId,
      ok: true,
      playId: "play-1",
      reason: "applied",
    });
    await ackPromise;
    capture.restore();
  });
});

describe("session_start recordingAvailable", () => {
  it("passes recordingAvailable to onSessionStart", async () => {
    const capture = installProcessMessageCapture();
    const onSessionStart = vi.fn();
    defineAgent({ onSessionStart });

    capture.emit({
      type: "session_start",
      sessionId: "peer-1",
      env: { SESSION_ID: "peer-1" },
      recordingAvailable: true,
      mixAvailable: false,
    });

    await vi.waitFor(() => expect(onSessionStart).toHaveBeenCalled());
    expect(onSessionStart).toHaveBeenCalledWith({
      sessionId: "peer-1",
      env: { SESSION_ID: "peer-1" },
      channel: "webrtc",
      recordingAvailable: true,
      conversationHistoryAvailable: false,
      mixAvailable: false,
      voiceLanguageSwitchAvailable: false,
      ttsPoseAvailable: false,
      speakControlAvailable: false,
      sessionTimeLimitAvailable: false,
    });
    capture.restore();
  });

  it("defaults recordingAvailable to false when omitted", async () => {
    const capture = installProcessMessageCapture();
    const onSessionStart = vi.fn();
    defineAgent({ onSessionStart });

    capture.emit({
      type: "session_start",
      sessionId: "peer-1",
      env: { SESSION_ID: "peer-1" },
    });

    await vi.waitFor(() => expect(onSessionStart).toHaveBeenCalled());
    expect(onSessionStart).toHaveBeenCalledWith({
      sessionId: "peer-1",
      env: { SESSION_ID: "peer-1" },
      channel: "webrtc",
      recordingAvailable: false,
      conversationHistoryAvailable: false,
      mixAvailable: false,
      voiceLanguageSwitchAvailable: false,
      ttsPoseAvailable: false,
      speakControlAvailable: false,
      sessionTimeLimitAvailable: false,
    });
    capture.restore();
  });
});

describe("sendBinaryToClient", () => {
  let sendMock: ReturnType<typeof installProcessSendMock>;

  afterEach(() => {
    sendMock?.restore();
    resetAgentIpcStateForTests();
  });

  it("sends binary IPC to parent", () => {
    resetAgentIpcStateForTests();
    sendMock = installProcessSendMock();
    const payload = Uint8Array.of(1, 2, 3);
    sendBinaryToClient("peer-1", payload, "sync");
    expect(sendMock.send).toHaveBeenCalledWith({
      type: "send_binary_to_client",
      sessionId: "peer-1",
      data: Buffer.from(payload),
      channel: "sync",
    });
  });

  it("wraps a Uint8Array view without copying its bytes", () => {
    resetAgentIpcStateForTests();
    sendMock = installProcessSendMock();
    const backing = new Uint8Array(16);
    const view = backing.subarray(4, 10);
    view.set([1, 2, 3, 4, 5, 6]);
    sendBinaryToClient("peer-1", view, "sync");
    const sent = sendMock.send.mock.calls[0]?.[0] as { data: Buffer };
    expect(sent.data.buffer).toBe(backing.buffer);
    expect(sent.data.byteOffset).toBe(4);
    expect(sent.data.byteLength).toBe(6);
    expect([...sent.data]).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("broadCastBinaryToClients shares one Buffer view across sessions", () => {
    resetAgentIpcStateForTests();
    sendMock = installProcessSendMock();
    const payload = Uint8Array.of(7, 8, 9);
    broadCastBinaryToClients(payload, ["a", "b"], "sync");
    const calls = sendMock.send.mock.calls.map(
      (call) => call[0] as { sessionId: string; data: Buffer },
    );
    expect(calls.map((call) => call.sessionId)).toEqual(["a", "b"]);
    expect(calls[0]?.data).toBe(calls[1]?.data);
    expect(calls[0]?.data.buffer).toBe(payload.buffer);
  });
});

describe("agentLog", () => {
  let sendMock: ReturnType<typeof installProcessSendMock>;
  let capture: ReturnType<typeof installProcessMessageCapture>;

  afterEach(() => {
    sendMock?.restore();
    capture?.restore();
    resetAgentIpcStateForTests();
  });

  it("sends structured log IPC with timestamp", () => {
    sendMock = installProcessSendMock();
    agentLog("info", "started");
    agentLog("error", "failed");
    expect(sendMock.send).toHaveBeenNthCalledWith(1, {
      type: "log",
      level: "info",
      message: "started",
      ts: expect.any(Number),
    });
    expect(sendMock.send).toHaveBeenNthCalledWith(2, {
      type: "log",
      level: "error",
      message: "failed",
      ts: expect.any(Number),
    });
  });

  it("supports debug and warn levels", () => {
    sendMock = installProcessSendMock();
    agentLog("debug", "trace");
    agentLog("warn", "careful");
    expect(sendMock.send).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ level: "debug", message: "trace" }),
    );
    expect(sendMock.send).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ level: "warn", message: "careful" }),
    );
  });

  it("includes explicit sessionId in log IPC", () => {
    sendMock = installProcessSendMock();
    agentLog("info", "hello", "session-a");
    expect(sendMock.send).toHaveBeenCalledWith({
      type: "log",
      level: "info",
      message: "hello",
      sessionId: "session-a",
      ts: expect.any(Number),
    });
  });

  it("includes structured fields and optional sessionId", () => {
    sendMock = installProcessSendMock();
    agentLog("info", "event", { count: 3, peer: "p1" }, "session-a");
    expect(sendMock.send).toHaveBeenCalledWith({
      type: "log",
      level: "info",
      message: "event",
      fields: { count: 3, peer: "p1" },
      sessionId: "session-a",
      ts: expect.any(Number),
    });
  });

  it("truncates oversized message and fields", () => {
    sendMock = installProcessSendMock();
    const longMessage = "x".repeat(3000);
    const longFields = { blob: "y".repeat(10_000) };
    agentLog("info", longMessage, longFields);
    const payload = sendMock.send.mock.calls[0]?.[0] as {
      message: string;
      fields: Record<string, unknown>;
    };
    expect(payload.message.length).toBeLessThanOrEqual(2048);
    expect(payload.message.endsWith("…[truncated]")).toBe(true);
    expect(payload.fields._agentLogFieldsTruncated).toBe(true);
  });

  it("includes active session from handler context", async () => {
    capture = installProcessMessageCapture();
    sendMock = installProcessSendMock();
    defineAgent({
      onSpeechEvent: async () => {
        agentLog("info", "inside handler");
      },
    });
    capture.emit({
      type: "speech_event",
      sessionId: "session-b",
      event: { type: "user_speech_final", text: "hi" },
    });
    await vi.waitFor(() => {
      expect(sendMock.send).toHaveBeenCalledWith({
        type: "log",
        level: "info",
        message: "inside handler",
        sessionId: "session-b",
        ts: expect.any(Number),
      });
    });
  });
});

describe("generation-aware outbound guards", () => {
  let capture: ReturnType<typeof installProcessMessageCapture>;

  beforeEach(() => {
    process.env[SESSION_START_INIT_DELAY_ENABLED_ENV] = "false";
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
  });

  afterEach(() => {
    delete process.env.__CHILD_BUNDLE_PATH__;
    capture?.restore();
    resetAgentIpcStateForTests();
    delete process.env[SESSION_START_INIT_DELAY_ENABLED_ENV];
  });

  it("allows detached sendBinaryToClient after inbound queue drains", async () => {
    capture = installProcessMessageCapture();
    defineAgent({
      onSessionStart: async () => {
        // no-op — queue becomes idle after this handler completes
      },
    });

    capture.emit({
      type: "session_start",
      sessionId: "fanout-1",
      env: { SESSION_ID: "fanout-1" },
    });
    await vi.waitFor(() => {
      expect(capture.send).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "session_start_ack",
          sessionId: "fanout-1",
          sessionUpdate: true,
          messagingChannels: ["whatsapp", "telegram", "instagram", "facebook"],
        }),
      );
    });
    capture.send.mockClear();

    // Simulate timer/Redis world loop outside handler ALS after idle drain.
    sendBinaryToClient("fanout-1", Buffer.from([9, 9]), "sync");
    expect(capture.send).toHaveBeenCalledWith({
      type: "send_binary_to_client",
      sessionId: "fanout-1",
      data: Buffer.from([9, 9]),
      channel: "sync",
    });

    sendToClient("fanout-1", { type: "tick" });
    expect(capture.send).toHaveBeenCalledWith({
      type: "send_to_client",
      sessionId: "fanout-1",
      payload: { type: "tick" },
    });
  });

  it("blocks detached outbound after session_end", async () => {
    capture = installProcessMessageCapture();
    defineAgent({
      onSessionStart: async () => {},
    });

    capture.emit({
      type: "session_start",
      sessionId: "fanout-end",
      env: { SESSION_ID: "fanout-end" },
    });
    await vi.waitFor(() => {
      expect(capture.send).toHaveBeenCalledWith(
        expect.objectContaining({ type: "session_start_ack" }),
      );
    });
    capture.emit({ type: "session_end", sessionId: "fanout-end" });
    await vi.waitFor(() => {
      // session_end processing may emit logs; clear then assert drop
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    capture.send.mockClear();

    sendBinaryToClient("fanout-end", Buffer.from([1]), "sync");
    sendToClient("fanout-end", { type: "tick" });
    expect(capture.send).not.toHaveBeenCalled();
  });

  it("blocks old handler outbound after session_end + same-id reuse", async () => {
    capture = installProcessMessageCapture();
    let releaseOld!: () => void;
    const oldGate = new Promise<void>((resolve) => {
      releaseOld = resolve;
    });
    let oldHandlerReached = false;

    defineAgent({
      onSessionStart: async ({ sessionId }) => {
        if (sessionId === "reuse-1" && !oldHandlerReached) {
          oldHandlerReached = true;
          await oldGate;
          speak(sessionId, "stale-speak");
          sendBinaryToClient(sessionId, Buffer.from([1]));
          disconnectClient(sessionId);
          agentLog("info", "stale-log", sessionId);
          sendToClient(sessionId, { type: "stale" });
        } else {
          speak(sessionId, "fresh-speak");
          sendToClient(sessionId, { type: "fresh" });
        }
      },
    });

    capture.emit({
      type: "session_start",
      sessionId: "reuse-1",
      env: { SESSION_ID: "reuse-1" },
    });
    await vi.waitFor(() => expect(oldHandlerReached).toBe(true));

    capture.emit({ type: "session_end", sessionId: "reuse-1" });
    capture.emit({
      type: "session_start",
      sessionId: "reuse-1",
      env: { SESSION_ID: "reuse-1" },
    });

    await vi.waitFor(() => {
      expect(capture.send).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "speak",
          sessionId: "reuse-1",
          text: "fresh-speak",
        }),
      );
    });

    const sendsBeforeOld = capture.send.mock.calls.length;
    releaseOld();
    await new Promise((resolve) => setTimeout(resolve, 30));

    const newCalls = capture.send.mock.calls.slice(sendsBeforeOld);
    expect(
      newCalls.some(
        (call) =>
          (call[0] as { type?: string; text?: string }).type === "speak" &&
          (call[0] as { text?: string }).text === "stale-speak",
      ),
    ).toBe(false);
    expect(
      newCalls.some(
        (call) => (call[0] as { type?: string }).type === "send_to_client",
      ),
    ).toBe(false);
    expect(
      newCalls.some(
        (call) =>
          (call[0] as { type?: string }).type === "send_binary_to_client",
      ),
    ).toBe(false);
    expect(
      newCalls.some(
        (call) => (call[0] as { type?: string }).type === "disconnect_client",
      ),
    ).toBe(false);
    expect(
      newCalls.some(
        (call) =>
          (call[0] as { type?: string; message?: string }).type === "log" &&
          (call[0] as { message?: string }).message === "stale-log",
      ),
    ).toBe(false);
  });
});

describe("voice switch primitives", () => {
  let capture: ReturnType<typeof installProcessMessageCapture>;
  const childBundleEnv = process.env.__CHILD_BUNDLE_PATH__;

  beforeEach(() => {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    capture = installProcessMessageCapture();
    defineAgent({});
  });

  afterEach(() => {
    vi.useRealTimers();
    capture.restore();
    resetAgentIpcStateForTests();
    if (childBundleEnv === undefined) delete process.env.__CHILD_BUNDLE_PATH__;
    else process.env.__CHILD_BUNDLE_PATH__ = childBundleEnv;
  });

  const sentOf = (type: string) =>
    capture.send.mock.calls
      .map((c) => c[0] as Record<string, unknown>)
      .filter((m) => m.type === type);

  it("prepareVoiceLanguage sends voice_language_prepare with the options and resolves on the result", async () => {
    const promise = prepareVoiceLanguage("s1", {
      scope: "both",
      language: "de",
      voice: "de",
      stt: "de",
    });
    await vi.waitFor(() =>
      expect(sentOf("voice_language_prepare")).toHaveLength(1),
    );
    const sent = sentOf("voice_language_prepare")[0]!;
    expect(sent).toEqual({
      type: "voice_language_prepare",
      sessionId: "s1",
      requestId: expect.any(String),
      options: { language: "de", scope: "both", voice: "de", stt: "de" },
    });
    capture.emit({
      type: "voice_language_prepare_result",
      sessionId: "s1",
      requestId: sent.requestId,
      ok: true,
      ready: true,
      reason: "ready",
      language: "de",
    });
    await expect(promise).resolves.toEqual({
      ok: true,
      ready: true,
      reason: "ready",
      language: "de",
    });
  });

  it("prepareVoiceLanguage times out after 50 s when the runner never answers", async () => {
    vi.useFakeTimers();
    const promise = prepareVoiceLanguage("s1", { language: "de" });
    let settled = false;
    void promise.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(49_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(promise).resolves.toEqual({
      ok: false,
      ready: false,
      reason: "timeout",
      message: "The voice switch did not finish in time; try again.",
    });
  });

  it("prepareVoiceLanguage rejects an invalid scope and empty options without sending", async () => {
    await expect(
      prepareVoiceLanguage("s1", { language: "de", scope: "x" as never }),
    ).resolves.toMatchObject({ ok: false, reason: "invalid_scope" });
    await expect(prepareVoiceLanguage("s1", {})).resolves.toMatchObject({
      ok: false,
      reason: "nothing_to_apply",
    });
    expect(sentOf("voice_language_prepare")).toHaveLength(0);
  });

  it("replayLastUtterance sends voice_replay_last and resolves on the result", async () => {
    const promise = replayLastUtterance("s1");
    await vi.waitFor(() => expect(sentOf("voice_replay_last")).toHaveLength(1));
    const sent = sentOf("voice_replay_last")[0]!;
    expect(sent).toEqual({
      type: "voice_replay_last",
      sessionId: "s1",
      requestId: expect.any(String),
    });
    capture.emit({
      type: "voice_replay_last_result",
      sessionId: "s1",
      requestId: sent.requestId,
      ok: true,
      reason: "replayed",
    });
    await expect(promise).resolves.toEqual({ ok: true, reason: "replayed" });
  });

  it("replayLastUtterance times out after 10 s", async () => {
    vi.useFakeTimers();
    const promise = replayLastUtterance("s1");
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(promise).resolves.toEqual({ ok: false, reason: "timeout" });
  });

  it("resolves pending prepare and replay calls on reset", async () => {
    const prepare = prepareVoiceLanguage("s1", { language: "de" });
    const replay = replayLastUtterance("s1");
    resetAgentIpcStateForTests();
    await expect(prepare).resolves.toEqual({
      ok: false,
      ready: false,
      reason: "reset",
    });
    await expect(replay).resolves.toEqual({ ok: false, reason: "reset" });
  });

  it("getVoiceLanguageSwitchSettings reads session_start and clears on session_end; absent means undefined", async () => {
    const settings = {
      waitMessageMode: "immediate",
      waitMessageSkipWhenReady: true,
      waitMessages: { en: "Wait" },
      readyMessageMinMs: 1500,
      readyMessages: { de: "Weiter" },
    };
    capture.emit({
      type: "session_start",
      sessionId: "s1",
      env: {},
      voiceLanguageSwitch: settings,
    });
    capture.emit({ type: "session_start", sessionId: "s2", env: {} });
    await vi.waitFor(() => expect(sentOf("session_start_ack")).toHaveLength(2));
    expect(getVoiceLanguageSwitchSettings("s1")).toEqual(settings);
    expect(getVoiceLanguageSwitchSettings("s2")).toBeUndefined();
    capture.emit({ type: "session_end", sessionId: "s1" });
    await vi.waitFor(() =>
      expect(getVoiceLanguageSwitchSettings("s1")).toBeUndefined(),
    );
  });

  it("passes replay: true from the speech event to onUserSpeechFinal", async () => {
    resetAgentIpcStateForTests();
    const finals: Array<{ text: string; replay?: boolean }> = [];
    defineAgent({
      onUserSpeechFinal: (ctx) => {
        finals.push({ text: ctx.text, replay: ctx.replay });
      },
    });
    capture.emit({ type: "session_start", sessionId: "s1", env: {} });
    capture.emit({
      type: "speech_event",
      sessionId: "s1",
      event: { type: "user_speech_final", text: "hallo", replay: true },
    });
    capture.emit({
      type: "speech_event",
      sessionId: "s1",
      event: { type: "user_speech_final", text: "hi" },
    });
    await vi.waitFor(() => expect(finals).toHaveLength(2));
    expect(finals[0]).toEqual({ text: "hallo", replay: true });
    expect(finals[1]).toEqual({ text: "hi", replay: undefined });
  });
});

describe("project service", () => {
  it("getService returns null without AGENT_SERVICE_URL", () => {
    expect(getService({ AGENT_SERVICE_TOKEN: "t" })).toBeNull();
    expect(getService({ AGENT_SERVICE_URL: "https://s" })).toBeNull();
    expect(getService({})).toBeNull();
  });

  it("getService reads name, url and token", () => {
    expect(
      getService({
        AGENT_SERVICE_NAME: "api",
        AGENT_SERVICE_URL: "https://svc.internal",
        AGENT_SERVICE_TOKEN: "tok",
      }),
    ).toEqual({ name: "api", url: "https://svc.internal", token: "tok" });
    expect(
      getService({ AGENT_SERVICE_URL: "https://s", AGENT_SERVICE_TOKEN: "t" })
        ?.name,
    ).toBe("service");
  });

  it("serviceFetch sends the bearer token and joins the path", async () => {
    const fetchMock = vi.fn(async () => new Response("ok"));
    vi.stubGlobal("fetch", fetchMock);
    try {
      await serviceFetch(
        "/hello",
        { method: "POST" },
        {
          AGENT_SERVICE_URL: "https://svc.internal",
          AGENT_SERVICE_TOKEN: "tok",
        },
      );
      const [url, init] = fetchMock.mock.calls[0] as unknown as [
        string,
        RequestInit,
      ];
      expect(url).toBe("https://svc.internal/hello");
      expect(init.method).toBe("POST");
      expect(new Headers(init.headers).get("Authorization")).toBe("Bearer tok");
      expect(init.signal).toBeInstanceOf(AbortSignal);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("serviceFetch throws AGENT_SERVICE_UNAVAILABLE without a service", async () => {
    await expect(serviceFetch("/x", undefined, {})).rejects.toMatchObject({
      code: "AGENT_SERVICE_UNAVAILABLE",
    });
  });
});
