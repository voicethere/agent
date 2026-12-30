/**
 * Full starter template — copy into your project and build to a single `agent.js` bundle.
 *
 * Handles the speech events the cloud runner delivers (`RUNNER_FORWARDED_SPEECH_EVENTS`).
 * Replace the stub bodies with your product logic; keep `onUserSpeechFinal` as the main turn hook.
 *
 * Build:
 *   npm install @voicethere/agent
 *   npx @voicethere/agent build
 *
 * Verify (sandbox checks, no WebRTC):
 *   npx @voicethere/agent verify
 *
 * Voice E2E (VoiceThere agent runner — platform or internal deployment):
 *   AGENT_BUNDLE_PATH=./dist/agent.js npm run start
 */

import {
  agentLog,
  defineAgent,
  disconnectClient,
  speak,
  type SpeechEvent,
} from "@voicethere/agent";

/** Per-peer conversational state — extend or replace with your store. */
interface PeerState {
  agentSpeaking: boolean;
  lastPartial: string;
}

const peers = new Map<string, PeerState>();

function peerState(sessionId: string): PeerState {
  let state = peers.get(sessionId);
  if (!state) {
    state = {
      agentSpeaking: false,
      lastPartial: "",
    };
    peers.set(sessionId, state);
  }
  return state;
}

function formatSpeechDetail(speech: SpeechEvent): string {
  const language = (speech as SpeechEvent & { language?: string }).language;
  if (language) return language;
  if (speech.text) return `"${speech.text}"`;
  if (speech.error) return speech.error;
  const reason = (speech as SpeechEvent & { reason?: string }).reason;
  if (reason) return reason;
  return "";
}

/**
 * Dispatch the speech lifecycle events the runner forwards. `speech.type` values match
 * `SpeechEventType` in `@node-webrtc-rust/sdk/voice`.
 */
function handleSpeechEvent(sessionId: string, speech: SpeechEvent): void {
  const state = peerState(sessionId);
  const detail = formatSpeechDetail(speech);

  // Published `@node-webrtc-rust/sdk` may not list `user_language` yet.
  if ((speech.type as string) === "user_language") {
    agentLog("info", `[${sessionId}] user_language ${detail}`);
    return;
  }

  switch (speech.type) {
    // --- User turn ---
    case "user_speech_final":
      state.lastPartial = "";
      agentLog("info", `[${sessionId}] user_speech_final ${detail}`);
      // Primary turn boundary — `onUserSpeechFinal` runs after this for convenience
      break;

    // --- Agent playback (TTS) ---
    case "agent_speaking_start":
      state.agentSpeaking = true;
      agentLog("info", `[${sessionId}] agent_speaking_start`);
      break;

    case "agent_speaking_end":
      state.agentSpeaking = false;
      agentLog("info", `[${sessionId}] agent_speaking_end`);
      break;

    case "barge_in":
      agentLog(
        "info",
        `[${sessionId}] barge_in — user interrupted agent playback`,
      );
      // Optional: cancel in-flight LLM/TTS work keyed by sessionId
      break;

    default:
      // Other types are not delivered, apart from the language-switch events in RUNNER_LANGUAGE_SWITCH_EVENTS.
      break;
  }
}

defineAgent({
  onSessionStart({ sessionId, env }) {
    agentLog("info", `session_start ${sessionId} env=${JSON.stringify(env)}`);
    speak(sessionId, "Hello! How can I help?");
  },

  onSpeechEvent({ sessionId }, speech) {
    handleSpeechEvent(sessionId, speech);
  },

  onUserSpeechFinal({ sessionId, text }) {
    // Replace with LLM / tool calls / business logic
    speak(sessionId, `You said: ${text}`);
  },

  // With language ID off by default, ask the caller first and switch it on with
  // setLanguageId for the answer: see templates/language-switch.
  onUserLanguage({ sessionId, language }) {
    // Detection does not change TTS or STT. Call setVoiceLanguage, for example
    //   { scope: "both", language,
    //     sttVendor: { provider: "voicethere", language },
    //     ttsVendor: { provider: "voicethere", language } }
    // or name another provider (deepgram, elevenlabs, ...) per side.
    // See templates/language-switch/agent.ts.
    agentLog("info", `user_language ${sessionId} ${language}`);
  },

  onSessionEnd({ sessionId }) {
    peers.delete(sessionId);
    agentLog("info", `session_end ${sessionId}`);
  },

  // async onIdleTimeout({ sessionId, idleTimeoutSeconds }) {
  //   agentLog("info", `idle timeout after ${idleTimeoutSeconds}s for ${sessionId}`);
  //   // Optional: notify client, persist state — runner disconnects after this returns (max 30s).
  // },

  // async errorHook({ sessionId, error, customerContext }) {
  //   agentLog("error", `handler failed for ${sessionId}: ${error.message}`);
  //   // Optional: sendToClient(sessionId, { type: "alert", message: error.message });
  // },

  // Example: disconnect a stale multiplayer client from agent code:
  // onDataChannelMessage({ sessionId, message }) {
  //   if (isStaleGameState(message)) disconnectClient(sessionId, { reason: "stale_state" });
  // },
});
