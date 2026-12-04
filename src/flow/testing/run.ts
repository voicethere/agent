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

/** Codes: FLOW_INVALID, MOCKS_INVALID, CASE_UNKNOWN, MOCK_MISSING, NOT_STARTED, ALREADY_ENDED. */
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
  /** Fixed clock. Default 2026-01-01T00:00:00Z. Timers never fire. */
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

  const nowFn: () => number =
    typeof opts.now === "function"
      ? opts.now
      : (() => {
          const t = opts.now?.getTime() ?? DEFAULT_NOW;
          return () => t;
        })();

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
      clock: { now: nowFn, setTimeout: () => () => {} },
    },
    merged,
    {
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
    http(req, signal) {
      const real = opts.http?.forNode(current);
      return (real ?? mock.http)(req, signal);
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

  async function turn(fn: () => Promise<void>): Promise<FlowTestTurn> {
    const r0 = replies.length;
    const p0 = path.length;
    const e0 = events.length;
    await fn();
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
