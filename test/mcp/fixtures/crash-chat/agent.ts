/** Chat fixture: the process exits when a chat message arrives. */
import { defineAgent, parseChatText } from "@voicethere/agent";

defineAgent({
  onDataChannelMessage(ctx) {
    if (parseChatText(ctx.message)) process.exit(3);
  },
});
