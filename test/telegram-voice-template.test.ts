import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  compileFlow,
  FlowSession,
  validateFlow,
  type FlowEffects,
} from "../src/flow/core/index.js";
import { AGENT_TEMPLATES } from "../src/templates/registry.js";
import { makeHarness } from "./flow/harness.js";

const dir = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "templates",
  "telegram-voice-or-text",
);
const raw = JSON.parse(readFileSync(join(dir, "voicethere.flow.json"), "utf8"));

describe("telegram-voice-or-text template", () => {
  it("validates with no errors and no warnings", () => {
    const v = validateFlow(raw);
    expect(v.errors).toEqual([]);
    expect(v.warnings).toEqual([]);
  });

  it("is registered with a flow and an entry", () => {
    const t = AGENT_TEMPLATES.find((x) => x.id === "telegram-voice-or-text");
    expect(t?.sourceFiles).toEqual([
      "telegram-voice-or-text/agent.ts",
      "telegram-voice-or-text/voicethere.flow.json",
    ]);
  });

  it("is refused on whatsapp because of tg_call_button", () => {
    const v = validateFlow({ ...raw, channels: ["whatsapp"] });
    expect(
      v.errors.some(
        (e) =>
          e.code === "FLOW_NODE_UNSUPPORTED_ON_CHANNEL" &&
          e.nodeId === "offer_call",
      ),
    ).toBe(true);
  });

  it("offers the call button, then asks voice or text", async () => {
    const h = makeHarness();
    const calls: unknown[][] = [];
    const sent: string[] = [];
    const effects: FlowEffects = {
      ...h.effects,
      sendText: async () => {
        sent.push("text");
      },
      sendButtons: async () => {
        sent.push("buttons");
      },
      sendCallButton: async (...args: unknown[]) => {
        sent.push("call");
        calls.push(args);
      },
    };
    const s = new FlowSession(compileFlow(raw), effects, {
      sessionId: "s1",
      channel: "telegram",
    });
    await s.start();
    expect(sent).toEqual(["text", "call", "buttons"]);
    expect(calls[0]!.slice(0, 2)).toEqual(["Talk to us live", "Call"]);
  });

  it("goes on to the question when the call button cannot be sent", async () => {
    const h = makeHarness();
    const sent: string[] = [];
    const effects: FlowEffects = {
      ...h.effects,
      sendText: async () => {
        sent.push("text");
      },
      sendButtons: async () => {
        sent.push("buttons");
      },
      sendCallButton: async () => {
        throw Object.assign(new Error("x"), { code: "MSG_SEND_FAILED" });
      },
    };
    const s = new FlowSession(compileFlow(raw), effects, {
      sessionId: "s1",
      channel: "telegram",
    });
    await s.start();
    expect(sent).toEqual(["text", "buttons"]);
  });
});
