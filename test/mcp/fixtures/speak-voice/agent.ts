/** Voice fixture: speaks a greeting on start and `echo:<text>` for each chat message. */
import { defineAgent, parseChatText, speak } from "@voicethere/agent";

defineAgent({
  onSessionStart({ sessionId }) {
    speak(sessionId, "hello");
  },
  onDataChannelMessage(ctx) {
    const text = parseChatText(ctx.message);
    if (text) speak(ctx.sessionId, `echo:${text}`);
  },
});
