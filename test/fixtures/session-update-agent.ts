/**
 * Bundled agent for the session_update tests. A session started with `HOLD=1` waits
 * inside `onSessionStart` until a session with the id `release` starts.
 */
import {
  defineAgent,
  sendToClient,
  speak,
  type CustomerContextChangeContext,
  type SessionContext,
} from "../../src/runtime.js";

const held: Array<() => void> = [];
const startEnv = new Map<string, Record<string, string>>();

defineAgent({
  async onSessionStart({ sessionId, env }: SessionContext) {
    if (sessionId === "release") {
      for (const release of held.splice(0)) release();
      // The released handlers continue in microtasks: they are done after this.
      await new Promise((resolve) => setImmediate(resolve));
      speak(sessionId, "released");
      return;
    }
    startEnv.set(sessionId, env);
    speak(sessionId, `start:${env.AGENT_CUSTOMER_CONTEXT ?? ""}`);
    if (env.HOLD !== "1") return;
    await new Promise<void>((resolve) => held.push(resolve));
    for (let i = 0; i < 5; i++) speak(sessionId, `late-${i}`);
    sendToClient(sessionId, { late: true });
  },
  onCustomerContextChange(ctx: CustomerContextChangeContext) {
    speak(ctx.sessionId, `changed:${ctx.env.AGENT_CUSTOMER_CONTEXT}`);
  },
  onUserIdentified({ sessionId, env }) {
    speak(sessionId, `later:${env.AGENT_CUSTOMER_CONTEXT}`);
    speak(
      sessionId,
      `start-env:${startEnv.get(sessionId)?.AGENT_CUSTOMER_CONTEXT}`,
    );
  },
});
