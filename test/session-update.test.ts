import { fork, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { buildAgentBundle } from "../src/build-bundle.js";
import {
  defineAgent,
  getSessionContact,
  getSessionUser,
  resetAgentIpcStateForTests,
} from "../src/runtime.js";
import { buildChildExecArgv } from "../src/sandbox/sandbox.js";
import { installProcessMessageCapture } from "./helpers/process-mock.js";

const AGENT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SANDBOX_DIR = join(AGENT_ROOT, "src/sandbox");
const TEST_TMP_DIR = join(AGENT_ROOT, "test", ".tmp");

type Sent = { type: string; [key: string]: unknown };

describe("session_update in a real child process", () => {
  let tmpDir: string;
  let bundle: string;
  let child: ChildProcess | undefined;
  let sent: Sent[] = [];

  beforeAll(async () => {
    mkdirSync(TEST_TMP_DIR, { recursive: true });
    tmpDir = mkdtempSync(join(TEST_TMP_DIR, "session-update-"));
    bundle = join(tmpDir, "agent.js");
    await buildAgentBundle({
      cwd: AGENT_ROOT,
      entry: "test/fixtures/session-update-agent.ts",
      outfile: bundle,
    });
  }, 30_000);

  afterAll(() => {
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    sent = [];
    child = fork(join(SANDBOX_DIR, "loader-entry.js"), [], {
      env: {
        NODE_ENV: "production",
        __CHILD_BUNDLE_PATH__: bundle,
        SESSION_ID: "pod",
        AGENT_SESSION_START_INIT_DELAY_ENABLED: "0",
      },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      execArgv: buildChildExecArgv({
        loaderDir: SANDBOX_DIR,
        warningForwarderPath: join(SANDBOX_DIR, "warning-forwarder.cjs"),
        bundlePath: bundle,
      }),
    });
    child.on("message", (m) => sent.push(m as Sent));
  });

  afterEach(() => {
    child?.kill("SIGKILL");
  });

  const spoken = (sessionId: string) =>
    sent
      .filter((m) => m.type === "speak" && m.sessionId === sessionId)
      .map((m) => m.text);
  const dropLines = () =>
    sent.filter(
      (m) => m.type === "log" && String(m.message).startsWith("output dropped"),
    );
  const start = (sessionId: string, env: Record<string, string> = {}) =>
    child!.send({ type: "session_start", sessionId, env });
  const waitForSpoken = (sessionId: string, text: string) =>
    vi.waitFor(() => expect(spoken(sessionId)).toContain(text), {
      timeout: 15_000,
    });

  it("keeps the running handler's output, starts once, and later handlers see the new context", async () => {
    start("s", { HOLD: "1", AGENT_CUSTOMER_CONTEXT: '{"plan":"free"}' });
    await waitForSpoken("s", 'start:{"plan":"free"}');

    child!.send({
      type: "session_update",
      sessionId: "s",
      customerContext: { plan: "pro" },
    });
    child!.send({
      type: "user_identified",
      sessionId: "s",
      endUser: { id: "u", verified: true },
    });
    start("release");
    await waitForSpoken("s", 'start-env:{"plan":"free"}');

    expect(spoken("s")).toEqual([
      'start:{"plan":"free"}',
      "late-0",
      "late-1",
      "late-2",
      "late-3",
      "late-4",
      'changed:{"plan":"pro"}',
      'later:{"plan":"pro"}',
      'start-env:{"plan":"free"}',
    ]);
    expect(
      sent.filter((m) => m.type === "session_start_ack" && m.sessionId === "s"),
    ).toEqual([
      {
        type: "session_start_ack",
        sessionId: "s",
        sessionUpdate: true,
        messagingChannels: ["whatsapp", "telegram", "instagram", "facebook"],
      },
    ]);
    expect(dropLines()).toEqual([]);
  }, 30_000);

  it("writes one line per message type for output dropped by a second start", async () => {
    start("s", { HOLD: "1" });
    await waitForSpoken("s", "start:");
    start("s", { AGENT_CUSTOMER_CONTEXT: "{}" });
    await waitForSpoken("s", "start:{}");
    start("release");
    await waitForSpoken("release", "released");

    expect(spoken("s")).toEqual(["start:", "start:{}"]);
    expect(sent.some((m) => m.type === "send_to_client")).toBe(false);
    const line = (type: string) => ({
      type: "log",
      level: "warn",
      message: `output dropped: sent by a handler from before the session was started again (type=${type})`,
      sessionId: "s",
      ts: expect.any(Number),
    });
    expect(dropLines()).toEqual([line("speak"), line("send_to_client")]);
    // The ack of the first start is refused too, but no customer code sent it.
    expect(
      sent.filter((m) => m.type === "session_start_ack" && m.sessionId === "s"),
    ).toHaveLength(1);
  }, 30_000);

  it("writes no line for output after session_end", async () => {
    start("s", { HOLD: "1" });
    await waitForSpoken("s", "start:");
    child!.send({ type: "session_end", sessionId: "s" });
    start("release");
    await waitForSpoken("release", "released");

    expect(spoken("s")).toEqual(["start:"]);
    expect(dropLines()).toEqual([]);
  }, 30_000);
});

describe("session_update values", () => {
  let capture: ReturnType<typeof installProcessMessageCapture>;
  const childBundleEnv = process.env.__CHILD_BUNDLE_PATH__;
  const CONTACT = {
    id: "c-1",
    attributes: { plan: "pro", secret: "x" },
    identities: [],
  };
  const VERIFIED = { id: "u-1", verified: true };

  beforeEach(() => {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    vi.stubEnv("AGENT_SESSION_START_INIT_DELAY_ENABLED", "0");
    capture = installProcessMessageCapture();
  });

  afterEach(() => {
    resetAgentIpcStateForTests();
    capture.restore();
    vi.unstubAllEnvs();
    if (childBundleEnv === undefined) delete process.env.__CHILD_BUNDLE_PATH__;
    else process.env.__CHILD_BUNDLE_PATH__ = childBundleEnv;
  });

  const sent = (type: string) =>
    capture.send.mock.calls
      .map((c) => c[0] as Sent)
      .filter((m) => m.type === type);
  const update = (fields: object, sessionId = "s") =>
    capture.emit({ type: "session_update", sessionId, ...fields });

  async function start(
    handlers: Parameters<typeof defineAgent>[0],
    fields: object = {},
  ) {
    defineAgent(handlers);
    capture.emit({ type: "session_start", sessionId: "s", env: {}, ...fields });
    await vi.waitFor(() => expect(sent("session_start_ack")).toHaveLength(1));
  }

  /** Resolves when everything emitted for the session so far was handled. */
  async function settled() {
    capture.emit({ type: "idle_timeout", sessionId: "s", maxGraceMs: 1 });
    const before = sent("idle_timeout_done").length;
    await vi.waitFor(() =>
      expect(sent("idle_timeout_done").length).toBeGreaterThan(before),
    );
  }

  it("updates user and contact without calling a handler", async () => {
    const onUserIdentified = vi.fn();
    const onCustomerContextChange = vi.fn();
    await start({
      contact: { attributes: ["plan"] },
      onUserIdentified,
      onCustomerContextChange,
    });
    update({ endUser: VERIFIED, contact: CONTACT });
    await settled();
    expect(getSessionUser("s")).toEqual(VERIFIED);
    expect(getSessionContact("s")).toEqual({
      ...CONTACT,
      attributes: { plan: "pro" },
    });
    expect(onUserIdentified).not.toHaveBeenCalled();
    expect(onCustomerContextChange).not.toHaveBeenCalled();
  });

  it("ignores an unverified user over a verified one, with its contact", async () => {
    await start({}, { endUser: VERIFIED, contact: CONTACT });
    update({
      endUser: { id: "u-2", verified: false },
      contact: { ...CONTACT, id: "c-2" },
    });
    await settled();
    expect(getSessionUser("s")).toEqual(VERIFIED);
    expect(getSessionContact("s")).toEqual(CONTACT);
  });

  it("replaces an unverified user with another unverified user", async () => {
    await start({}, { endUser: { id: "u-1", verified: false } });
    update({ endUser: { id: "u-2", verified: false } });
    await settled();
    expect(getSessionUser("s")).toEqual({ id: "u-2", verified: false });
  });

  it("contact null clears the contact, an absent contact keeps it", async () => {
    await start({}, { endUser: VERIFIED, contact: CONTACT });
    update({ customerContext: { a: 1 } });
    await settled();
    expect(getSessionContact("s")).toEqual(CONTACT);
    update({ contact: null });
    await settled();
    expect(getSessionContact("s")).toBeUndefined();
    expect(getSessionUser("s")).toEqual(VERIFIED);
  });

  it("ignores an unknown and an ended session", async () => {
    const onCustomerContextChange = vi.fn();
    await start({ onCustomerContextChange });
    update({ customerContext: { a: 1 }, endUser: VERIFIED }, "unknown");
    capture.emit({ type: "session_end", sessionId: "s" });
    update({ customerContext: { a: 1 }, endUser: VERIFIED });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(onCustomerContextChange).not.toHaveBeenCalled();
    expect(getSessionUser("unknown")).toBeUndefined();
    expect(getSessionUser("s")).toBeUndefined();
    // One line for the unknown session, without values; none for the ended one.
    expect(
      sent("log").filter((m) => String(m.message).includes("session_update")),
    ).toEqual([
      {
        type: "log",
        level: "debug",
        message: "dropped session_update before session_start",
        fields: { sessionId: "unknown" },
        ts: expect.any(Number),
      },
    ]);
  });

  it.each([
    ["unverified", { id: "u-2", verified: false }],
    ["malformed", { verified: true }],
  ])(
    "a refused user drops its contact but the customer context still applies (%s)",
    async (_name, endUser) => {
      const onCustomerContextChange = vi.fn();
      await start(
        { onCustomerContextChange },
        { endUser: VERIFIED, contact: CONTACT },
      );
      update({
        customerContext: { a: 1 },
        contact: { ...CONTACT, id: "c-2" },
        endUser,
      });
      await settled();
      expect(getSessionUser("s")).toEqual(VERIFIED);
      expect(getSessionContact("s")).toEqual(CONTACT);
      expect(onCustomerContextChange).toHaveBeenCalledTimes(1);
      const ctx = onCustomerContextChange.mock.calls[0]![0];
      expect(ctx.customerContext).toEqual({ a: 1 });
      expect(ctx.env.AGENT_CUSTOMER_CONTEXT).toBe('{"a":1}');
    },
  );

  it.each([
    ["string", "x"],
    ["array", [1]],
    ["null", null],
  ])(
    "ignores a malformed customer context (%s)",
    async (_name, customerContext) => {
      const onCustomerContextChange = vi.fn();
      await start({ onCustomerContextChange });
      update({ customerContext });
      await settled();
      expect(onCustomerContextChange).not.toHaveBeenCalled();
      update({ customerContext: { a: 1 } });
      await settled();
      expect(onCustomerContextChange).toHaveBeenCalledTimes(1);
    },
  );

  it("reports a throwing onCustomerContextChange like any other handler", async () => {
    const errorHook = vi.fn();
    await start({
      errorHook,
      onCustomerContextChange: () => {
        throw new Error("boom");
      },
    });
    update({ customerContext: { a: 1 } });
    await vi.waitFor(() => expect(sent("agent_error")).toHaveLength(1));
    expect(sent("agent_error")[0]).toMatchObject({
      sessionId: "s",
      message: "boom",
    });
    expect(errorHook).toHaveBeenCalledWith(
      expect.objectContaining({ customerContext: { a: 1 } }),
    );
  });
});
