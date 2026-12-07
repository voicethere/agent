/** Chat fixture: onSessionEnd never settles, so the child needs the host's SIGTERM backstop. */
import { defineAgent, sendToClient } from "@voicethere/agent";

defineAgent({
  onSessionStart({ sessionId }) {
    sendToClient(sessionId, { type: "ready" });
  },
  onSessionEnd() {
    return new Promise<void>(() => {});
  },
});
