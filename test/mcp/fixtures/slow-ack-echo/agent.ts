/** Fixture: acks the start late, then answers chat messages with `late:<text>`. */
import { defineAgent, parseChatText, sendToClient } from "@voicethere/agent";

defineAgent({
  onSessionStart: () =>
    new Promise<void>((resolve) => setTimeout(resolve, 2000)),
  onDataChannelMessage(ctx) {
    const text = parseChatText(ctx.message);
    if (text)
      sendToClient(ctx.sessionId, { type: "chat_reply", text: `late:${text}` });
  },
});
