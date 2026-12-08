# telegram-voice-or-text

Entry: `templates/telegram-voice-or-text/agent.ts`.

A Telegram-only conversation flow. It greets the user, offers a voice call, asks whether replies should come as voice messages or text, and then answers questions with an LLM in the chosen format.

## How it works

1. `greet` sends a text. `offer_call` sends "Talk to us live" with a Call button. Tapping it opens a call page inside Telegram, where the user talks to the agent by voice. If that message cannot be sent, the flow goes on to the question.
2. `ask_format` shows two buttons: Voice and Text. A tap stores `voice` or `text` in the variable `preferred_reply`. A free-text message or no answer within 30 minutes falls back to `text`. A free-text message is answered right away.
3. The loop `listen` → `answer` → `reply` → `listen` runs until the session ends. `answer` is an `llm` node with `speak` off, and `reply` sends its result with `mode` set to `{{preferred_reply}}`.
4. If a voice reply could not be made or uploaded, the same answer is sent as text. A send that timed out is not repeated, because it may already have been delivered.

## Setup

- Set the secret `AGENT_OPENROUTER_API_KEY` for the project, or change the `models` block in `voicethere.flow.json` to another provider.
- Connect a Telegram bot to the project. The flow serves only the `telegram` channel, and the `tg_call_button` node does not run on any other channel.
- The flow works in private chats with the bot only. Messages in groups and channels are ignored, and Telegram shows the Call button only in private chats.

## Change it

- Edit the instructions of the `answer` node to set the tone and the topics.
- Change the `text` and `buttonLabel` of `offer_call`, or remove the node and point `greet` at `ask_format`.
