/** Chat fixture: answers a chat message with `echo:<text>`, and logs AGENT_X when it is set. */
import {
  agentLog,
  defineAgent,
  parseChatText,
  sendToClient,
} from "@voicethere/agent";

defineAgent({
  onSessionStart({ sessionId }) {
    const x = process.env.AGENT_X;
    if (x) agentLog("info", `AGENT_X is ${x}`);
    sendToClient(sessionId, { type: "ready" });
  },
  onDataChannelMessage(ctx) {
    const text = parseChatText(ctx.message);
    if (!text) return;
    sendToClient(ctx.sessionId, { type: "chat_reply", text: `echo:${text}` });
  },
});
