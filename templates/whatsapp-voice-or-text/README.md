# whatsapp-voice-or-text

Entry: `templates/whatsapp-voice-or-text/agent.ts`.

A WhatsApp-only conversation flow. It greets the user, asks whether replies should come as voice messages or text, and then answers questions with an LLM in the chosen format.

## How it works

1. `greet` sends a text, then `ask_format` shows two buttons: Voice and Text.
2. A tap stores `voice` or `text` in the variable `preferred_reply`. A free-text message or no answer within 30 minutes falls back to `text`. A free-text message is answered right away.
3. The loop `listen` → `answer` → `reply` → `listen` runs until the session ends. `answer` is an `llm` node with `speak` off, and `reply` sends its result with `mode` set to `{{preferred_reply}}`.
4. If a voice reply could not be made or uploaded, the same answer is sent as text. A send that timed out is not repeated, because it may already have been delivered.

## Setup

- Set the secret `AGENT_OPENROUTER_API_KEY` for the project, or change the `models` block in `voicethere.flow.json` to another provider.
- Connect a WhatsApp number to the project. The flow serves only the `whatsapp` channel.

## Change it

- Edit the instructions of the `answer` node to set the tone and the topics.
- Add buttons or a language question after `greet`; each button needs an `id`, a `title` and a `next`.
