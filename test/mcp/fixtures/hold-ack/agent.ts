/** Fixture: onSessionStart never resolves, so the runtime never sends session_start_ack. */
import { defineAgent } from "@voicethere/agent";

defineAgent({ onSessionStart: () => new Promise(() => {}) });
