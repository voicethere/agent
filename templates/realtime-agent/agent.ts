import { defineAgent } from "@voicethere/agent";
import { createRealtimeAgent, defineTool } from "@voicethere/agent/llm";

// Speech to speech: the VoiceThere runner talks to a realtime voice model.
// This file only gives it instructions and tools, and runs the tools it calls.

const getTime = defineTool<{ timeZone?: string }>({
  name: "get_time",
  description: "Current date and time in a time zone.",
  inputSchema: {
    type: "object",
    properties: {
      timeZone: {
        type: "string",
        description: "IANA time zone, e.g. Europe/Berlin. Defaults to UTC.",
      },
    },
    additionalProperties: false,
  },
  handler: ({ timeZone }) => {
    const zone = timeZone || "UTC";
    try {
      return new Date().toLocaleString("en-US", {
        timeZone: zone,
        dateStyle: "full",
        timeStyle: "short",
      });
    } catch {
      return `Unknown time zone: ${zone}`;
    }
  },
});

defineAgent(
  createRealtimeAgent({
    instructions:
      "You are a friendly voice assistant. Keep answers short, one or two sentences. " +
      "When asked for the time or date, call get_time.",
    tools: [getTime],
    hooks: {
      // Log metadata only, never the caller's words.
      onUserTranscript: (text, { sessionId }) => {
        console.log(`[${sessionId}] caller turn, ${text.length} characters`);
      },
    },
  }),
);
