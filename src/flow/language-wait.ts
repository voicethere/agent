/**
 * A flow language switch on a voice session: prepare the pools, speak one wait
 * message when that takes long, switch only when the pools are ready.
 *
 * Order matters. The runner handles `voice_language_control` in a per-session
 * serial queue, so a `speak` sent after `setVoiceLanguage` waits for the whole
 * switch and is then spoken in the NEW voice. `voice_language_prepare` runs
 * detached, so the message is spoken while a prepare is pending, and
 * `setVoiceLanguage` is sent only once the pools are ready. That also keeps
 * the bound safe: a `setVoiceLanguage` that timed out here could still land
 * later and leave the caller in a language the flow does not know about.
 *
 * Node-only code (it uses the runtime): keep it outside `src/flow/core`.
 */
import type {
  SpeakHandle,
  SpeakOptions,
  SetVoiceLanguageOptions,
} from "../runtime.js";
import type {
  VoiceLanguagePrepareResult,
  VoiceLanguageResult,
  VoiceLanguageSwitchSettings,
} from "../protocol.js";

/**
 * Not ready after this long: speak the wait message. A warm switch stays
 * silent: staging logs show ready pools taking up to 1018 ms in prepare (782 ms
 * on a restore to English), and those switches must not be heard.
 */
export const FLOW_LANGUAGE_WAIT_MESSAGE_AFTER_MS = 1_200;

/**
 * Longest wait for the pools of a flow language switch, all prepare attempts
 * included. About twice the slowest cold switch measured on staging (STT and
 * TTS pool both at 0 replicas, 10 samples on 2026-12-15: request to first audio
 * p50 9.6 s, max 11.6 s), and more than one runner attempt (20 s).
 */
export const FLOW_LANGUAGE_SWITCH_TOTAL_MS = 25_000;

/** Two prepare attempts start at least this far apart (no tight loop on a runner that answers not-ready at once). */
export const FLOW_LANGUAGE_PREPARE_MIN_GAP_MS = 1_000;

/** Longest wait for the end of the wait message (the runner's own bound for it; project texts may have 300 characters), so a lost ack cannot hang the flow. */
export const FLOW_LANGUAGE_WAIT_MESSAGE_DONE_MS = 20_000;

/** Built-in texts, the same nine as the runner's `DEFAULT_WAIT_MESSAGES`. Spoken in the language being left. */
export const DEFAULT_WAIT_MESSAGES: Readonly<Record<string, string>> = {
  en: "One moment, switching to {language}.",
  de: "Einen Moment bitte, ich wechsle auf {language}.",
  es: "Un momento, por favor, cambio al {language}.",
  fr: "Un instant, je passe en {language}.",
  it: "Un momento, cambio lingua: {language}.",
  pt: "Um momento, vou mudar para {language}.",
  nl: "Een moment, ik schakel over naar het {language}.",
  pl: "Chwileczkę, przełączam na język: {language}.",
  ru: "Одну минуту, переключаюсь на {language}.",
};

function languageDisplayName(target: string, inLanguage: string): string {
  try {
    return (
      new Intl.DisplayNames([inLanguage], { type: "language" }).of(target) ??
      target
    );
  } catch {
    return target;
  }
}

/**
 * Text for the language being left: the project's own text, else the built-in
 * one, else the English built-in. `{language}` becomes the name of `to`,
 * written in the language of the chosen text.
 */
export function resolveWaitMessageText(
  from: string,
  texts: Readonly<Record<string, string>>,
  to: string,
): string {
  const lang = from.trim().toLowerCase();
  const own = texts[lang] ?? DEFAULT_WAIT_MESSAGES[lang];
  const text = own ?? DEFAULT_WAIT_MESSAGES.en!;
  const name = languageDisplayName(to.trim(), own === undefined ? "en" : lang);
  return text.replaceAll("{language}", () => name);
}

export type LanguageWaitResult =
  { ok: true; switched: boolean } | { ok: false; message: string };

export interface LanguageWaitDeps {
  sessionId: string;
  prepare: (
    sessionId: string,
    o: SetVoiceLanguageOptions,
  ) => Promise<VoiceLanguagePrepareResult>;
  setVoiceLanguage: (
    sessionId: string,
    o: SetVoiceLanguageOptions,
  ) => Promise<VoiceLanguageResult>;
  speak: (sessionId: string, text: string, o?: SpeakOptions) => SpeakHandle;
  settings: VoiceLanguageSwitchSettings;
  /** The language being left, when known. */
  fromLanguage: string | undefined;
  log: (message: string, fields: Record<string, unknown>) => void;
  totalMs?: number;
}

type Raced<T> = { k: "v"; v: T } | { k: "timeout" } | { k: "abort" };

/** Settles with `p`, the deadline or the abort, whichever comes first. */
function race<T>(
  p: Promise<T>,
  ms: number,
  signal: AbortSignal,
): Promise<Raced<T>> {
  return new Promise<Raced<T>>((resolve, reject) => {
    if (signal.aborted) {
      resolve({ k: "abort" });
      return;
    }
    const done = (r: Raced<T>): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      resolve(r);
    };
    const onAbort = (): void => done({ k: "abort" });
    const timer = setTimeout(() => done({ k: "timeout" }), Math.max(0, ms));
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => done({ k: "v", v }),
      (e: unknown) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

/**
 * Prepare, speak the wait message when it takes long, then `setVoiceLanguage`.
 * Never sends `setVoiceLanguage` unless the pools were reported ready.
 */
export async function switchWithWaitMessage(
  deps: LanguageWaitDeps,
  language: string,
  signal: AbortSignal,
  clientId?: string,
): Promise<LanguageWaitResult> {
  const total = deps.totalMs ?? FLOW_LANGUAGE_SWITCH_TOTAL_MS;
  const sid = deps.sessionId;
  const base: SetVoiceLanguageOptions = {
    language,
    scope: "both",
    ...(clientId !== undefined ? { clientId } : {}),
  };
  const started = Date.now();
  const left = (): number => total - (Date.now() - started);
  let played = false;
  let handle: SpeakHandle | undefined;
  let messageEnd: Promise<unknown> = Promise.resolve();

  const startMessage = (): void => {
    const text = resolveWaitMessageText(
      deps.fromLanguage ?? "en",
      deps.settings.waitMessages,
      language,
    );
    try {
      const h = deps.speak(sid, text, {
        interruptible: false,
        kind: "filler",
        ...(clientId !== undefined ? { clientId } : {}),
      });
      handle = h;
      played = true;
      // A failed or rejected message never fails the switch.
      messageEnd = race(
        Promise.resolve(h.done).catch(() => undefined),
        FLOW_LANGUAGE_WAIT_MESSAGE_DONE_MS,
        signal,
      ).catch(() => undefined);
    } catch {
      /* the switch goes on without a message */
    }
  };
  const messageTimer =
    deps.settings.waitMessageMode === "off"
      ? undefined
      : setTimeout(startMessage, FLOW_LANGUAGE_WAIT_MESSAGE_AFTER_MS);

  const finish = (
    ready: boolean,
    result: LanguageWaitResult,
  ): LanguageWaitResult => {
    clearTimeout(messageTimer);
    deps.log("language_switch_wait", {
      language,
      waitedMs: Date.now() - started,
      messagePlayed: played,
      ready,
    });
    return result;
  };
  const aborted = (): LanguageWaitResult => {
    try {
      handle?.cancel();
    } catch {
      /* already over */
    }
    return finish(false, { ok: false, message: "language switch cancelled" });
  };

  for (;;) {
    const attemptStart = Date.now();
    if (left() <= 0)
      return finish(false, {
        ok: false,
        message: "language switch timed out waiting for the speech pools",
      });
    let r: Raced<VoiceLanguagePrepareResult>;
    try {
      r = await race(
        Promise.resolve().then(() => deps.prepare(sid, base)),
        left(),
        signal,
      );
    } catch {
      return finish(false, { ok: false, message: "language prepare failed" });
    }
    if (r.k === "abort") return aborted();
    if (r.k === "timeout")
      return finish(false, {
        ok: false,
        message: "language switch timed out waiting for the speech pools",
      });
    if (!r.v.ok)
      return finish(false, {
        ok: false,
        message: r.v.message ?? r.v.reason ?? "language prepare failed",
      });
    if (r.v.ready) break;
    // ok and not ready (the runner's 20 s attempt ran out): prepare again,
    // never faster than one attempt per second.
    const gap = FLOW_LANGUAGE_PREPARE_MIN_GAP_MS - (Date.now() - attemptStart);
    if (gap > 0) {
      const s = await race(new Promise<never>(() => {}), gap, signal);
      if (s.k === "abort") return aborted();
    }
  }

  clearTimeout(messageTimer);
  // The message is not cut: wait for its end (bounded), then switch.
  const m = await messageEnd;
  if (signal.aborted || (m as Raced<unknown> | undefined)?.k === "abort")
    return aborted();

  const sw = await deps.setVoiceLanguage(sid, base);
  return finish(
    true,
    sw.ok
      ? { ok: true, switched: true }
      : { ok: false, message: sw.message ?? sw.reason ?? "switch failed" },
  );
}
