import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  defineAgent,
  dialClient,
  disconnectClient,
  holdClient,
  resetAgentIpcStateForTests,
  resumeClient,
  sendDtmf,
} from "../src/runtime.js";
import {
  installProcessMessageCapture,
  installProcessSendMock,
} from "./helpers/process-mock.js";

type Capture = ReturnType<typeof installProcessMessageCapture>;

const CALL = {
  callId: "c1",
  direction: "inbound" as const,
  from: { number: "+15550001" },
  to: { number: "+15550002" },
  headers: {},
};

const PHONE = { clientId: "ph-1", kind: "phone" as const, call: CALL };
const PHONE2 = { clientId: "ph-2", kind: "phone" as const, call: CALL };
const BROWSER = { clientId: "br-1", kind: "browser" as const };

const childBundleEnv = process.env.__CHILD_BUNDLE_PATH__;

async function start(
  capture: Capture,
  clients: Array<typeof PHONE | typeof BROWSER>,
  telephonyAvailable: boolean | null = true,
  handlers: Parameters<typeof defineAgent>[0] = {},
): Promise<void> {
  defineAgent(handlers);
  let acks = 0;
  for (const client of clients) {
    capture.emit({
      type: "session_start",
      sessionId: "s1",
      env: { SESSION_ID: "s1" },
      client,
      ...(telephonyAvailable === null ? {} : { telephonyAvailable }),
    });
    acks += 1;
    // One join at a time: a new session_start replaces the queued one of the same id.
    await vi.waitFor(() =>
      expect(
        capture.send.mock.calls.filter(
          (c) => (c[0] as { type: string }).type === "session_start_ack",
        ),
      ).toHaveLength(acks),
    );
  }
  capture.send.mockClear();
}

function telephonySends(capture: Capture): Array<Record<string, unknown>> {
  return capture.send.mock.calls
    .map((c) => c[0] as Record<string, unknown>)
    .filter((m) => m.type === "telephony_control");
}

describe("telephony agent functions", () => {
  let capture: Capture;

  beforeEach(() => {
    resetAgentIpcStateForTests();
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    capture = installProcessMessageCapture();
  });

  afterEach(() => {
    capture.restore();
    vi.useRealTimers();
    if (childBundleEnv === undefined) delete process.env.__CHILD_BUNDLE_PATH__;
    else process.env.__CHILD_BUNDLE_PATH__ = childBundleEnv;
  });

  describe("sendDtmf", () => {
    it("sends the request for the only phone client and resolves with the ack result", async () => {
      await start(capture, [PHONE, BROWSER]);
      const p = sendDtmf("s1", { digits: "12,#", durationMs: 80, gapMs: 40 });
      await vi.waitFor(() => expect(telephonySends(capture)).toHaveLength(1));
      const sent = telephonySends(capture)[0]!;
      expect(sent).toEqual({
        type: "telephony_control",
        sessionId: "s1",
        action: "send_dtmf",
        clientId: "ph-1",
        digits: "12,#",
        durationMs: 80,
        gapMs: 40,
        requestId: expect.any(String),
      });
      capture.emit({
        type: "telephony_control_ack",
        sessionId: "s1",
        action: "send_dtmf",
        requestId: sent.requestId,
        result: "sent",
      });
      await expect(p).resolves.toBe("sent");
    });

    it("passes a runner invalid_options ack through to the caller", async () => {
      await start(capture, [PHONE]);
      const p = sendDtmf("s1", { digits: "1" });
      await vi.waitFor(() => expect(telephonySends(capture)).toHaveLength(1));
      const sent = telephonySends(capture)[0]!;
      capture.emit({
        type: "telephony_control_ack",
        sessionId: "s1",
        action: "send_dtmf",
        requestId: sent.requestId,
        result: "invalid_options",
      });
      await expect(p).resolves.toBe("invalid_options");
    });

    it("omits durationMs and gapMs when not given", async () => {
      await start(capture, [PHONE]);
      const p = sendDtmf("s1", { digits: "5" });
      await vi.waitFor(() => expect(telephonySends(capture)).toHaveLength(1));
      const sent = telephonySends(capture)[0]!;
      expect(sent).not.toHaveProperty("durationMs");
      expect(sent).not.toHaveProperty("gapMs");
      capture.emit({
        type: "telephony_control_ack",
        sessionId: "s1",
        action: "send_dtmf",
        requestId: sent.requestId,
        result: "sent",
      });
      await p;
    });

    it.each([[false], [null]])(
      "returns unsupported and sends no IPC when telephonyAvailable is %s",
      async (flag) => {
        await start(capture, [PHONE], flag);
        await expect(sendDtmf("s1", { digits: "1" })).resolves.toBe(
          "unsupported",
        );
        expect(telephonySends(capture)).toHaveLength(0);
      },
    );

    it.each([["12x"], ["1".repeat(33)], [""], ["a"], ["1 2"]])(
      "rejects digits %j without IPC",
      async (digits) => {
        await start(capture, [PHONE]);
        await expect(sendDtmf("s1", { digits })).resolves.toBe(
          "invalid_digits",
        );
        expect(telephonySends(capture)).toHaveLength(0);
      },
    );

    it("accepts 32 digits including * # A-D and commas", async () => {
      await start(capture, [PHONE]);
      const digits = "0123456789*#ABCD,,,,,,,,,,,,,,,,".slice(0, 32);
      void sendDtmf("s1", { digits });
      await vi.waitFor(() => expect(telephonySends(capture)).toHaveLength(1));
    });

    it("several phone clients and no clientId -> invalid_client, no IPC", async () => {
      await start(capture, [PHONE, PHONE2]);
      await expect(sendDtmf("s1", { digits: "1" })).resolves.toBe(
        "invalid_client",
      );
      expect(telephonySends(capture)).toHaveLength(0);
    });

    it("no phone client and no clientId -> invalid_client", async () => {
      await start(capture, [BROWSER]);
      await expect(sendDtmf("s1", { digits: "1" })).resolves.toBe(
        "invalid_client",
      );
    });

    it("a browser clientId -> not_phone, an unknown one -> invalid_client", async () => {
      await start(capture, [PHONE, BROWSER]);
      await expect(
        sendDtmf("s1", { clientId: "br-1", digits: "1" }),
      ).resolves.toBe("not_phone");
      await expect(
        sendDtmf("s1", { clientId: "nope", digits: "1" }),
      ).resolves.toBe("invalid_client");
      expect(telephonySends(capture)).toHaveLength(0);
    });

    it("an explicit clientId picks that phone among several", async () => {
      await start(capture, [PHONE, PHONE2]);
      void sendDtmf("s1", { clientId: "ph-2", digits: "9" });
      await vi.waitFor(() => expect(telephonySends(capture)).toHaveLength(1));
      expect(telephonySends(capture)[0]).toMatchObject({ clientId: "ph-2" });
    });

    it("passes through the runner's own rejection results", async () => {
      await start(capture, [PHONE]);
      const p = sendDtmf("s1", { digits: "1" });
      await vi.waitFor(() => expect(telephonySends(capture)).toHaveLength(1));
      capture.emit({
        type: "telephony_control_ack",
        sessionId: "s1",
        action: "send_dtmf",
        requestId: telephonySends(capture)[0]!.requestId,
        result: "unsupported",
      });
      await expect(p).resolves.toBe("unsupported");
    });

    it("an unknown ack result is treated as unsupported", async () => {
      await start(capture, [PHONE]);
      const p = sendDtmf("s1", { digits: "1" });
      await vi.waitFor(() => expect(telephonySends(capture)).toHaveLength(1));
      capture.emit({
        type: "telephony_control_ack",
        sessionId: "s1",
        action: "send_dtmf",
        requestId: telephonySends(capture)[0]!.requestId,
        result: "banana",
      });
      await expect(p).resolves.toBe("unsupported");
    });

    it("resolves timeout when no ack arrives, after 5 s plus the send time", async () => {
      await start(capture, [PHONE]);
      vi.useFakeTimers();
      let settled: string | undefined;
      void sendDtmf("s1", { digits: "12" }).then((r) => {
        settled = r;
      });
      await vi.advanceTimersByTimeAsync(5000 + 2 * (100 + 70) - 1);
      expect(settled).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toBe("timeout");
    });

    it("resolves session_ended when the session ends while waiting", async () => {
      await start(capture, [PHONE]);
      const p = sendDtmf("s1", { digits: "1" });
      await vi.waitFor(() => expect(telephonySends(capture)).toHaveLength(1));
      capture.emit({ type: "session_end", sessionId: "s1", client: PHONE });
      await expect(p).resolves.toBe("session_ended");
    });

    it("returns session_ended without IPC after the session ended", async () => {
      await start(capture, [PHONE]);
      capture.emit({ type: "session_end", sessionId: "s1", client: PHONE });
      await new Promise((r) => setTimeout(r, 20));
      await expect(sendDtmf("s1", { digits: "1" })).resolves.toBe(
        "session_ended",
      );
      expect(telephonySends(capture)).toHaveLength(0);
    });
  });

  describe("dialClient", () => {
    const ack = (
      sent: Record<string, unknown>,
      extra: Record<string, unknown>,
    ) =>
      capture.emit({
        type: "telephony_control_ack",
        sessionId: "s1",
        action: "dial",
        requestId: sent.requestId,
        ...extra,
      });

    it("sends dial with to and the default ring bound, and resolves answered with the clientId", async () => {
      await start(capture, [PHONE]);
      const p = dialClient("s1", { to: "+15550123" });
      await vi.waitFor(() => expect(telephonySends(capture)).toHaveLength(1));
      const sent = telephonySends(capture)[0]!;
      expect(sent).toEqual({
        type: "telephony_control",
        sessionId: "s1",
        action: "dial",
        to: "+15550123",
        timeoutMs: 30000,
        requestId: expect.any(String),
      });
      expect(sent).not.toHaveProperty("clientId");
      ack(sent, { result: "answered", clientId: "phone-dial-1" });
      await expect(p).resolves.toEqual({
        result: "answered",
        clientId: "phone-dial-1",
      });
    });

    it("passes an explicit timeoutMs and carries the reason of a failed call", async () => {
      await start(capture, [PHONE]);
      const p = dialClient("s1", { to: "+15550123", timeoutMs: 8000 });
      await vi.waitFor(() => expect(telephonySends(capture)).toHaveLength(1));
      const sent = telephonySends(capture)[0]!;
      expect(sent).toMatchObject({ timeoutMs: 8000 });
      ack(sent, { result: "failed", reason: "carrier_5xx", clientId: "x" });
      await expect(p).resolves.toEqual({
        result: "failed",
        reason: "carrier_5xx",
      });
    });

    it.each(["busy", "no_answer", "rejected", "not_allowed", "unsupported"])(
      "resolves %s from the ack",
      async (result) => {
        await start(capture, [PHONE]);
        const p = dialClient("s1", { to: "+15550123" });
        await vi.waitFor(() => expect(telephonySends(capture)).toHaveLength(1));
        ack(telephonySends(capture)[0]!, { result });
        await expect(p).resolves.toEqual({ result });
      },
    );

    it("a runner's invalid_options ack is passed through, not read as unsupported", async () => {
      await start(capture, [PHONE]);
      const p = dialClient("s1", { to: "+15550123" });
      await vi.waitFor(() => expect(telephonySends(capture)).toHaveLength(1));
      ack(telephonySends(capture)[0]!, { result: "invalid_options" });
      await expect(p).resolves.toEqual({ result: "invalid_options" });
    });

    it("an old runner's ack for an unknown action reads as unsupported", async () => {
      await start(capture, [PHONE]);
      const p = dialClient("s1", { to: "+15550123" });
      await vi.waitFor(() => expect(telephonySends(capture)).toHaveLength(1));
      ack(telephonySends(capture)[0]!, { result: "banana" });
      await expect(p).resolves.toEqual({ result: "unsupported" });
    });

    it("resolves unsupported without IPC when telephony is not available", async () => {
      await start(capture, [PHONE], false);
      await expect(dialClient("s1", { to: "+15550123" })).resolves.toEqual({
        result: "unsupported",
      });
      expect(telephonySends(capture)).toHaveLength(0);
    });

    it("resolves unsupported without IPC when the runner never advertised telephony", async () => {
      await start(capture, [PHONE], null);
      await expect(dialClient("s1", { to: "+15550123" })).resolves.toEqual({
        result: "unsupported",
      });
      expect(telephonySends(capture)).toHaveLength(0);
    });

    it("resolves unsupported for a sip: target without IPC", async () => {
      await start(capture, [PHONE]);
      await expect(
        dialClient("s1", { to: "sip:alice@example.com" }),
      ).resolves.toEqual({ result: "unsupported" });
      expect(telephonySends(capture)).toHaveLength(0);
    });

    it.each([
      "15550123",
      "+0555",
      "+1",
      "+1234567",
      "+1555 0123",
      "+15550123456789012",
      "",
    ])("rejects the non-E.164 number %j without IPC", async (to) => {
      await start(capture, [PHONE]);
      await expect(dialClient("s1", { to })).resolves.toEqual({
        result: "invalid_options",
      });
      expect(telephonySends(capture)).toHaveLength(0);
    });

    it.each([4999, 60001, 5000.5, Number.NaN])(
      "rejects timeoutMs %s without IPC",
      async (timeoutMs) => {
        await start(capture, [PHONE]);
        await expect(
          dialClient("s1", { to: "+15550123", timeoutMs }),
        ).resolves.toEqual({ result: "invalid_options" });
        expect(telephonySends(capture)).toHaveLength(0);
      },
    );

    it("accepts the shortest allowed number +12345678", async () => {
      await start(capture, [PHONE]);
      void dialClient("s1", { to: "+12345678" });
      await vi.waitFor(() => expect(telephonySends(capture)).toHaveLength(1));
    });

    it.each([5000, 60000])(
      "accepts the boundary timeoutMs %s",
      async (timeoutMs) => {
        await start(capture, [PHONE]);
        void dialClient("s1", { to: "+15550123", timeoutMs });
        await vi.waitFor(() => expect(telephonySends(capture)).toHaveLength(1));
      },
    );

    it("the ack bound is timeoutMs plus 30 s", async () => {
      await start(capture, [PHONE]);
      vi.useFakeTimers();
      let settled: string | undefined;
      void dialClient("s1", { to: "+15550123", timeoutMs: 10000 }).then((r) => {
        settled = r.result;
      });
      await vi.advanceTimersByTimeAsync(10000 + 30000 - 1);
      expect(settled).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toBe("timeout");
    });

    it("resolves session_ended when the session ends while ringing", async () => {
      await start(capture, [PHONE]);
      const p = dialClient("s1", { to: "+15550123" });
      await vi.waitFor(() => expect(telephonySends(capture)).toHaveLength(1));
      capture.emit({ type: "session_end", sessionId: "s1", client: PHONE });
      await expect(p).resolves.toEqual({ result: "session_ended" });
    });

    it("returns session_ended without IPC after the session ended", async () => {
      await start(capture, [PHONE]);
      capture.emit({ type: "session_end", sessionId: "s1", client: PHONE });
      await new Promise((r) => setTimeout(r, 20));
      await expect(dialClient("s1", { to: "+15550123" })).resolves.toEqual({
        result: "session_ended",
      });
      expect(telephonySends(capture)).toHaveLength(0);
    });
  });

  describe.each([
    ["holdClient", holdClient, "hold"],
    ["resumeClient", resumeClient, "resume"],
  ] as const)("%s", (_name, fn, action) => {
    it("sends the request and resolves with the ack result", async () => {
      await start(capture, [PHONE, BROWSER]);
      const p = fn("s1", { clientId: "ph-1" });
      await vi.waitFor(() => expect(telephonySends(capture)).toHaveLength(1));
      const sent = telephonySends(capture)[0]!;
      expect(sent).toEqual({
        type: "telephony_control",
        sessionId: "s1",
        action,
        clientId: "ph-1",
        requestId: expect.any(String),
      });
      capture.emit({
        type: "telephony_control_ack",
        sessionId: "s1",
        action,
        requestId: sent.requestId,
        result: "ok",
      });
      await expect(p).resolves.toBe("ok");
    });

    it("capability false -> unsupported, no IPC", async () => {
      await start(capture, [PHONE], false);
      await expect(fn("s1", { clientId: "ph-1" })).resolves.toBe("unsupported");
      expect(telephonySends(capture)).toHaveLength(0);
    });

    it("browser -> not_phone, unknown -> invalid_client, no IPC", async () => {
      await start(capture, [PHONE, BROWSER]);
      await expect(fn("s1", { clientId: "br-1" })).resolves.toBe("not_phone");
      await expect(fn("s1", { clientId: "zz" })).resolves.toBe(
        "invalid_client",
      );
      expect(telephonySends(capture)).toHaveLength(0);
    });

    it("times out after 5 s without an ack", async () => {
      await start(capture, [PHONE]);
      vi.useFakeTimers();
      let settled: string | undefined;
      void fn("s1", { clientId: "ph-1" }).then((r) => {
        settled = r;
      });
      await vi.advanceTimersByTimeAsync(4999);
      expect(settled).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toBe("timeout");
    });
  });

  describe("events", () => {
    it("delivers dtmf to onDtmf", async () => {
      const onDtmf = vi.fn();
      await start(capture, [PHONE], true, { onDtmf });
      capture.emit({
        type: "dtmf",
        sessionId: "s1",
        clientId: "ph-1",
        digit: "#",
      });
      await vi.waitFor(() =>
        expect(onDtmf).toHaveBeenCalledWith({
          sessionId: "s1",
          clientId: "ph-1",
          digit: "#",
        }),
      );
    });

    it.each(["ringing", "answered", "busy", "no_answer", "failed", "ended"])(
      "delivers client_state_change %s to onClientStateChange",
      async (state) => {
        const onClientStateChange = vi.fn();
        await start(capture, [PHONE], true, { onClientStateChange });
        capture.emit({
          type: "client_state_change",
          sessionId: "s1",
          clientId: "ph-1",
          state,
        });
        await vi.waitFor(() =>
          expect(onClientStateChange).toHaveBeenCalledWith({
            sessionId: "s1",
            clientId: "ph-1",
            state,
          }),
        );
      },
    );

    it("does not require the handlers to exist", async () => {
      await start(capture, [PHONE]);
      capture.emit({
        type: "dtmf",
        sessionId: "s1",
        clientId: "ph-1",
        digit: "1",
      });
      capture.emit({
        type: "client_state_change",
        sessionId: "s1",
        clientId: "ph-1",
        state: "ended",
      });
      await new Promise((r) => setTimeout(r, 10));
      expect(capture.send).not.toHaveBeenCalled();
    });
  });
});

describe("disconnectClient with clientId", () => {
  let sendMock: ReturnType<typeof installProcessSendMock>;

  beforeEach(() => {
    resetAgentIpcStateForTests();
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
  });

  afterEach(() => {
    sendMock?.restore();
    if (childBundleEnv === undefined) delete process.env.__CHILD_BUNDLE_PATH__;
    else process.env.__CHILD_BUNDLE_PATH__ = childBundleEnv;
  });

  it("old call shape is unchanged", () => {
    sendMock = installProcessSendMock();
    disconnectClient("peer-1");
    expect(sendMock.send.mock.calls[0]![0]).toEqual({
      type: "disconnect_client",
      sessionId: "peer-1",
      reason: undefined,
    });
    expect(sendMock.send.mock.calls[0]![0]).not.toHaveProperty("clientId");
  });

  it("carries clientId and reason when given", () => {
    sendMock = installProcessSendMock();
    disconnectClient("peer-1", { clientId: "ph-1", reason: "done" });
    expect(sendMock.send).toHaveBeenCalledWith({
      type: "disconnect_client",
      sessionId: "peer-1",
      clientId: "ph-1",
      reason: "done",
    });
  });
});

describe("multi-party clients and input hardening", () => {
  let capture: Capture;

  beforeEach(() => {
    resetAgentIpcStateForTests();
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    capture = installProcessMessageCapture();
  });

  afterEach(() => {
    capture.restore();
    if (childBundleEnv === undefined) delete process.env.__CHILD_BUNDLE_PATH__;
    else process.env.__CHILD_BUNDLE_PATH__ = childBundleEnv;
  });

  const sessionStartWithCall = {
    type: "session_start",
    sessionId: "s1",
    env: { SESSION_ID: "s1" },
    channel: "sip",
    call: CALL,
    client: PHONE,
    telephonyAvailable: true,
  };

  async function startSession(
    handlers: Parameters<typeof defineAgent>[0],
  ): Promise<void> {
    defineAgent(handlers);
    capture.emit(sessionStartWithCall);
    await vi.waitFor(() =>
      expect(capture.send).toHaveBeenCalledWith(
        expect.objectContaining({ type: "session_start_ack" }),
      ),
    );
    capture.send.mockClear();
  }

  it("client_join fires onClientJoin once and adds the client to the registry", async () => {
    const onClientJoin = vi.fn();
    await startSession({ onClientJoin });
    expect(onClientJoin).toHaveBeenCalledTimes(1);
    await expect(
      sendDtmf("s1", { clientId: "ph-2", digits: "1" }),
    ).resolves.toBe("invalid_client");

    capture.emit({ type: "client_join", sessionId: "s1", client: PHONE2 });
    await vi.waitFor(() => expect(onClientJoin).toHaveBeenCalledTimes(2));
    expect(onClientJoin.mock.calls[1]![0]).toMatchObject({
      sessionId: "s1",
      client: PHONE2,
    });

    void sendDtmf("s1", { clientId: "ph-2", digits: "1" });
    await vi.waitFor(() => expect(telephonySends(capture)).toHaveLength(1));
    expect(telephonySends(capture)[0]).toMatchObject({ clientId: "ph-2" });
    // Two phones now: no clientId is ambiguous.
    await expect(sendDtmf("s1", { digits: "1" })).resolves.toBe(
      "invalid_client",
    );
  });

  it("an agent with only onSessionStart is not called for an extra client", async () => {
    const onSessionStart = vi.fn();
    await startSession({ onSessionStart });
    expect(onSessionStart).toHaveBeenCalledTimes(1);
    capture.emit({ type: "client_join", sessionId: "s1", client: PHONE2 });
    await new Promise((r) => setTimeout(r, 20));
    expect(onSessionStart).toHaveBeenCalledTimes(1);
  });

  it("a browser join keeps the phone call context of the session", async () => {
    const onClientJoin = vi.fn();
    await startSession({ onClientJoin });
    capture.emit({ type: "client_join", sessionId: "s1", client: BROWSER });
    await vi.waitFor(() => expect(onClientJoin).toHaveBeenCalledTimes(2));
    expect(onClientJoin.mock.calls[1]![0]).toMatchObject({
      channel: "sip",
      call: CALL,
      client: BROWSER,
    });
  });

  it("client_leave resolves only that client's acks, fires onClientLeave and removes the client", async () => {
    const onClientLeave = vi.fn();
    await startSession({ onClientLeave });
    capture.emit({ type: "client_join", sessionId: "s1", client: PHONE2 });
    await new Promise((r) => setTimeout(r, 20));
    capture.send.mockClear();
    const p1 = sendDtmf("s1", { clientId: "ph-1", digits: "1" });
    const p2 = sendDtmf("s1", { clientId: "ph-2", digits: "2" });
    await vi.waitFor(() => expect(telephonySends(capture).length).toBe(2));
    let p1Settled = false;
    void p1.then(() => {
      p1Settled = true;
    });

    capture.emit({
      type: "client_leave",
      sessionId: "s1",
      clientId: "ph-2",
      reason: "hangup",
    });
    await expect(p2).resolves.toBe("client_left");
    await vi.waitFor(() =>
      expect(onClientLeave).toHaveBeenCalledWith({
        sessionId: "s1",
        client: PHONE2,
      }),
    );
    expect(p1Settled).toBe(false);
    await expect(
      sendDtmf("s1", { clientId: "ph-2", digits: "1" }),
    ).resolves.toBe("invalid_client");

    const first = telephonySends(capture).find((m) => m.clientId === "ph-1")!;
    capture.emit({
      type: "telephony_control_ack",
      sessionId: "s1",
      action: "send_dtmf",
      requestId: first.requestId,
      result: "sent",
    });
    await expect(p1).resolves.toBe("sent");
  });

  it("session_end still clears every client", async () => {
    await startSession({});
    capture.emit({ type: "client_join", sessionId: "s1", client: PHONE2 });
    await new Promise((r) => setTimeout(r, 20));
    capture.emit({ type: "session_end", sessionId: "s1" });
    await new Promise((r) => setTimeout(r, 20));
    await expect(
      sendDtmf("s1", { clientId: "ph-2", digits: "1" }),
    ).resolves.toBe("session_ended");
  });

  it.each([
    [{ durationMs: Number.NaN }],
    [{ durationMs: -1 }],
    [{ durationMs: 39 }],
    [{ durationMs: 1001 }],
    [{ durationMs: 1e8 }],
    [{ durationMs: 1.5 }],
    [{ gapMs: -1 }],
    [{ gapMs: 1001 }],
    [{ gapMs: 0.5 }],
    [{ gapMs: Number.NaN }],
  ])(
    "sendDtmf rejects options %j with invalid_options and no IPC",
    async (o) => {
      await startSession({});
      await expect(sendDtmf("s1", { digits: "1", ...o })).resolves.toBe(
        "invalid_options",
      );
      expect(telephonySends(capture)).toHaveLength(0);
    },
  );

  it("sendDtmf accepts the option bounds", async () => {
    await startSession({});
    void sendDtmf("s1", { digits: "1", durationMs: 40, gapMs: 0 });
    void sendDtmf("s1", { digits: "1", durationMs: 1000, gapMs: 1000 });
    await vi.waitFor(() => expect(telephonySends(capture)).toHaveLength(2));
  });

  it("session_end clears pending telephony acks on arrival even while the queue is busy", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    await startSession({ onDtmf: () => gate });
    capture.emit({
      type: "dtmf",
      sessionId: "s1",
      clientId: "ph-1",
      digit: "1",
    });
    const p = sendDtmf("s1", { digits: "1" });
    await vi.waitFor(() => expect(telephonySends(capture)).toHaveLength(1));
    // The queue is stuck in onDtmf: only the arrival-time clear can resolve p.
    capture.emit({ type: "session_end", sessionId: "s1" });
    await expect(p).resolves.toBe("session_ended");
    release();
  });

  it("drops a dtmf event with an invalid digit and a state change with an invalid state", async () => {
    const onDtmf = vi.fn();
    const onClientStateChange = vi.fn();
    await startSession({ onDtmf, onClientStateChange });
    for (const digit of ["x", "a", "12", "", 5, null]) {
      capture.emit({ type: "dtmf", sessionId: "s1", clientId: "ph-1", digit });
    }
    capture.emit({
      type: "client_state_change",
      sessionId: "s1",
      clientId: "ph-1",
      state: "exploded",
    });
    capture.emit({
      type: "dtmf",
      sessionId: "s1",
      clientId: "ph-1",
      digit: "D",
    });
    await vi.waitFor(() => expect(onDtmf).toHaveBeenCalledTimes(1));
    expect(onDtmf).toHaveBeenCalledWith({
      sessionId: "s1",
      clientId: "ph-1",
      digit: "D",
    });
    expect(onClientStateChange).not.toHaveBeenCalled();
    const logs = capture.send.mock.calls
      .map((c) => c[0] as { type: string; level?: string; message?: string })
      .filter((m) => m.type === "log" && m.level === "debug");
    expect(logs.length).toBeGreaterThanOrEqual(7);
    expect(JSON.stringify(logs)).not.toContain('"x"');
  });

  it("client_leave clears that client's acks on arrival even while the queue is busy", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    await startSession({ onDtmf: () => gate });
    capture.emit({ type: "client_join", sessionId: "s1", client: PHONE2 });
    await new Promise((r) => setTimeout(r, 20));
    capture.emit({
      type: "dtmf",
      sessionId: "s1",
      clientId: "ph-1",
      digit: "1",
    });
    const p = sendDtmf("s1", { clientId: "ph-2", digits: "1" });
    await vi.waitFor(() => expect(telephonySends(capture)).toHaveLength(1));
    capture.emit({ type: "client_leave", sessionId: "s1", clientId: "ph-2" });
    await expect(p).resolves.toBe("client_left");
    release();
  });

  it("client_join of a known client updates the registry without firing onClientJoin again", async () => {
    const onClientJoin = vi.fn();
    const onClientLeave = vi.fn();
    await startSession({ onClientJoin, onClientLeave });
    capture.emit({
      type: "client_join",
      sessionId: "s1",
      client: { ...PHONE, call: { ...CALL, callId: "changed" } },
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(onClientJoin).toHaveBeenCalledTimes(1);
    void sendDtmf("s1", { digits: "1" });
    await vi.waitFor(() => expect(telephonySends(capture)).toHaveLength(1));
    expect(telephonySends(capture)[0]).toMatchObject({ clientId: "ph-1" });
    capture.emit({ type: "session_end", sessionId: "s1" });
    await vi.waitFor(() => expect(onClientLeave).toHaveBeenCalledTimes(1));
    expect(onClientLeave.mock.calls[0][0].client.call.callId).toBe("changed");
  });

  it("client_join of a known non-first client refreshes the record seen at its leave", async () => {
    const onClientLeave = vi.fn();
    await startSession({ onClientLeave });
    capture.emit({ type: "client_join", sessionId: "s1", client: PHONE2 });
    await new Promise((r) => setTimeout(r, 20));
    capture.emit({
      type: "client_join",
      sessionId: "s1",
      client: { ...PHONE2, call: { ...CALL, callId: "c2" } },
    });
    await new Promise((r) => setTimeout(r, 20));
    capture.emit({ type: "client_leave", sessionId: "s1", clientId: "ph-2" });
    await vi.waitFor(() => expect(onClientLeave).toHaveBeenCalledTimes(1));
    expect(onClientLeave.mock.calls[0][0].client.call.callId).toBe("c2");
  });

  it("client_join before session_start is dropped", async () => {
    const onClientJoin = vi.fn();
    defineAgent({ onClientJoin });
    capture.emit({ type: "client_join", sessionId: "s9", client: PHONE2 });
    await new Promise((r) => setTimeout(r, 20));
    expect(onClientJoin).not.toHaveBeenCalled();
    capture.emit({
      ...sessionStartWithCall,
      sessionId: "s9",
      env: { SESSION_ID: "s9" },
    });
    await vi.waitFor(() => expect(onClientJoin).toHaveBeenCalledTimes(1));
    capture.send.mockClear();
    void sendDtmf("s9", { digits: "1" });
    await vi.waitFor(() => expect(telephonySends(capture)).toHaveLength(1));
    expect(telephonySends(capture)[0]).toMatchObject({ clientId: "ph-1" });
    await expect(
      sendDtmf("s9", { clientId: "ph-2", digits: "1" }),
    ).resolves.toBe("invalid_client");
  });

  it("client_leave of an unknown client fires nothing", async () => {
    const onClientLeave = vi.fn();
    await startSession({ onClientLeave });
    for (let n = 0; n < 2; n++) {
      capture.emit({ type: "client_leave", sessionId: "s1", clientId: "ph-9" });
    }
    await new Promise((r) => setTimeout(r, 30));
    expect(onClientLeave).not.toHaveBeenCalled();
  });

  it("when the first client leaves, session_end without client reports the remaining one", async () => {
    const onClientLeave = vi.fn();
    await startSession({ onClientLeave });
    capture.emit({ type: "client_join", sessionId: "s1", client: PHONE2 });
    await new Promise((r) => setTimeout(r, 20));
    capture.emit({ type: "client_leave", sessionId: "s1", clientId: "ph-1" });
    await vi.waitFor(() => expect(onClientLeave).toHaveBeenCalledTimes(1));
    capture.emit({ type: "session_end", sessionId: "s1" });
    await vi.waitFor(() => expect(onClientLeave).toHaveBeenCalledTimes(2));
    expect(onClientLeave.mock.calls[0]![0].client).toEqual(PHONE);
    expect(onClientLeave.mock.calls[1]![0].client).toEqual(PHONE2);
  });
});
