/** Chat fixture: records its reply with recordReply, as the flow agent does. */
import {
  defineAgent,
  parseChatText,
  recordReply,
  sendToClient,
} from "@voicethere/agent";

defineAgent({
  onDataChannelMessage(ctx) {
    const text = parseChatText(ctx.message);
    if (!text) return;
    const reply = `r:${text}`;
    sendToClient(ctx.sessionId, {
      type: "chat_reply",
      text: reply,
      recorded: recordReply(ctx.sessionId, reply),
    });
  },
});
