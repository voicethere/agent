import {
  flowNodeSupportsChannel,
  isMessagingChannel,
} from "./channel-support.js";
import { renderValue } from "./compile.js";
import { deepFreezeCopy } from "./trigger-payload.js";
import { cancelReason } from "./abort.js";
import type { CompiledFlow, CompiledNode } from "./compile.js";
import type {
  FlowEffects,
  FlowHttpRequest,
  FlowImage,
  FlowSpeakHandle,
} from "./effects.js";
import { resolvePointer } from "./json-pointer.js";
import { isValidDtmfDigits } from "./dtmf.js";
import { isIsoLanguage, pickText } from "./language.js";
import { matchRule } from "./route.js";
import { renderTemplate, type TemplatePart } from "./template.js";
import type { FlowTraceEvent } from "./trace.js";
import { FLOW_LOOP_MAX } from "./types.js";
import type { FlowChannel, FlowNodeType } from "./types.js";

/** Photos kept in memory for one open session: newest first, at most this many. */
export const FLOW_PHOTOS_MAX = 4;
/** Photos kept in memory for one open session: at most this many bytes in total. */
export const FLOW_PHOTO_BYTES_MAX = 10 * 1024 * 1024;

/** One turn of the in-memory conversation. `image` never reaches a snapshot, trace or classifier. */
interface HistoryItem {
  role: "user" | "assistant";
  text: string;
  image?: FlowImage;
}

/** Most recent history turns kept in a snapshot. */
export const FLOW_SNAPSHOT_HISTORY_MAX = 50;

/** One sub-flow call frame in a snapshot. */
export interface FlowSnapshotFrameV1 {
  /** Id of the subflow / loop / channel_entry / trigger_entry node that pushed the frame ("" for the error handler). */
  callNodeId: string;
  /** The error-handler sub-flow's frame (no call node). */
  errorHandler?: true;
  vars: Record<string, unknown>;
  loop?: { index: number; count: number };
  langSwitched?: boolean;
  prevLanguage?: string;
}

/**
 * Serializable state of a flow session that waits for the next message
 * (messaging channels). Node ids, not indexes, so a republished flow maps it.
 */
export interface FlowSnapshotV1 {
  v: 1;
  nodeId: string;
  vars: Record<string, unknown>;
  history: { role: "user" | "assistant"; text: string }[];
  frames?: FlowSnapshotFrameV1[];
  /** Set while the session waits in a `msg_listen`, `msg_buttons` or `msg_list` with a timeout. */
  pendingListen?: { nodeId: string; deadline: number };
  /** The session ended; a restore starts over at the entry. */
  ended?: true;
}

/** True when `v` has the shape of a {@link FlowSnapshotV1}. */
export function isFlowSnapshotV1(v: unknown): v is FlowSnapshotV1 {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Record<string, unknown>;
  return (
    r.v === 1 &&
    typeof r.nodeId === "string" &&
    typeof r.vars === "object" &&
    r.vars !== null &&
    Array.isArray(r.history) &&
    (r.frames === undefined || Array.isArray(r.frames))
  );
}

/**
 * Entry node index for a session on `channel`: the channel's `channel_entry`,
 * else `start` when the flow's start channels include it; undefined when the
 * flow does not serve the channel.
 */
export function flowEntryIndex(
  compiled: CompiledFlow,
  channel: FlowChannel,
): number | undefined {
  const e = compiled.entries[channel];
  if (e !== undefined) return e;
  return compiled.channels.includes(channel) ? compiled.start : undefined;
}

export interface FlowSessionOptions {
  sessionId: string;
  channel: FlowChannel;
  initialVars?: Record<string, unknown>;
  includeValuesInTrace?: boolean;
  maxStepsPerTurn?: number;
  /** Starting `session.language` (ISO 639-1), when known. */
  language?: string;
  /** How the session was started (`session.via`), e.g. `telegram_miniapp`. Default: empty. */
  via?: string;
}

export interface UserInputOptions {
  utteranceId?: string;
  language?: string;
  /** Where the caller typed or spoke; replies follow it. Default: unchanged. */
  source?: FlowChannel;
  /** Kind of the inbound messaging message (`text`, `audio`, `interactive`, `media`); sets `last.messageType`. */
  messageType?: string;
  /** Id of the tapped button or list row; sets `last.buttonId` and routes `msg_buttons` / `msg_list`. */
  buttonId?: string;
  /** True when the inbound message was a voice message; sets `last.wasVoice`. */
  wasVoice?: boolean;
  /** Participant whose input this is. A `speak` node answers that participant unless it names another. */
  clientId?: string;
  /**
   * The message was a photo. `text` is its caption, or `[Photo]` without one.
   * `loaded` is false when the bytes could not be read; `image` holds them
   * otherwise. The bytes stay in memory and never reach a snapshot.
   */
  photo?: { loaded: boolean; image?: FlowImage };
}

/** The automation trigger that starts a turn (readable as `trigger.*`). */
export interface FlowTriggerInput {
  /** Name of the `trigger_entry` node the turn starts at. */
  entry: string;
  type: string;
  provider: string;
  automationId: string;
  /** The message text, or "". */
  text: string;
  /** Data the trigger carries (plain JSON object). Readable as `trigger.payload`, read-only. */
  payload?: Record<string, unknown>;
  /** Id of the comment that started the turn. Readable as `trigger.activityId`, "" when absent. */
  activityId?: string;
  /** Id of the post the comment is on. Readable as `trigger.objectId`, "" when absent. */
  objectId?: string;
}

/** A trigger turn: the trigger, and the message that carries it (applied like a user input). */
export interface FlowTriggerTurn {
  trigger: FlowTriggerInput;
  input?: { text: string } & UserInputOptions;
}

/** Error code of a trigger turn whose entry the flow does not have. */
export const FLOW_TRIGGER_ENTRY_MISSING = "FLOW_TRIGGER_ENTRY_MISSING";

function triggerEntryMissing(entry: string): Error {
  const err = new Error(FLOW_TRIGGER_ENTRY_MISSING) as Error & {
    code: string;
    entry: string;
  };
  err.code = FLOW_TRIGGER_ENTRY_MISSING;
  err.entry = entry;
  return err;
}

/** Backstop for one `recording` or `send_dtmf` call (the runtime has its own ack bounds). */
export const CALL_CONTROL_TIMEOUT_MS = 30_000;

/** Backstop for one `dial` call: the longest ring (60 s) plus the agent's 30 s setup margin, with headroom. */
export const DIAL_NODE_TIMEOUT_MS = 100_000;

/** Backstop for a whole llm node (all rounds and tool calls). */
export const LLM_NODE_TIMEOUT_MS = 120_000;

type Bounded<T> =
  | { k: "ok"; v: T }
  | { k: "timeout" }
  | { k: "err"; err: unknown }
  | { k: "cancelled" };

interface UserInput extends UserInputOptions {
  text: string;
}

interface Waiting {
  index: number;
  seq: number;
  cancelTimer: () => void;
  enterAt: number;
  eventSeq: number;
  /** Keypad digits collected so far (listen node with `dtmf`). */
  digits?: string;
}

interface Frame {
  /** Node to continue with after the frame exits. */
  returnTo: number;
  /** Error target of the call node (undefined: keep unwinding). */
  onError: number | undefined;
  vars: Record<string, unknown>;
  /** Caller variable <- sub-flow output name. */
  outputs: [string, string][];
  flow: string;
  /** Index of the subflow/loop node that pushed the frame (-1: error handler). */
  callNode: number;
  isErrorHandler: boolean;
  /** Pushed by a `channel_entry` or `trigger_entry` with a sub-flow: its exit ends the conversation. */
  entryExit?: boolean;
  /** True when the call switched the language; the frame then restores `prevLanguage` (maybe undefined) on exit. */
  langSwitched?: boolean;
  /** Language from before the call (undefined when it was not known). */
  prevLanguage?: string;
  loop?: { index: number; count: number };
}

/** Template parts for `lang` when a translation exists, else the default parts. */
function pickPart(
  base: TemplatePart[],
  translations: Record<string, TemplatePart[]> | undefined,
  lang: unknown,
): TemplatePart[] {
  return pickText(base, translations, lang);
}

const ROOT_PREFIXES = ["last.", "session.", "lastError.", "call.", "trigger."];

export class FlowSession {
  private readonly compiled: CompiledFlow;
  private readonly fx: FlowEffects;
  private readonly opts: FlowSessionOptions;
  private readonly maxSteps: number;

  private vars: Record<string, unknown> = {};
  private frames: Frame[] = [];
  private history: HistoryItem[] = [];
  /** The photo of the latest input, or undefined when that input had none. */
  private turnImage: FlowImage | undefined;
  private nodeIndex: number;
  private channel: FlowChannel;
  private pendingFinal: UserInput | undefined;
  /** Participant of the latest input the flow applied; the default target of `speak`. */
  private turnClientId: string | undefined;
  private stepSeq = 0;
  private traceSeq = 0;
  private stepsThisTurn = 0;
  private turnStartSeq = 0;
  private waiting: Waiting | undefined;
  private cancelCurrent: (() => void) | undefined;
  private running = false;
  private again = false;
  private started = false;
  private _ended = false;
  private _staleDropped = 0;
  /** Language to restore before the next node runs (after an error unwind). */
  private pendingRestore:
    | { to: string | undefined; callNode: number; from: string | undefined }
    | undefined;
  private warnedRestoreUnknown = false;
  /** Language the voice starts in: the session option, the flow's, else the project voice. */
  private readonly startVoiceLanguage: string | undefined;

  constructor(
    compiled: CompiledFlow,
    effects: FlowEffects,
    opts: FlowSessionOptions,
  ) {
    this.compiled = compiled;
    this.fx = effects;
    this.opts = opts;
    this.maxSteps = opts.maxStepsPerTurn ?? 100;
    this.channel = opts.channel;
    this.nodeIndex = flowEntryIndex(compiled, opts.channel) ?? compiled.start;
    this.vars = Object.assign(
      Object.create(null) as Record<string, unknown>,
      compiled.defaults,
      opts.initialVars ?? {},
      {
        "session.id": opts.sessionId,
        "session.channel": opts.channel,
        "session.via": opts.via ?? "",
      },
    );
    this.startVoiceLanguage =
      opts.language ?? compiled.language ?? this.fx.projectVoiceLanguage?.();
    const startLang =
      opts.language ?? this.fx.getLanguage?.() ?? compiled.language;
    if (startLang !== undefined) this.vars["session.language"] = startLang;
  }

  get ended(): boolean {
    return this._ended;
  }

  get staleDropped(): number {
    return this._staleDropped;
  }

  get variables(): Record<string, unknown> {
    return { ...this.vars };
  }

  /** Prototype of the internal variable store (null). */
  get variablesPrototype(): object | null {
    return Object.getPrototypeOf(this.vars);
  }

  get conversation(): { role: "user" | "assistant"; text: string }[] {
    return this.history.map((h) => ({ role: h.role, text: h.text }));
  }

  /** Starts at the entry; with a trigger turn, at that trigger's entry instead. */
  start(turn?: FlowTriggerTurn): Promise<void> {
    if (this.started || this._ended) return Promise.resolve();
    if (turn && !this.compiled.triggerEntries.has(turn.trigger.entry))
      return Promise.reject(triggerEntryMissing(turn.trigger.entry));
    this.started = true;
    return turn ? this.jumpToTrigger(turn) : this.drive();
  }

  /**
   * A trigger turn on a started session: the trigger entry replaces the parked
   * position. The sub-flow stack is cleared, variables are kept and `trigger.*`
   * is set. Rejects with `FLOW_TRIGGER_ENTRY_MISSING` for an unknown entry.
   */
  onTrigger(turn: FlowTriggerTurn): Promise<void> {
    if (this._ended || !this.started) return Promise.resolve();
    if (!this.compiled.triggerEntries.has(turn.trigger.entry))
      return Promise.reject(triggerEntryMissing(turn.trigger.entry));
    return this.jumpToTrigger(turn);
  }

  private jumpToTrigger(turn: FlowTriggerTurn): Promise<void> {
    const t = turn.trigger;
    const target = this.compiled.triggerEntries.get(t.entry);
    if (target === undefined)
      return Promise.reject(triggerEntryMissing(t.entry));
    const parked = this.waiting;
    if (parked) {
      parked.cancelTimer();
      this.waiting = undefined;
      this.emit(this.compiled.nodes[parked.index]!, "exit", {
        edge: this.nameOf(target),
        durationMs: this.fx.clock.now() - parked.enterAt,
      });
    }
    // Clearing the stack drops the frames' own language restore: queue the outermost one.
    const switched = this.frames.find((f) => f.langSwitched);
    if (switched)
      this.pendingRestore = {
        to: switched.prevLanguage,
        callNode: switched.callNode,
        from: this.language,
      };
    this.frames = [];
    this.pendingFinal = undefined;
    this.stepSeq++;
    // Abort an in-flight effect and chat speech, as stop() does.
    this.cancelCurrent?.();
    this.cancelCurrent = undefined;
    this.cancelChatSpeech();
    this.vars["trigger.type"] = t.type;
    this.vars["trigger.provider"] = t.provider;
    this.vars["trigger.automationId"] = t.automationId;
    this.vars["trigger.text"] = t.text;
    this.vars["trigger.entry"] = t.entry;
    // A new frozen copy per trigger turn; without a payload the value is {}
    // so the payload of an earlier trigger turn never shows through.
    this.vars["trigger.payload"] = deepFreezeCopy(t.payload ?? {});
    // Set on every trigger turn too, so an earlier comment id never shows through.
    this.vars["trigger.activityId"] = t.activityId ?? "";
    this.vars["trigger.objectId"] = t.objectId ?? "";
    this.turnImage = undefined;
    if (turn.input && turn.input.text !== "") {
      const { text, ...o } = turn.input;
      this.applyInput({ text, ...o }, []);
    }
    this.stepsThisTurn = 0;
    this.turnStartSeq = this.stepSeq;
    this.nodeIndex = target;
    return this.drive();
  }

  onUserText(text: string, o: UserInputOptions = {}): Promise<void> {
    if (this._ended || !this.started) return Promise.resolve();
    const w = this.waiting;
    if (text === "" && o.buttonId !== undefined) {
      // A tap without text answers only a node that offers buttons or rows;
      // a stale tap must not answer a free-text listen or be buffered.
      const wn = w ? this.compiled.nodes[w.index]! : undefined;
      if (wn?.type !== "msg_buttons" && wn?.type !== "msg_list") {
        this.fx.log?.("info", "flow_tap_ignored", {
          nodeId: this.compiled.nodes[this.nodeIndex]!.id,
          buttonId: o.buttonId,
        });
        return Promise.resolve();
      }
    }
    if (w) {
      this.resumeListen(w, "input", { text, ...o });
      return this.drive();
    }
    // Metadata only: no text.
    this.fx.log?.("info", "flow_input_buffered", {
      length: text.length,
      ...(o.utteranceId !== undefined ? { utteranceId: o.utteranceId } : {}),
      replaced: this.pendingFinal !== undefined,
    });
    this.pendingFinal = { text, ...o };
    return Promise.resolve();
  }

  /**
   * A keypad digit (`0-9*#A-D`) from a phone caller. It counts only while a
   * `listen` node with `dtmf` is waiting; otherwise it is dropped.
   */
  onDtmf(digit: string): Promise<void> {
    if (this._ended || !this.started) return Promise.resolve();
    const w = this.waiting;
    if (!w || !/^[0-9*#A-D]$/.test(digit)) return Promise.resolve();
    const node = this.compiled.nodes[w.index]!;
    if (node.type !== "listen" || node.dtmf === undefined)
      return Promise.resolve();
    const cfg = node.dtmf;
    if (digit === cfg.terminator) {
      this.resumeListen(w, "dtmf", undefined, w.digits ?? "");
      return this.drive();
    }
    w.digits = (w.digits ?? "") + digit;
    if (w.digits.length >= cfg.maxDigits) {
      this.resumeListen(w, "dtmf", undefined, w.digits);
      return this.drive();
    }
    // The first digit replaces the no-input timer; every digit restarts the pause timer.
    w.cancelTimer();
    const seq = w.seq;
    w.cancelTimer = this.fx.clock.setTimeout(() => {
      const cur = this.waiting;
      if (!cur || cur !== w || cur.seq !== seq || this._ended) return;
      try {
        this.resumeListen(cur, "dtmf", undefined, cur.digits ?? "");
      } catch {
        this.failEffect();
        return;
      }
      void this.drive();
    }, cfg.timeoutMs);
    return Promise.resolve();
  }

  stop(): void {
    if (this._ended) return;
    this._ended = true;
    this.stepSeq++;
    this.waiting?.cancelTimer();
    this.waiting = undefined;
    this.cancelCurrent?.();
    this.cancelCurrent = undefined;
    this.cancelChatSpeech();
  }

  /** State to resume this session later (messaging channels). */
  snapshot(): FlowSnapshotV1 {
    const frames: FlowSnapshotFrameV1[] = this.frames.map((f) => ({
      callNodeId: f.callNode >= 0 ? this.nameOf(f.callNode) : "",
      ...(f.isErrorHandler ? { errorHandler: true as const } : {}),
      vars: { ...f.vars },
      ...(f.loop ? { loop: { ...f.loop } } : {}),
      ...(f.langSwitched ? { langSwitched: true } : {}),
      ...(f.prevLanguage !== undefined ? { prevLanguage: f.prevLanguage } : {}),
    }));
    const node = this.compiled.nodes[this.nodeIndex]!;
    const w = this.waiting;
    return {
      v: 1,
      nodeId: node.id,
      vars: { ...this.vars },
      history: this.history
        .slice(-FLOW_SNAPSHOT_HISTORY_MAX)
        .map((h) => ({ role: h.role, text: h.text })),
      ...(frames.length > 0 ? { frames } : {}),
      ...(w &&
      (node.type === "msg_listen" ||
        node.type === "msg_buttons" ||
        node.type === "msg_list") &&
      node.timeoutMs !== undefined
        ? {
            pendingListen: {
              nodeId: node.id,
              deadline: w.enterAt + node.timeoutMs,
            },
          }
        : {}),
      ...(this._ended ? { ended: true as const } : {}),
    };
  }

  /**
   * Resumes from a snapshot instead of `start()`. A node id that no longer
   * exists (republished flow) resets to the entry with
   * `last.resetReason = "flow_changed"`; a snapshot of an ended session starts
   * over at the entry. Runs until the session waits again.
   */
  restore(snap: FlowSnapshotV1, turn?: FlowTriggerTurn): Promise<void> {
    if (this.started || this._ended) return Promise.resolve();
    if (turn && !this.compiled.triggerEntries.has(turn.trigger.entry))
      return Promise.reject(triggerEntryMissing(turn.trigger.entry));
    this.started = true;
    // A trigger turn jumps to its entry instead of continuing the restored position.
    const go = (): Promise<void> =>
      turn ? this.jumpToTrigger(turn) : this.drive();
    const ix = this.compiled.indexOf.get(snap.nodeId);
    if (
      snap.ended === true ||
      (ix !== undefined && this.compiled.nodes[ix]!.type === "end")
    ) {
      // The previous conversation ended: start over at the entry.
      return go();
    }
    const frames: Frame[] = [];
    let ok = ix !== undefined;
    for (const sf of snap.frames ?? []) {
      if (!ok) break;
      if (sf.errorHandler === true) {
        const name = this.compiled.errorSubflow;
        const sub =
          name === undefined ? undefined : this.compiled.subflows[name];
        if (name === undefined || !sub) {
          ok = false;
          break;
        }
        frames.push({
          returnTo: -1,
          onError: undefined,
          outputs: [],
          vars: sub.shared
            ? this.vars
            : Object.assign(
                Object.create(null) as Record<string, unknown>,
                sf.vars,
              ),
          flow: name,
          callNode: -1,
          isErrorHandler: true,
        });
        continue;
      }
      const ci = this.compiled.indexOf.get(sf.callNodeId);
      const call = ci === undefined ? undefined : this.compiled.nodes[ci];
      if (ci === undefined || !call) {
        ok = false;
        break;
      }
      let flowName: string;
      let fr: Partial<Frame>;
      if (call.type === "subflow" || call.type === "loop") {
        flowName = call.flow;
        fr = {
          returnTo: call.next,
          onError: call.onError,
          outputs: call.outputs,
        };
      } else if (
        (call.type === "channel_entry" || call.type === "trigger_entry") &&
        call.flow !== undefined
      ) {
        flowName = call.flow;
        fr = { returnTo: -1, onError: undefined, outputs: [], entryExit: true };
      } else {
        ok = false;
        break;
      }
      const sub = this.compiled.subflows[flowName];
      if (!sub) {
        ok = false;
        break;
      }
      const parent = frames.at(-1)?.vars ?? this.vars;
      frames.push({
        ...(fr as Frame),
        vars: sub.shared
          ? parent
          : Object.assign(
              Object.create(null) as Record<string, unknown>,
              sf.vars,
            ),
        flow: flowName,
        callNode: ci,
        isErrorHandler: false,
        ...(sf.loop ? { loop: { ...sf.loop } } : {}),
        ...(sf.langSwitched ? { langSwitched: true } : {}),
        ...(sf.prevLanguage !== undefined
          ? { prevLanguage: sf.prevLanguage }
          : {}),
      });
    }
    const base = {
      "session.id": this.opts.sessionId,
      "session.channel": this.channel,
      "session.via": this.opts.via ?? "",
    };
    if (!ok) {
      this.vars = Object.assign(
        Object.create(null) as Record<string, unknown>,
        this.compiled.defaults,
        snap.vars,
        base,
        { "last.resetReason": "flow_changed" },
      );
      this.history = snap.history.slice(-FLOW_SNAPSHOT_HISTORY_MAX);
      this.fx.log?.("info", "flow_snapshot_reset", { reason: "flow_changed" });
      return go();
    }
    const node = this.compiled.nodes[ix!]!;
    this.vars = Object.assign(
      Object.create(null) as Record<string, unknown>,
      snap.vars,
      base,
    );
    // Shared frames point at the restored root scope.
    for (let k = 0; k < frames.length; k++) {
      const f = frames[k]!;
      if (this.compiled.subflows[f.flow]!.shared)
        f.vars = frames[k - 1]?.vars ?? this.vars;
      if (f.loop) {
        f.vars["loop.index"] = f.loop.index;
        f.vars["loop.count"] = f.loop.count;
      }
    }
    this.frames = frames;
    this.history = snap.history.slice(-FLOW_SNAPSHOT_HISTORY_MAX);
    this.nodeIndex = ix!;
    if (
      node.type === "msg_listen" ||
      node.type === "msg_buttons" ||
      node.type === "msg_list"
    ) {
      const now = this.fx.clock.now();
      const deadline = snap.pendingListen?.deadline;
      if (
        deadline !== undefined &&
        deadline <= now &&
        node.onNoInput !== undefined
      ) {
        this.nodeIndex = node.onNoInput;
        return go();
      }
      const seq = ++this.stepSeq;
      this.waitAt(
        ix!,
        seq,
        now,
        deadline !== undefined ? Math.max(0, deadline - now) : undefined,
        node.onNoInput !== undefined,
      );
      return turn ? this.jumpToTrigger(turn) : Promise.resolve();
    }
    return go();
  }

  // ---- internals ----

  /** Waits at a listen-like node; the timer (if any) resumes it with a timeout. */
  private waitAt(
    index: number,
    seq: number,
    enterAt: number,
    ms: number | undefined,
    timed: boolean,
    eventSeq = 0,
  ): void {
    const cancelTimer =
      ms === undefined || !timed
        ? () => {}
        : this.fx.clock.setTimeout(() => {
            const w = this.waiting;
            if (!w || w.seq !== seq || this._ended) return;
            try {
              this.resumeListen(w, "timeout");
            } catch {
              this.failEffect();
              return;
            }
            void this.drive();
          }, ms);
    this.waiting = { index, seq, cancelTimer, enterAt, eventSeq };
  }

  /** Fallback speech of chat replies (runners without `record_reply`). */
  private chatSpeech: FlowSpeakHandle[] = [];

  private pushChatSpeech(h: FlowSpeakHandle | void): void {
    if (h) this.chatSpeech.push(h);
  }

  private cancelChatSpeech(): void {
    const hs = this.chatSpeech;
    this.chatSpeech = [];
    for (const h of hs) h.cancel();
  }

  /** Variables of the running frame (the root scope outside sub-flows). */
  private get scope(): Record<string, unknown> {
    return this.frames.at(-1)?.vars ?? this.vars;
  }

  private lookup = (path: string): unknown => {
    const s = this.scope;
    const v = this.lookupIn(s, path);
    if (
      v === undefined &&
      s !== this.vars &&
      ROOT_PREFIXES.some((p) => path.startsWith(p))
    )
      return this.lookupIn(this.vars, path);
    return v;
  };

  private lookupIn(vars: Record<string, unknown>, path: string): unknown {
    if (Object.hasOwn(vars, path)) return vars[path];
    const parts = path.split(".");
    for (let k = parts.length - 1; k >= 1; k--) {
      const head = parts.slice(0, k).join(".");
      if (Object.hasOwn(vars, head)) {
        let cur: unknown = vars[head];
        for (const key of parts.slice(k)) {
          if (cur === null || typeof cur !== "object") return undefined;
          cur = Object.hasOwn(cur, key)
            ? (cur as Record<string, unknown>)[key]
            : undefined;
        }
        return cur;
      }
    }
    return undefined;
  }

  /** Node id without the sub-flow prefix (used in variable names). */
  private bare(node: CompiledNode): string {
    return node.scope === undefined
      ? node.id
      : node.id.slice(node.scope.length + 1);
  }

  private render(parts: TemplatePart[]): string {
    return renderTemplate(parts, this.lookup);
  }

  private emit(
    node: CompiledNode,
    phase: "enter" | "exit",
    extra: Partial<FlowTraceEvent> = {},
  ): number {
    const seq = ++this.traceSeq;
    const e: FlowTraceEvent = {
      seq,
      stepSeq: this.stepSeq,
      nodeId: node.id,
      type: node.type,
      phase,
      ...(node.scope !== undefined ? { flow: node.scope } : {}),
      ...extra,
    };
    if (phase === "exit" && this.opts.includeValuesInTrace)
      e.vars = { ...this.scope };
    this.fx.trace(e);
    return seq;
  }

  private async drive(): Promise<void> {
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    try {
      do {
        this.again = false;
        try {
          await this.loop();
        } catch {
          this.failEffect();
          return;
        }
      } while (this.again && !this._ended);
    } finally {
      this.running = false;
    }
  }

  private reportFlowError(e: {
    nodeId: string;
    flow?: string;
    code: string;
    handled: boolean;
  }): void {
    try {
      this.fx.flowError?.(e);
    } catch {
      // reporting must not throw out of the drive loop
    }
  }

  private failEffect(): void {
    this.cancelCurrent?.();
    this.cancelCurrent = undefined;
    if (this._ended) return;
    this._ended = true;
    this.waiting?.cancelTimer();
    this.waiting = undefined;
    try {
      const node = this.compiled.nodes[this.nodeIndex]!;
      this.emit(node, "exit", { error: "FLOW_EFFECT_ERROR" });
      this.reportFlowError({
        nodeId: node.id,
        ...(node.scope !== undefined ? { flow: node.scope } : {}),
        code: "FLOW_EFFECT_ERROR",
        handled: false,
      });
      this.fx.end("error");
    } catch {
      // reporting must not throw out of the drive loop
    }
  }

  private nameOf(i: number): string {
    return this.compiled.nodes[i]!.id;
  }

  private get turnId(): string {
    return `${this.opts.sessionId}:${this.turnStartSeq}`;
  }

  private resumeListen(
    w: Waiting,
    how: "input" | "timeout" | "dtmf",
    input?: UserInput,
    digits?: string,
  ): void {
    const node = this.compiled.nodes[w.index]!;
    if (
      node.type !== "listen" &&
      node.type !== "msg_listen" &&
      node.type !== "msg_buttons" &&
      node.type !== "msg_list"
    )
      return;
    if (node.type !== "listen" && how === "timeout" && !node.onNoInput) return;
    w.cancelTimer();
    this.waiting = undefined;
    const changed: string[] = [];
    let target: number;
    if (how === "input" && input) {
      this.cancelChatSpeech();
      if (node.type === "msg_buttons" || node.type === "msg_list") {
        target = this.answerTarget(node, input, changed);
      } else {
        this.applyInput(input, changed);
        if (node.type === "msg_listen" && node.saveAs !== undefined) {
          this.scope[node.saveAs] = input.text;
          changed.push(node.saveAs);
        }
        if (node.type === "listen" && node.dtmf !== undefined)
          this.markSource("speech", changed);
        target = node.next;
      }
    } else if (how === "dtmf" && node.type === "listen") {
      this.cancelChatSpeech();
      this.markSource("dtmf", changed, digits ?? "");
      target = node.next;
    } else {
      target = node.onNoInput!;
    }
    this.stepsThisTurn = 0;
    this.turnStartSeq = this.stepSeq;
    this.emit(node, "exit", {
      edge: this.nameOf(target),
      durationMs: this.fx.clock.now() - w.enterAt,
      varsChanged: changed,
    });
    this.nodeIndex = target;
  }

  /**
   * Applies the answer to a `msg_buttons` / `msg_list` and returns the node it
   * routes to: the button or row whose id the reply carries, else `onOther`.
   */
  private answerTarget(
    node: Extract<CompiledNode, { type: "msg_buttons" | "msg_list" }>,
    input: UserInput,
    changed: string[],
  ): number {
    this.applyInput(input, changed);
    if (input.buttonId === undefined) return node.onOther;
    const options =
      node.type === "msg_buttons"
        ? node.buttons
        : node.sections.flatMap((sec) => sec.rows);
    return options.find((o) => o.id === input.buttonId)?.next ?? node.onOther;
  }

  /** `last.source` is `speech` or `dtmf`; `last.digits` exists only for `dtmf`. */
  private markSource(
    source: "speech" | "dtmf",
    changed: string[],
    digits?: string,
  ): void {
    this.vars["last.source"] = source;
    changed.push("last.source");
    if (source === "dtmf") {
      this.vars["last.digits"] = digits ?? "";
      changed.push("last.digits");
    } else if (Object.hasOwn(this.vars, "last.digits")) {
      delete this.vars["last.digits"];
      changed.push("last.digits");
    }
  }

  private applyInput(input: UserInput, changed: string[]): void {
    if (input.clientId !== undefined) this.turnClientId = input.clientId;
    if (input.source !== undefined && input.source !== this.channel) {
      this.channel = input.source;
      this.vars["session.channel"] = input.source;
      changed.push("session.channel");
    }
    // The runtime map also holds LID-detected languages, so it is trusted only
    // with the voice switch available and outside a call that switched.
    const drift =
      this.fx.voiceLanguageSwitchAvailable === true &&
      !this.frames.some((f) => f.langSwitched)
        ? this.fx.getLanguage?.()
        : undefined;
    if (drift !== undefined && drift !== this.language) {
      this.vars["session.language"] = drift;
      changed.push("session.language");
    }
    this.vars["last.transcript"] = input.text;
    changed.push("last.transcript");
    if (input.messageType !== undefined) {
      this.vars["last.messageType"] = input.messageType;
      this.vars["last.buttonId"] = input.buttonId ?? "";
      this.vars["last.wasVoice"] = input.wasVoice === true;
      changed.push("last.messageType", "last.buttonId", "last.wasVoice");
    }
    if (input.utteranceId !== undefined) {
      this.vars["last.utteranceId"] = input.utteranceId;
      changed.push("last.utteranceId");
    }
    if (input.language !== undefined) {
      this.vars["last.language"] = input.language;
      changed.push("last.language");
    } else if (Object.hasOwn(this.vars, "last.language")) {
      delete this.vars["last.language"];
      changed.push("last.language");
    }
    this.turnImage = input.photo?.image;
    if (input.photo !== undefined) {
      const caption = input.text === "[Photo]" ? "" : input.text;
      const label = input.photo.loaded
        ? "[Photo]"
        : "[Photo that could not be loaded]";
      this.history.push({
        role: "user",
        text: caption === "" ? label : `${label} ${caption}`,
        ...(input.photo.image ? { image: input.photo.image } : {}),
      });
      this.trimPhotos();
      return;
    }
    // A bare button tap has no text to keep in the conversation.
    if (input.text !== "")
      this.history.push({ role: "user", text: input.text });
  }

  /** Keeps the newest photos within the count and byte limits; the text of older turns stays. */
  private trimPhotos(): void {
    let count = 0;
    let bytes = 0;
    let full = false;
    for (let i = this.history.length - 1; i >= 0; i -= 1) {
      const item = this.history[i]!;
      if (!item.image) continue;
      const size = item.image.data.byteLength;
      if (
        full ||
        count >= FLOW_PHOTOS_MAX ||
        bytes + size > FLOW_PHOTO_BYTES_MAX
      ) {
        full = true;
        delete item.image;
        continue;
      }
      count += 1;
      bytes += size;
    }
  }

  /**
   * Sends one messaging-channel message through the effect `send` starts. The
   * node must run on the current channel and the host must provide the effect;
   * otherwise `FLOW_NODE_UNSUPPORTED_ON_CHANNEL`. A rejected send reports the
   * error's own `code` (a `MessagingError` code), else `MSG_SEND_FAILED`.
   */
  private async sendVia(
    seq: number,
    type: FlowNodeType,
    send: () => Promise<void> | undefined,
  ): Promise<{ k: "ok" } | { k: "err"; code: string } | { k: "stale" }> {
    if (!flowNodeSupportsChannel({ type }, this.channel))
      return { k: "err", code: "FLOW_NODE_UNSUPPORTED_ON_CHANNEL" };
    let p: Promise<void> | undefined;
    try {
      p = send();
    } catch (e) {
      p = Promise.reject(e);
    }
    if (p === undefined)
      return { k: "err", code: "FLOW_NODE_UNSUPPORTED_ON_CHANNEL" };
    const r = await p.then(
      () => ({ k: "ok" as const }),
      (e: unknown) => ({
        k: "err" as const,
        code: errorCode(e, "MSG_SEND_FAILED"),
      }),
    );
    return this.stale(seq) ? { k: "stale" } : r;
  }

  private setError(node: CompiledNode, code: string, changed: string[]): void {
    const k = `error.${this.bare(node)}`;
    this.scope[k] = code;
    changed.push(k);
  }

  private clearError(node: CompiledNode, changed: string[]): void {
    const k = `error.${this.bare(node)}`;
    if (Object.hasOwn(this.scope, k)) {
      delete this.scope[k];
      changed.push(k);
    }
  }

  /** Scope for a new frame of the call node at `callIdx`. */
  private makeFrame(
    callIdx: number,
    loop?: { index: number; count: number },
  ): Frame {
    const call = this.compiled.nodes[callIdx]!;
    if (call.type !== "subflow" && call.type !== "loop")
      throw new Error("not a call node");
    const sf = this.compiled.subflows[call.flow]!;
    let vars: Record<string, unknown>;
    if (sf.shared) vars = this.scope;
    else {
      vars = Object.assign(
        Object.create(null) as Record<string, unknown>,
        sf.defaults,
      );
      for (const [k, v] of call.inputs)
        vars[k] = renderValue(v, (p) => this.render(p));
    }
    if (loop) {
      vars["loop.index"] = loop.index;
      vars["loop.count"] = loop.count;
    }
    return {
      returnTo: call.next,
      onError: call.onError,
      vars,
      outputs: call.outputs,
      flow: call.flow,
      callNode: callIdx,
      isErrorHandler: false,
      ...(loop ? { loop } : {}),
    };
  }

  /**
   * An error nothing inside the current frame handled: leave frames until a
   * call node has an error target, then try the error-handler sub-flow, then
   * end the session.
   */
  private unwind(code: string, nodeId: string, flowName?: string): void {
    const report = (handled: boolean): void =>
      this.reportFlowError({
        nodeId,
        ...(flowName !== undefined ? { flow: flowName } : {}),
        code,
        handled,
      });
    let restore: NonNullable<typeof this.pendingRestore> | undefined;
    const queueRestore = (): void => {
      if (restore !== undefined) this.pendingRestore = restore;
    };
    for (;;) {
      const fr = this.frames.at(-1);
      if (!fr) break;
      if (fr.isErrorHandler) {
        report(false);
        this.endWith("flow_error");
        return;
      }
      this.frames.pop();
      if (fr.langSwitched)
        restore = {
          to: fr.prevLanguage,
          callNode: fr.callNode,
          from: this.language,
        };
      this.emit(this.compiled.nodes[fr.callNode]!, "exit", { error: code });
      if (fr.onError !== undefined) {
        // A call node's own onError handles it; its scope default does not.
        report(!this.compiled.defaultedError.has(fr.callNode));
        queueRestore();
        this.nodeIndex = fr.onError;
        return;
      }
    }
    const name = this.compiled.errorSubflow;
    const sf = name === undefined ? undefined : this.compiled.subflows[name];
    report(false);
    if (name === undefined || !sf) {
      this.endWith("flow_error");
      return;
    }
    queueRestore();
    this.frames.push({
      returnTo: -1,
      onError: undefined,
      vars: sf.shared
        ? this.vars
        : Object.assign(
            Object.create(null) as Record<string, unknown>,
            sf.defaults,
          ),
      outputs: [],
      flow: name,
      callNode: -1,
      isErrorHandler: true,
    });
    this.nodeIndex = sf.start;
  }

  private endWith(reason: string): void {
    this._ended = true;
    this.fx.end(reason);
  }

  private applyMap(
    map: [string, string][],
    body: unknown,
    changed: string[],
    nullOnMiss = false,
  ): void {
    for (const [name, pointer] of map) {
      const v = resolvePointer(body, pointer);
      if (v === undefined) {
        if (!nullOnMiss) continue;
        this.scope[name] = null;
        changed.push(name);
        continue;
      }
      this.scope[name] = v;
      changed.push(name);
    }
  }

  /** Runs one effect call with a timeout; `cancelCurrent` cancels it. */
  private async bounded<T>(
    timeoutMs: number,
    start: (signal: AbortSignal) => Promise<T>,
  ): Promise<Bounded<T>> {
    const ctl = new AbortController();
    let cancelTimer: () => void = () => {};
    const out = await new Promise<Bounded<T>>((resolve) => {
      cancelTimer = this.fx.clock.setTimeout(() => {
        ctl.abort();
        resolve({ k: "timeout" });
      }, timeoutMs);
      this.cancelCurrent = () => {
        cancelTimer();
        ctl.abort(cancelReason());
        resolve({ k: "cancelled" });
      };
      let p: Promise<T>;
      try {
        p = start(ctl.signal);
      } catch (err) {
        resolve({ k: "err", err });
        return;
      }
      p.then(
        (v) => resolve({ k: "ok", v }),
        (err) => resolve({ k: "err", err }),
      );
    });
    cancelTimer();
    this.cancelCurrent = undefined;
    return out;
  }

  private stale(seq: number): boolean {
    if (this._ended || seq !== this.stepSeq) {
      this._staleDropped++;
      return true;
    }
    return false;
  }

  /** Current flow language (`session.language`), if any. */
  private get language(): string | undefined {
    const l = this.vars["session.language"];
    return typeof l === "string" && l !== "" ? l : undefined;
  }

  /**
   * Language the voice runs in, as opposed to `session.language` (what the
   * caller speaks, detected languages included). Without the voice switch or
   * the effect, both are the same.
   */
  private get voiceLanguage(): string | undefined {
    if (
      !this.fx.getAppliedLanguage ||
      this.fx.voiceLanguageSwitchAvailable !== true
    )
      return this.language;
    return this.fx.getAppliedLanguage() ?? this.startVoiceLanguage;
  }

  /**
   * Switches the session language through the effect (state applied before the
   * consumer runs). Updates `session.language` on success.
   */
  private async switchLanguage(
    to: string,
  ): Promise<{ k: "ok" } | { k: "failed" } | { k: "cancelled" }> {
    const fx = this.fx;
    const from = this.voiceLanguage || this.language;
    if (fx.setLanguage) {
      // No timer of our own: the effect bounds the wait (voice sessions:
      // FLOW_LANGUAGE_SWITCH_TOTAL_MS). stop() still cancels through the signal.
      const ctl = new AbortController();
      const r = await new Promise<
        { k: "ok"; ok: boolean } | { k: "err" } | { k: "cancelled" }
      >((resolve) => {
        this.cancelCurrent = () => {
          ctl.abort(cancelReason());
          resolve({ k: "cancelled" });
        };
        try {
          fx.setLanguage!(
            to,
            ctl.signal,
            from !== undefined ? { from } : undefined,
          ).then(
            (v) => resolve({ k: "ok", ok: v.ok }),
            () => resolve({ k: "err" }),
          );
        } catch {
          resolve({ k: "err" });
        }
      });
      this.cancelCurrent = undefined;
      if (r.k === "cancelled") return { k: "cancelled" };
      if (r.k !== "ok" || !r.ok) {
        this.fx.log?.("warn", "language_switch_failed", { language: to });
        return { k: "failed" };
      }
    }
    this.vars["session.language"] = to;
    return { k: "ok" };
  }

  /**
   * Returns to the language from before a call. An unknown previous language
   * leaves `session.language` as it is (warned once per session).
   */
  private async restoreLanguage(
    to: string | undefined,
    callNode: number,
  ): Promise<{ k: "ok" } | { k: "failed" } | { k: "cancelled" }> {
    const node = this.compiled.nodes[callNode]!;
    const from = this.language;
    if (to === undefined) {
      if (!this.warnedRestoreUnknown) {
        this.warnedRestoreUnknown = true;
        this.fx.log?.("warn", "language_restore_unknown", {
          nodeId: node.id,
          ...(from !== undefined ? { language: from } : {}),
        });
      }
      return { k: "ok" };
    }
    if (to === this.voiceLanguage) {
      this.vars["session.language"] = to;
      return { k: "ok" };
    }
    const r = await this.switchLanguage(to);
    if (r.k === "ok")
      this.emit(node, "exit", {
        language: {
          ...(from !== undefined ? { from } : {}),
          to,
          restore: true,
        },
      });
    return r;
  }

  /**
   * Resolves a call node's `language` and switches before the frame is
   * pushed. `prev` is set only when the language changed.
   */
  private async enterLanguage(
    parts: TemplatePart[] | undefined,
    seq: number,
  ): Promise<
    | {
        k: "ok";
        switched?: true;
        prev?: string;
        trace: Partial<FlowTraceEvent>;
      }
    | { k: "failed"; code: string }
    | { k: "stale" }
  > {
    if (parts === undefined) return { k: "ok", trace: {} };
    const to = this.render(parts).trim();
    if (to === "") return { k: "ok", trace: {} };
    if (!isIsoLanguage(to))
      return { k: "failed", code: "FLOW_LANGUAGE_INVALID" };
    const voice = this.voiceLanguage;
    if (to === voice) {
      if (this.language !== to) this.vars["session.language"] = to;
      return { k: "ok", trace: {} };
    }
    const from = voice || this.language;
    const r = await this.switchLanguage(to);
    if (this.stale(seq)) return { k: "stale" };
    if (r.k !== "ok") return { k: "failed", code: "LANGUAGE_SWITCH_FAILED" };
    return {
      k: "ok",
      switched: true,
      ...(from !== undefined ? { prev: from } : {}),
      trace: { language: { ...(from !== undefined ? { from } : {}), to } },
    };
  }

  private async loop(): Promise<void> {
    while (!this._ended) {
      if (this.waiting) return;
      if (this.pendingRestore !== undefined) {
        const back = this.pendingRestore;
        this.pendingRestore = undefined;
        const gate = this.stepSeq;
        const r = await this.restoreLanguage(back.to, back.callNode);
        if (this._ended || this.stepSeq !== gate) return;
        if (r.k === "failed")
          this.fx.log?.("warn", "language_restore_failed", {
            language: back.to,
          });
      }
      if (this.stepsThisTurn >= this.maxSteps) {
        const node = this.compiled.nodes[this.nodeIndex]!;
        this.stepSeq++;
        this.emit(node, "exit", { error: "FLOW_STEP_LIMIT" });
        this.reportFlowError({
          nodeId: node.id,
          ...(node.scope !== undefined ? { flow: node.scope } : {}),
          code: "FLOW_STEP_LIMIT",
          handled: false,
        });
        this._ended = true;
        this.fx.end("step_limit");
        return;
      }
      const index = this.nodeIndex;
      const node = this.compiled.nodes[index]!;
      if (this.fx.beforeNode) {
        const gate = this.stepSeq;
        await this.fx.beforeNode(node.id);
        if (this._ended || this.stepSeq !== gate || this.waiting) return;
      }
      const seq = ++this.stepSeq;
      this.stepsThisTurn++;
      const t0 = this.fx.clock.now();
      const enterSeq = this.emit(node, "enter");
      const done = (
        target: number | undefined,
        extra: Partial<FlowTraceEvent> = {},
      ): void => {
        this.emit(node, "exit", {
          durationMs: this.fx.clock.now() - t0,
          ...(target !== undefined ? { edge: this.nameOf(target) } : {}),
          ...extra,
        });
        if (target !== undefined) this.nodeIndex = target;
      };

      /** Error exit: the node's target, else unwind through the call frames. */
      const fail = (
        code: string,
        extra: Partial<FlowTraceEvent> = {},
      ): void => {
        this.vars["lastError.code"] = code;
        this.vars["lastError.node"] = node.id;
        if (
          node.type !== "end" &&
          node.type !== "exit" &&
          "onError" in node &&
          node.onError !== undefined
        ) {
          this.reportFlowError({
            nodeId: node.id,
            ...(node.scope !== undefined ? { flow: node.scope } : {}),
            code,
            handled: !this.compiled.defaultedError.has(index),
          });
          done(node.onError, { error: code, ...extra });
          return;
        }
        done(undefined, { error: code, ...extra });
        this.unwind(code, node.id, node.scope);
      };

      switch (node.type) {
        case "speak": {
          const target =
            node.client === undefined
              ? this.turnClientId
              : this.render(node.client).trim() || this.turnClientId;
          const lang =
            (target !== undefined
              ? this.fx.clientLanguage?.(target)
              : undefined) ?? this.language;
          const text = this.render(
            pickPart(node.text, node.translations, lang),
          );
          this.history.push({ role: "assistant", text });
          if (this.channel === "chat") {
            this.pushChatSpeech(this.fx.chat?.(text, { turnId: this.turnId }));
          } else {
            const h = this.fx.speak(text, {
              interruptible: node.interruptible,
              turnId: this.turnId,
              ...(target !== undefined ? { clientId: target } : {}),
              ...(node.audience !== undefined
                ? { audience: node.audience }
                : {}),
            });
            this.cancelCurrent = h.cancel;
            await h.done;
            this.cancelCurrent = undefined;
            if (this.stale(seq)) return;
          }
          done(node.next);
          break;
        }
        case "listen": {
          if (this.pendingFinal) {
            const p = this.pendingFinal;
            this.pendingFinal = undefined;
            const changed: string[] = [];
            this.applyInput(p, changed);
            if (node.dtmf !== undefined) this.markSource("speech", changed);
            this.stepsThisTurn = 0;
            this.turnStartSeq = this.stepSeq;
            done(node.next, { varsChanged: changed });
            break;
          }
          const cancelTimer = this.fx.clock.setTimeout(() => {
            const w = this.waiting;
            if (!w || w.seq !== seq || this._ended) return;
            try {
              this.resumeListen(w, "timeout");
            } catch {
              this.failEffect();
              return;
            }
            void this.drive();
          }, node.timeoutMs);
          this.waiting = {
            index,
            seq,
            cancelTimer,
            enterAt: t0,
            eventSeq: enterSeq,
          };
          return;
        }
        case "msg_listen": {
          if (this.pendingFinal) {
            const p = this.pendingFinal;
            this.pendingFinal = undefined;
            const changed: string[] = [];
            this.applyInput(p, changed);
            if (node.saveAs !== undefined) {
              this.scope[node.saveAs] = p.text;
              changed.push(node.saveAs);
            }
            this.stepsThisTurn = 0;
            this.turnStartSeq = this.stepSeq;
            done(node.next, { varsChanged: changed });
            break;
          }
          this.waitAt(
            index,
            seq,
            t0,
            node.timeoutMs,
            node.onNoInput !== undefined,
            enterSeq,
          );
          return;
        }
        case "msg_send_text": {
          const text = this.render(node.text);
          this.history.push({ role: "assistant", text });
          if (this.channel === "voice") {
            fail("FLOW_NODE_UNSUPPORTED_ON_CHANNEL");
            break;
          }
          if (this.channel === "chat") {
            this.pushChatSpeech(this.fx.chat?.(text, { turnId: this.turnId }));
            done(node.next);
            break;
          }
          if (!this.fx.sendText) {
            fail("FLOW_NODE_UNSUPPORTED_ON_CHANNEL");
            break;
          }
          const r = await this.fx.sendText(text, { turnId: this.turnId }).then(
            () => ({ ok: true as const }),
            (e: unknown) => ({
              ok: false as const,
              code: errorCode(e, "MSG_SEND_FAILED"),
            }),
          );
          if (this.stale(seq)) return;
          if (!r.ok) {
            fail(r.code);
            break;
          }
          done(node.next);
          break;
        }
        case "msg_private_reply": {
          const text = this.render(node.text);
          const r = await this.sendVia(seq, node.type, () =>
            this.fx.sendPrivateReply?.(text, { turnId: this.turnId }),
          );
          if (r.k === "stale") return;
          if (r.k === "err") {
            fail(r.code);
            break;
          }
          this.history.push({ role: "assistant", text });
          done(node.next);
          break;
        }
        case "msg_ignore_comments": {
          // No message and no history entry: the rule is not a turn of the chat.
          const options: { scope: "post" | "account"; days?: number } = {
            scope: node.ignoreScope,
            ...(node.days !== undefined ? { days: node.days } : {}),
          };
          const r = await this.sendVia(seq, node.type, () =>
            this.fx.ignoreComments?.(options, { turnId: this.turnId }),
          );
          if (r.k === "stale") return;
          if (r.k === "err") {
            fail(r.code);
            break;
          }
          done(node.next);
          break;
        }
        case "tg_call_button": {
          const text = this.render(node.text);
          const label = this.render(node.buttonLabel);
          this.history.push({ role: "assistant", text });
          if (this.channel !== "telegram" || !this.fx.sendCallButton) {
            fail("FLOW_NODE_UNSUPPORTED_ON_CHANNEL");
            break;
          }
          const r = await this.fx
            .sendCallButton(text, label, { turnId: this.turnId })
            .then(
              () => ({ ok: true as const }),
              (e: unknown) => ({
                ok: false as const,
                code: errorCode(e, "MSG_SEND_FAILED"),
              }),
            );
          if (this.stale(seq)) return;
          if (!r.ok) {
            fail(r.code);
            break;
          }
          done(node.next);
          break;
        }
        case "msg_send_voice": {
          const text = this.render(node.text);
          const voice =
            node.voice === undefined
              ? undefined
              : this.render(node.voice).trim() || undefined;
          const r = await this.sendVia(seq, node.type, () =>
            this.fx.sendVoice?.(text, voice, { turnId: this.turnId }),
          );
          if (r.k === "stale") return;
          if (r.k === "err") {
            fail(r.code);
            break;
          }
          this.history.push({ role: "assistant", text });
          done(node.next);
          break;
        }
        case "msg_reply": {
          const text = this.render(node.text);
          const mode = this.render(node.mode).trim().toLowerCase();
          if (mode !== "match" && mode !== "text" && mode !== "voice") {
            fail("MSG_INVALID_MESSAGE");
            break;
          }
          if (this.channel === "chat" && mode !== "voice") {
            // On chat every reply is text.
            this.history.push({ role: "assistant", text });
            this.pushChatSpeech(this.fx.chat?.(text, { turnId: this.turnId }));
            done(node.next);
            break;
          }
          const r =
            this.channel === "chat"
              ? ({
                  k: "err",
                  code: "FLOW_NODE_UNSUPPORTED_ON_CHANNEL",
                } as const)
              : await this.sendVia(seq, node.type, () =>
                  this.fx.reply?.(text, mode, { turnId: this.turnId }),
                );
          if (r.k === "stale") return;
          if (r.k === "err") {
            fail(r.code);
            break;
          }
          this.history.push({ role: "assistant", text });
          done(node.next);
          break;
        }
        case "msg_buttons":
        case "msg_list": {
          const body = this.render(node.body);
          const r = await this.sendVia(seq, node.type, () => {
            if (node.type === "msg_buttons") {
              return this.fx.sendButtons?.(
                body,
                node.buttons.map((b) => ({
                  id: b.id,
                  title: this.render(b.title),
                })),
                { turnId: this.turnId },
              );
            }
            return this.fx.sendList?.(
              {
                body,
                buttonText: this.render(node.buttonText),
                sections: node.sections.map((sec) => ({
                  ...(sec.title !== undefined
                    ? { title: this.render(sec.title) }
                    : {}),
                  rows: sec.rows.map((row) => ({
                    id: row.id,
                    title: this.render(row.title),
                    ...(row.description !== undefined
                      ? { description: this.render(row.description) }
                      : {}),
                  })),
                })),
              },
              { turnId: this.turnId },
            );
          });
          if (r.k === "stale") return;
          if (r.k === "err") {
            fail(r.code);
            break;
          }
          this.history.push({ role: "assistant", text: body });
          if (this.pendingFinal) {
            const p = this.pendingFinal;
            this.pendingFinal = undefined;
            const changed: string[] = [];
            const target = this.answerTarget(node, p, changed);
            this.stepsThisTurn = 0;
            this.turnStartSeq = this.stepSeq;
            done(target, { varsChanged: changed });
            break;
          }
          this.waitAt(
            index,
            seq,
            t0,
            node.timeoutMs,
            node.onNoInput !== undefined,
            enterSeq,
          );
          return;
        }
        case "msg_media": {
          const url = this.render(node.url);
          const caption =
            node.caption === undefined ? undefined : this.render(node.caption);
          const r = await this.sendVia(seq, node.type, () =>
            this.fx.sendMedia?.(
              {
                mediaType: node.mediaType,
                url,
                ...(caption !== undefined ? { caption } : {}),
              },
              { turnId: this.turnId },
            ),
          );
          if (r.k === "stale") return;
          if (r.k === "err") {
            fail(r.code);
            break;
          }
          if (caption) this.history.push({ role: "assistant", text: caption });
          done(node.next);
          break;
        }
        case "wa_call_permission": {
          const body =
            node.body === undefined ? undefined : this.render(node.body);
          const r = await this.sendVia(seq, node.type, () =>
            this.fx.requestCallPermission?.(
              { ...(body !== undefined ? { body } : {}) },
              { turnId: this.turnId },
            ),
          );
          if (r.k === "stale") return;
          if (r.k === "err") {
            fail(r.code);
            break;
          }
          done(node.next);
          break;
        }
        case "wa_template": {
          const name = this.render(node.name);
          const language = this.render(node.language);
          const params = node.parameters;
          const parameters = Array.isArray(params)
            ? params.map((x) => this.render(x))
            : params === undefined
              ? undefined
              : Object.fromEntries(
                  Object.entries(params).map(([k, v]) => [k, this.render(v)]),
                );
          const r = await this.sendVia(seq, node.type, () =>
            this.fx.sendTemplate?.(
              {
                name,
                language,
                ...(parameters !== undefined ? { parameters } : {}),
              },
              { turnId: this.turnId },
            ),
          );
          if (r.k === "stale") return;
          if (r.k === "err") {
            fail(r.code);
            break;
          }
          done(node.next);
          break;
        }
        case "channel_entry":
        case "trigger_entry": {
          if (node.flow !== undefined) {
            const sf = this.compiled.subflows[node.flow]!;
            const vars = sf.shared
              ? this.scope
              : Object.assign(
                  Object.create(null) as Record<string, unknown>,
                  sf.defaults,
                );
            this.frames.push({
              returnTo: -1,
              onError: undefined,
              vars,
              outputs: [],
              flow: node.flow,
              callNode: index,
              isErrorHandler: false,
              entryExit: true,
            });
          }
          done(node.next);
          break;
        }
        case "recording": {
          if (!flowNodeSupportsChannel({ type: node.type }, this.channel)) {
            done(node.onFailed, { edge: "failed" });
            break;
          }
          const out = await this.bounded(CALL_CONTROL_TIMEOUT_MS, async () =>
            this.fx.recording
              ? this.fx.recording(node.action)
              : { ok: false, reason: "unsupported" },
          );
          if (this.stale(seq)) return;
          const ok = out.k === "ok" && out.v.ok;
          done(ok ? node.next : node.onFailed, { edge: ok ? "ok" : "failed" });
          break;
        }
        case "send_dtmf": {
          if (!flowNodeSupportsChannel({ type: node.type }, this.channel)) {
            done(node.onFailed, { edge: "failed" });
            break;
          }
          const digits = this.render(node.digits);
          let result: string;
          if (!isValidDtmfDigits(digits)) result = "invalid_digits";
          else {
            const client =
              node.client === undefined ? "" : this.render(node.client).trim();
            const out = await this.bounded(CALL_CONTROL_TIMEOUT_MS, async () =>
              this.fx.sendDtmf
                ? this.fx.sendDtmf({
                    digits,
                    ...(client !== "" ? { clientId: client } : {}),
                  })
                : "unsupported",
            );
            if (this.stale(seq)) return;
            result = out.k === "ok" ? out.v : "failed";
          }
          const ok = result === "sent";
          done(ok ? node.next : node.onFailed, {
            edge: ok ? "sent" : "failed",
          });
          break;
        }
        case "dial": {
          if (!flowNodeSupportsChannel({ type: node.type }, this.channel)) {
            done(node.onFailed, { edge: "failed" });
            break;
          }
          const to = this.render(node.to).trim();
          const out = await this.bounded(DIAL_NODE_TIMEOUT_MS, async () =>
            this.fx.dialClient
              ? this.fx.dialClient({
                  to,
                  ...(node.timeoutMs !== undefined
                    ? { timeoutMs: node.timeoutMs }
                    : {}),
                })
              : { result: "unsupported" },
          );
          if (this.stale(seq)) return;
          const result = out.k === "ok" ? out.v.result : "failed";
          if (result === "answered") done(node.next, { edge: "answered" });
          else if (result === "busy") done(node.onBusy, { edge: "busy" });
          else if (result === "no_answer")
            done(node.onNoAnswer, { edge: "no_answer" });
          else done(node.onFailed, { edge: "failed" });
          break;
        }
        case "wait": {
          let cancel: () => void = () => {};
          await new Promise<void>((resolve) => {
            cancel = this.fx.clock.setTimeout(resolve, node.ms);
            this.cancelCurrent = () => {
              cancel();
              resolve();
            };
          });
          this.cancelCurrent = undefined;
          if (this.stale(seq)) return;
          this.stepsThisTurn = 0;
          done(node.next);
          break;
        }
        case "set": {
          const changed: string[] = [];
          for (const a of node.assign) {
            this.scope[a.name] =
              typeof a.value === "object" ? this.render(a.value) : a.value;
            changed.push(a.name);
          }
          done(node.next, { varsChanged: changed });
          break;
        }
        case "condition": {
          done(node.test(this.lookup) ? node.then : node.else);
          break;
        }
        case "decision": {
          const hit = node.branches.find((b) => b.test(this.lookup));
          if (hit) done(hit.next, { edge: hit.id });
          else done(node.default, { edge: "default" });
          break;
        }
        case "end": {
          if (node.text) {
            const text = this.render(
              pickPart(node.text, node.translations, this.language),
            );
            this.history.push({ role: "assistant", text });
            if (this.channel === "chat") {
              this.pushChatSpeech(
                this.fx.chat?.(text, { turnId: this.turnId }),
              );
            } else if (isMessagingChannel(this.channel)) {
              // A closing message; the session ends whether it was sent or not.
              const sent = await (
                this.fx.sendText?.(text, {
                  turnId: this.turnId,
                }) ?? Promise.resolve()
              ).then(
                () => true,
                () => false,
              );
              if (this.stale(seq)) return;
              if (!sent)
                this.fx.log?.("warn", "flow_end_text_not_sent", {
                  nodeId: node.id,
                });
            } else {
              const h = this.fx.speak(text, {
                interruptible: false,
                turnId: this.turnId,
              });
              this.cancelCurrent = h.cancel;
              await h.done;
              this.cancelCurrent = undefined;
              if (this.stale(seq)) return;
            }
          }
          done(undefined);
          this._ended = true;
          this.fx.end(node.reason);
          return;
        }
        case "subflow": {
          const sw = await this.enterLanguage(node.language, seq);
          if (sw.k === "stale") return;
          if (sw.k === "failed") {
            fail(sw.code);
            break;
          }
          const frame = this.makeFrame(index);
          if (sw.switched) {
            frame.langSwitched = true;
            if (sw.prev !== undefined) frame.prevLanguage = sw.prev;
          }
          this.frames.push(frame);
          done(node.start, sw.trace);
          break;
        }
        case "loop": {
          const raw =
            typeof node.times === "number"
              ? node.times
              : Number(this.render(node.times));
          if (!Number.isFinite(raw)) {
            fail("FLOW_LOOP_TIMES");
            break;
          }
          const n = Math.trunc(raw);
          const count = Math.min(Math.max(n, 1), FLOW_LOOP_MAX);
          const sw = await this.enterLanguage(node.language, seq);
          if (sw.k === "stale") return;
          if (sw.k === "failed") {
            fail(sw.code);
            break;
          }
          const frame = this.makeFrame(index, { index: 0, count });
          if (sw.switched) {
            frame.langSwitched = true;
            if (sw.prev !== undefined) frame.prevLanguage = sw.prev;
          }
          this.frames.push(frame);
          done(node.start, {
            ...sw.trace,
            edge: "pass:1",
            ...(count !== n ? { warning: "FLOW_LOOP_CAPPED" } : {}),
          });
          break;
        }
        case "exit": {
          const fr = this.frames.pop();
          if (fr?.entryExit) {
            done(undefined);
            this.endWith("completed");
            return;
          }
          if (!fr || fr.isErrorHandler) {
            done(undefined);
            this.endWith("flow_error");
            return;
          }
          const changed: string[] = [];
          const caller = this.scope;
          if (!this.compiled.subflows[fr.flow]!.shared) {
            for (const [callerVar, out] of fr.outputs) {
              if (!Object.hasOwn(fr.vars, out)) continue;
              caller[callerVar] = fr.vars[out];
              changed.push(callerVar);
            }
          }
          const call = this.compiled.nodes[fr.callNode]!;
          if (fr.loop && call.type === "loop") {
            const next = fr.loop.index + 1;
            if (next < fr.loop.count && !call.until?.(this.lookup)) {
              const again = this.makeFrame(fr.callNode, {
                index: next,
                count: fr.loop.count,
              });
              if (fr.langSwitched) {
                again.langSwitched = true;
                if (fr.prevLanguage !== undefined)
                  again.prevLanguage = fr.prevLanguage;
              }
              this.frames.push(again);
              this.emit(call, "exit", { edge: `pass:${next + 1}` });
              done(call.start, { varsChanged: changed });
              break;
            }
          }
          if (fr.langSwitched) {
            const back = await this.restoreLanguage(
              fr.prevLanguage,
              fr.callNode,
            );
            if (back.k === "cancelled" && this.stale(seq)) return;
            if (back.k === "failed")
              this.fx.log?.("warn", "language_restore_failed", {
                language: fr.prevLanguage,
              });
          }
          done(fr.returnTo, { varsChanged: changed });
          break;
        }
        case "route": {
          const text = this.render(node.input);
          const rule = matchRule(node.paths, text);
          let chosen = rule.path;
          let via: "rule" | "classifier" = "rule";
          let errCode: string | undefined;
          let tokens: { input?: number; output?: number } | undefined;
          if (!chosen) {
            via = "classifier";
            const model =
              this.compiled.models[node.model ?? "classifier"] ??
              this.compiled.models["default"];
            const ctl = new AbortController();
            let cancelTimer: () => void = () => {};
            const outcome = await new Promise<
              | { k: "ok"; path: string; tokens?: typeof tokens }
              | { k: "timeout" }
              | { k: "err"; code: string }
              | { k: "cancelled" }
            >((resolve) => {
              cancelTimer = this.fx.clock.setTimeout(() => {
                ctl.abort();
                resolve({ k: "timeout" });
              }, node.timeoutMs);
              this.cancelCurrent = () => {
                cancelTimer();
                ctl.abort(cancelReason());
                resolve({ k: "cancelled" });
              };
              let p: ReturnType<FlowEffects["classify"]>;
              try {
                p = this.fx.classify(
                  {
                    model: model!,
                    input: text,
                    paths: node.paths.map((x) => ({
                      id: x.id,
                      examples: x.examples,
                    })),
                    ...(node.historyTurns > 0
                      ? {
                          history: this.history
                            .slice(-node.historyTurns * 2)
                            .map((h) => ({ role: h.role, text: h.text })),
                        }
                      : {}),
                    timeoutMs: node.timeoutMs,
                    ...(this.language !== undefined
                      ? { language: this.language }
                      : {}),
                  },
                  ctl.signal,
                );
              } catch (err) {
                resolve({ k: "err", code: errorCode(err) });
                return;
              }
              p.then(
                (r) => resolve({ k: "ok", path: r.path, tokens: r.tokens }),
                (err) => resolve({ k: "err", code: errorCode(err) }),
              );
            });
            cancelTimer();
            this.cancelCurrent = undefined;
            if (this.stale(seq)) return;
            if (outcome.k === "timeout") errCode = "ROUTE_TIMEOUT";
            else if (outcome.k === "err") errCode = outcome.code;
            else if (outcome.k === "ok") {
              chosen = node.paths.find((x) => x.id === outcome.path);
              tokens = outcome.tokens;
              // Only an explicit "none" goes to onNone; an id outside the
              // path list is a classifier failure.
              if (!chosen && outcome.path !== "none")
                errCode = "LLM_CLASSIFIER_NO_CALL";
            }
          }
          if (errCode !== undefined) {
            this.scope[`error.${this.bare(node)}`] = errCode;
            fail(errCode, {
              via,
              ...(tokens ? { tokens } : {}),
              varsChanged: [`error.${this.bare(node)}`],
            });
            break;
          }
          if (!chosen) {
            done(node.onNone, {
              via,
              edge: "none",
              ...(tokens ? { tokens } : {}),
            });
            break;
          }
          this.scope[`route.${this.bare(node)}`] = chosen.id;
          done(chosen.next, {
            edge: chosen.id,
            via,
            ...(tokens ? { tokens } : {}),
            varsChanged: [`route.${this.bare(node)}`],
          });
          break;
        }
        case "http": {
          const headers: FlowHttpRequest["headers"] = {};
          for (const [k, h] of node.headers) {
            headers[k] =
              h.kind === "secret"
                ? { secret: h.secret, prefix: h.prefix }
                : this.render(h.parts);
          }
          const req: FlowHttpRequest = {
            method: node.method,
            url: this.render(node.url),
            headers,
            ...(node.body !== undefined
              ? { body: renderValue(node.body, (p) => this.render(p)) }
              : {}),
            timeoutMs: node.timeoutMs,
          };
          const out = await this.bounded(node.timeoutMs, (sig) =>
            this.fx.http(req, sig),
          );
          if (this.stale(seq)) return;
          const changed: string[] = [];
          let code: string | undefined;
          if (out.k === "timeout") code = "HTTP_TIMEOUT";
          else if (out.k === "err") code = errorCode(out.err, "HTTP_NETWORK");
          else if (out.k === "ok") {
            const st = out.v.status;
            this.scope[`${this.bare(node)}.status`] = st;
            changed.push(`${this.bare(node)}.status`);
            if (st < 200 || st >= 300) code = `HTTP_${st}`;
            else this.applyMap(node.map, out.v.body, changed);
          }
          if (code !== undefined) {
            this.setError(node, code, changed);
            fail(code, { varsChanged: changed });
          } else {
            this.clearError(node, changed);
            done(node.next, { varsChanged: changed });
          }
          break;
        }
        case "mcp": {
          const args =
            node.args === undefined
              ? {}
              : renderValue(node.args, (p) => this.render(p));
          const out = await this.bounded(node.timeoutMs, (sig) =>
            this.fx.tool(node.source, node.tool, args, sig, {
              timeoutMs: node.timeoutMs,
            }),
          );
          if (this.stale(seq)) return;
          const changed: string[] = [];
          let code: string | undefined;
          if (out.k === "timeout") code = "MCP_TIMEOUT";
          else if (out.k === "err") code = errorCode(out.err, "MCP_ERROR");
          else if (out.k === "ok") {
            if (out.v.isError) code = "MCP_TOOL_ERROR";
            else {
              const parsed = parseJson(out.v.content);
              const structured =
                parsed !== null && typeof parsed === "object"
                  ? parsed
                  : undefined;
              if (node.map.length > 0)
                this.applyMap(node.map, structured ?? out.v.content, changed);
              else {
                this.scope[`${this.bare(node)}.result`] =
                  structured ?? out.v.content;
                changed.push(`${this.bare(node)}.result`);
              }
            }
          }
          if (code !== undefined) {
            this.setError(node, code, changed);
            fail(code, { varsChanged: changed });
          } else {
            this.clearError(node, changed);
            done(node.next, { varsChanged: changed });
          }
          break;
        }
        case "tool": {
          const args =
            node.args === undefined
              ? {}
              : renderValue(node.args, (p) => this.render(p));
          const out = await this.bounded(node.timeoutMs, (sig) =>
            this.fx.tool("custom", node.tool, args, sig, {
              timeoutMs: node.timeoutMs,
            }),
          );
          if (this.stale(seq)) return;
          const changed: string[] = [];
          let code: string | undefined;
          if (out.k === "timeout") code = "TOOL_TIMEOUT";
          else if (out.k === "err") code = errorCode(out.err, "TOOL_ERROR");
          else if (out.k === "ok") {
            if (out.v.isError) code = "TOOL_FAILED";
            else {
              const parsed = parseJson(out.v.content);
              const structured =
                parsed !== null && typeof parsed === "object"
                  ? parsed
                  : undefined;
              const whole = structured ?? out.v.content;
              if (node.map.length > 0)
                this.applyMap(node.map, whole, changed, true);
              if (node.saveAs !== undefined) {
                this.scope[node.saveAs] = whole;
                changed.push(node.saveAs);
              }
              if (node.map.length === 0 && node.saveAs === undefined) {
                this.scope[`${this.bare(node)}.result`] = whole;
                changed.push(`${this.bare(node)}.result`);
              }
            }
          }
          if (code !== undefined) {
            this.setError(node, code, changed);
            fail(code, { varsChanged: changed });
          } else {
            this.clearError(node, changed);
            done(node.next, { varsChanged: changed });
          }
          break;
        }
        case "llm": {
          const hist = this.history.map((h) => ({
            role: h.role,
            text: h.text,
            ...(h.image ? { images: [h.image] } : {}),
          }));
          const messages =
            node.send === "message"
              ? [
                  {
                    role: "user" as const,
                    text: node.message ? this.render(node.message) : "",
                    ...(this.turnImage ? { images: [this.turnImage] } : {}),
                  },
                ]
              : node.historyTurns !== undefined
                ? hist.slice(-node.historyTurns)
                : hist;
          const ctl = new AbortController();
          const handles: FlowSpeakHandle[] = [];
          const spoken: string[] = [];
          let timedOut = false;
          let cancelled = false;
          let abortWake: () => void = () => {};
          const aborted = new Promise<"aborted">((resolve) => {
            abortWake = () => resolve("aborted");
          });
          const cancelTimer = this.fx.clock.setTimeout(() => {
            timedOut = true;
            ctl.abort();
            abortWake();
          }, LLM_NODE_TIMEOUT_MS);
          this.cancelCurrent = () => {
            cancelled = true;
            ctl.abort(cancelReason());
            abortWake();
            for (const h of handles) h.cancel();
          };
          let code: string | undefined;
          let finalText: string | undefined;
          let tokens: { input?: number; output?: number } | undefined;
          try {
            const iter = this.fx
              .llm(
                {
                  model: this.compiled.models[node.model ?? "default"]!,
                  system: this.render(node.instructions),
                  messages,
                  tools: node.tools,
                  speak: node.speak,
                  maxRounds: node.maxRounds,
                  ...(node.filler ? { filler: node.filler } : {}),
                  ...(this.language !== undefined
                    ? { language: this.language }
                    : {}),
                },
                ctl.signal,
              )
              [Symbol.asyncIterator]();
            for (;;) {
              const r = await Promise.race([iter.next(), aborted]);
              if (cancelled || this._ended) {
                // stop() can win while a result is already resolved: act on nothing.
                void iter.return?.(undefined)?.catch?.(() => {});
                break;
              }
              if (r === "aborted") {
                void iter.return?.(undefined)?.catch?.(() => {});
                break;
              }
              if (r.done) break;
              const ev = r.value;
              if (ev.type === "sentence") {
                if (this.channel === "chat") {
                  // Chat gets one reply at the end of the node, not one per sentence.
                } else {
                  handles.push(
                    this.fx.speak(ev.text, {
                      interruptible: true,
                      turnId: this.turnId,
                      ...(ev.filler ? { filler: true } : {}),
                    }),
                  );
                }
                if (!ev.filler) spoken.push(ev.text);
              } else if (ev.type === "tool") {
                if (ev.phase === "start") {
                  this.emit(node, "enter", { parent: enterSeq, tool: ev.name });
                } else {
                  this.emit(node, "exit", {
                    parent: enterSeq,
                    tool: ev.name,
                    ...(ev.durationMs !== undefined
                      ? { durationMs: ev.durationMs }
                      : {}),
                    ...(ev.error ? { error: ev.error } : {}),
                  });
                }
              } else {
                finalText = ev.text;
                tokens = ev.tokens;
              }
            }
            if (timedOut) code = "LLM_TIMEOUT";
            else if (!cancelled && finalText === undefined)
              code = "LLM_NO_RESULT";
          } catch (err) {
            code = timedOut ? "LLM_TIMEOUT" : errorCode(err, "LLM_ERROR");
          }
          cancelTimer();
          this.cancelCurrent = undefined;
          if (cancelled || this.stale(seq)) return;
          if (this.channel === "chat" && spoken.length > 0)
            this.pushChatSpeech(
              this.fx.chat?.(spoken.join(" "), { turnId: this.turnId }),
            );
          if (handles.length > 0) {
            this.cancelCurrent = () => {
              for (const h of handles) h.cancel();
            };
            await Promise.all(handles.map((h) => h.done.catch(() => {})));
            this.cancelCurrent = undefined;
            if (this.stale(seq)) return;
          }
          const changed: string[] = [];
          if (spoken.length > 0)
            this.history.push({ role: "assistant", text: spoken.join(" ") });
          if (code !== undefined) {
            this.setError(node, code, changed);
            fail(code, {
              varsChanged: changed,
              ...(tokens ? { tokens } : {}),
            });
          } else {
            if (node.saveAs !== undefined) {
              this.scope[node.saveAs] = finalText ?? "";
              changed.push(node.saveAs);
            }
            this.clearError(node, changed);
            done(node.next, {
              varsChanged: changed,
              ...(tokens ? { tokens } : {}),
            });
          }
          break;
        }
      }
    }
  }
}

function errorCode(err: unknown, fallback = "ROUTE_ERROR"): string {
  const c = (err as { code?: unknown } | null)?.code;
  return typeof c === "string" && c !== "" ? c : fallback;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
