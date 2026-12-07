import {
  compileFlow,
  createMockEffects,
  FlowSession,
  validateFlow,
  validateMocks,
  type FlowDocument,
  type FlowEffects,
  type FlowMockCase,
  type FlowMocks,
  type FlowTraceEvent,
} from "../core/index.js";

/**
 * Codes: FLOW_INVALID, MOCKS_INVALID, CASE_UNKNOWN, MOCK_MISSING, NOT_STARTED,
 * ALREADY_ENDED, NO_PENDING_TIMER. `NO_PENDING_TIMER` (`silence()` with no
 * timer pending) cannot be reached from a valid flow; it is a defensive check.
 */
export class FlowTestError extends Error {
  readonly code: string;
  readonly nodeId?: string;
  constructor(code: string, message: string, nodeId?: string) {
    super(message);
    this.name = "FlowTestError";
    this.code = code;
    if (nodeId !== undefined) this.nodeId = nodeId;
  }
}

/**
 * Lets a node call out for real. `forNode` returns the http effect for that
 * node id (qualified `<sub>/<id>` inside a sub-flow), or undefined to keep
 * the mock answer. The node-only entry provides `realHttp()`.
 */
export interface FlowTestHttp {
  forNode(nodeId: string): FlowEffects["http"] | undefined;
}

export interface FlowTestRunOptions {
  /** Mock cases (`voicethere.flow.mocks.json`). Default: none. */
  mocks?: FlowMocks;
  /** Node id (qualified inside a sub-flow) -> mock case name for this run. Default: the first case. */
  cases?: Record<string, string>;
  /** Inline answer for a node; wins over `cases`. */
  override?: Record<string, Omit<FlowMockCase, "name">>;
  /** Initial variables. */
  vars?: Record<string, unknown>;
  /** Default "chat". */
  channel?: "voice" | "chat";
  /**
   * Clock. Default: a virtual clock starting at 2026-01-01T00:00:00Z. It
   * advances when a `wait` node or other timer is the only thing pending; a
   * listen no-input timer fires only through `silence()`. A function is used
   * as is.
   */
  now?: Date | (() => number);
  maxStepsPerTurn?: number;
  http?: FlowTestHttp;
}

export interface FlowTestTurn {
  replies: string[];
  path: string[];
  ended: { reason: string } | null;
}

export interface FlowTestRun {
  start(): Promise<FlowTestTurn>;
  say(text: string, o?: { language?: string }): Promise<FlowTestTurn>;
  /** A phone caller presses keys: each character of `digits` is one key press. */
  dtmf(digits: string): Promise<FlowTestTurn>;
  /** Digit strings the flow sent with `send_dtmf` nodes, in order. */
  readonly sentDtmf: string[];
  /** Fires the earliest pending timer (the listen no-input timer) and runs to idle. */
  silence(): Promise<FlowTestTurn>;
  stop(): void;
  /** Everything spoken or sent, in order. */
  readonly replies: string[];
  /** Node ids entered, in order (`<sub>/<id>` inside a sub-flow). */
  readonly path: string[];
  readonly vars: Record<string, unknown>;
  readonly ended: { reason: string } | null;
  readonly errors: { nodeId: string; code: string; handled: boolean }[];
  /** Values included. For tests only. */
  readonly trace: FlowTraceEvent[];
}

const DEFAULT_NOW = Date.UTC(2026, 0, 1);

function firstIssue(
  list: { code: string; message: string; nodeId?: string; path: string }[],
): string {
  const i = list[0]!;
  return `${i.code} ${i.message}${i.nodeId ? ` (node ${i.nodeId})` : ""} at ${i.path || "/"}`;
}

export function createFlowTestRun(
  flowInput: FlowDocument | unknown,
  opts: FlowTestRunOptions = {},
): FlowTestRun {
  const fv = validateFlow(flowInput);
  if (!fv.ok || !fv.flow)
    throw new FlowTestError(
      "FLOW_INVALID",
      `flow is invalid: ${firstIssue(fv.errors)}`,
    );
  const flow = fv.flow;

  if (opts.mocks !== undefined) {
    const mv = validateMocks(opts.mocks, flow);
    if (!mv.ok)
      throw new FlowTestError(
        "MOCKS_INVALID",
        `mocks are invalid: ${firstIssue(mv.errors)}`,
      );
  }
  const merged: FlowMocks = { version: 1, nodes: {} };
  for (const [id, cs] of Object.entries(opts.mocks?.nodes ?? {}))
    merged.nodes[id] = cs;
  for (const [id, o] of Object.entries(opts.override ?? {}))
    merged.nodes[id] = [{ name: "override", ...o } as FlowMockCase];
  if (opts.override !== undefined) {
    const mv = validateMocks(merged, flow);
    if (!mv.ok)
      throw new FlowTestError(
        "MOCKS_INVALID",
        `override is invalid: ${firstIssue(mv.errors)}`,
      );
  }
  for (const [id, name] of Object.entries(opts.cases ?? {})) {
    if (opts.override && Object.hasOwn(opts.override, id)) continue;
    const have = Object.hasOwn(merged.nodes, id) ? merged.nodes[id]! : [];
    if (!have.some((c) => c.name === name))
      throw new FlowTestError(
        "CASE_UNKNOWN",
        `node ${id} has no mock case named ${name}`,
        id,
      );
  }

  const replies: string[] = [];
  const events: FlowTraceEvent[] = [];
  const path: string[] = [];
  let ended: { reason: string } | null = null;
  let current = "";

  // Virtual clock: timers fire only when the run advances it (see `runToIdle`).
  let elapsed = 0;
  let timerSeq = 0;
  // Http calls in flight. The virtual clock never advances while one runs, so a
  // slow call is not timed out by it. Only http can be made slow by the caller;
  // wrap any future real llm or mcp hook the same way.
  let inflight = 0;
  const timers: { due: number; seq: number; fn: () => void }[] = [];
  const base = opts.now instanceof Date ? opts.now.getTime() : DEFAULT_NOW;
  const nowFn: () => number =
    typeof opts.now === "function" ? opts.now : () => base + elapsed;
  const fireNext = (): void => {
    let best = 0;
    timers.forEach((t, i) => {
      const b = timers[best]!;
      if (t.due < b.due || (t.due === b.due && t.seq < b.seq)) best = i;
    });
    const [t] = timers.splice(best, 1);
    elapsed = Math.max(elapsed, t!.due);
    t!.fn();
  };

  const sentDtmf: string[] = [];
  const mock = createMockEffects(
    {
      speak(text) {
        replies.push(text);
        return { done: Promise.resolve({ status: "completed" }), cancel() {} };
      },
      chat(text) {
        replies.push(text);
      },
      end(reason) {
        ended = { reason };
      },
      trace(e) {
        events.push(e);
        if (e.phase === "enter" && e.parent === undefined) {
          path.push(e.nodeId);
          current = e.nodeId;
        }
      },
      clock: {
        now: nowFn,
        setTimeout(fn, ms) {
          const t = { due: elapsed + ms, seq: ++timerSeq, fn };
          timers.push(t);
          return () => {
            const i = timers.indexOf(t);
            if (i >= 0) timers.splice(i, 1);
          };
        },
      },
    },
    merged,
    {
      sentDtmf,
      pick: (id, cases) => {
        const want =
          opts.override && Object.hasOwn(opts.override, id)
            ? undefined
            : opts.cases?.[id];
        return want === undefined
          ? cases[0]
          : cases.find((c) => c.name === want);
      },
    },
  );
  const effects: FlowEffects = {
    ...mock,
    async http(req, signal) {
      inflight++;
      try {
        const real = opts.http?.forNode(current);
        return await (real ?? mock.http)(req, signal);
      } finally {
        inflight--;
      }
    },
  };

  const channel = opts.channel ?? "chat";
  const session = new FlowSession(compileFlow(flow), effects, {
    sessionId: "flow-test",
    channel,
    includeValuesInTrace: true,
    ...(opts.vars ? { initialVars: opts.vars } : {}),
    ...(opts.maxStepsPerTurn !== undefined
      ? { maxStepsPerTurn: opts.maxStepsPerTurn }
      : {}),
  });

  let started = false;
  let turns = 0;

  const errorsOf = (): FlowTestRun["errors"] => {
    const out: FlowTestRun["errors"] = [];
    events.forEach((e, i) => {
      if (e.phase !== "exit" || e.error === undefined) return;
      let handled = e.edge !== undefined;
      if (!handled) {
        // An error exit that unwinds is handled when a node is entered next.
        let j = i + 1;
        while (j < events.length && events[j]!.error !== undefined) j++;
        handled = j < events.length && events[j]!.phase === "enter";
      }
      out.push({ nodeId: e.nodeId, code: e.error, handled });
    });
    return out;
  };

  const tick = (): Promise<void> =>
    new Promise((r) => globalThis.setTimeout(r, 0));

  /**
   * Waits until the flow is idle. Timers advance the virtual clock only while
   * no http call is in flight and the turn has not settled, so a listen
   * no-input timer stays pending. Without a promise to watch (a fired timer),
   * idle means a quiet tick at a listen node or at the end.
   */
  async function runToIdle(watch?: Promise<void>): Promise<void> {
    let settled = false;
    let failure: { e: unknown } | undefined;
    watch?.then(
      () => {
        settled = true;
      },
      (e: unknown) => {
        settled = true;
        failure = { e };
      },
    );
    let seen = events.length;
    for (;;) {
      await tick();
      const quiet = events.length === seen && inflight === 0;
      seen = events.length;
      if (watch) {
        if (settled) break;
      } else if (quiet) {
        const last = events.at(-1);
        const atListen = last?.phase === "enter" && last.type === "listen";
        if (session.ended || atListen || timers.length === 0) break;
      }
      // Only a quiet tick fires a timer: a tick that saw new events may have
      // just entered a listen whose no-input timer must stay pending.
      if (quiet && timers.length > 0) fireNext();
    }
    if (failure) throw failure.e;
  }

  async function turn(
    fn: () => Promise<void> | void,
    fired = false,
  ): Promise<FlowTestTurn> {
    const r0 = replies.length;
    const p0 = path.length;
    const e0 = events.length;
    if (fired) {
      await fn();
      await runToIdle();
    } else await runToIdle(Promise.resolve().then(fn));
    const missing = events
      .slice(e0)
      .find((e) => e.phase === "exit" && e.error === "MOCK_MISSING");
    if (missing)
      throw new FlowTestError(
        "MOCK_MISSING",
        `no mock answer for node ${missing.nodeId}`,
        missing.nodeId,
      );
    return {
      replies: replies.slice(r0),
      path: path.slice(p0),
      ended: ended ? { ...ended } : null,
    };
  }

  return {
    start() {
      started = true;
      return turn(() => session.start());
    },
    async say(text, o = {}) {
      if (!started)
        throw new FlowTestError("NOT_STARTED", "call start() before say()");
      if (ended || session.ended)
        throw new FlowTestError("ALREADY_ENDED", "the flow has ended");
      turns++;
      return turn(() =>
        session.onUserText(text, {
          source: channel,
          utteranceId: `t${turns}`,
          ...(o.language !== undefined ? { language: o.language } : {}),
        }),
      );
    },
    async dtmf(digits) {
      if (!started)
        throw new FlowTestError("NOT_STARTED", "call start() before dtmf()");
      if (ended || session.ended)
        throw new FlowTestError("ALREADY_ENDED", "the flow has ended");
      return turn(async () => {
        for (const d of digits) await session.onDtmf(d);
      });
    },
    get sentDtmf() {
      return [...sentDtmf];
    },
    async silence() {
      if (!started)
        throw new FlowTestError("NOT_STARTED", "call start() before silence()");
      if (ended || session.ended)
        throw new FlowTestError("ALREADY_ENDED", "the flow has ended");
      if (timers.length === 0)
        throw new FlowTestError("NO_PENDING_TIMER", "no timer is pending");
      return turn(() => fireNext(), true);
    },
    stop() {
      session.stop();
    },
    get replies() {
      return [...replies];
    },
    get path() {
      return [...path];
    },
    get vars() {
      return session.variables;
    },
    get ended() {
      return ended ? { ...(ended as { reason: string }) } : null;
    },
    get errors() {
      return errorsOf();
    },
    get trace() {
      return [...events];
    },
  };
}
