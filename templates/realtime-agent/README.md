# realtime-agent

A speech-to-speech agent. The caller talks to a realtime voice model that VoiceThere runs for you, so there is no separate speech-to-text, LLM and text-to-speech chain. Your code does two things: it sets the instructions the model follows, and it runs the tools the model decides to call.

## What is in here

- `agent.ts` calls `createRealtimeAgent` with the instructions, one example tool and one hook.
- The example tool, `get_time`, returns the current date and time in a time zone. Ask the agent "what time is it in Berlin?" to try it.

## Make it yours

- Change `instructions` to describe who the agent is and how it should talk.
- Add tools with `defineTool`: a name, a description the model reads, a JSON schema for the arguments, and a handler. The handler returns a string (return `JSON.stringify(...)` for structured data). If it throws, the model gets the error message and can tell the caller.
- Hooks are optional: `onUserTranscript`, `onAgentTranscript`, `onInterrupted` and `onError`.

The list of tools is sent once, when the session starts. A tool with `requiresVerifiedUser: true` is only offered when the caller is already verified at that point.

## Build

```bash
npx @voicethere/agent build --entry templates/realtime-agent/agent.ts --outfile dist/agent.js
```

## Sources

- `agent.ts`
