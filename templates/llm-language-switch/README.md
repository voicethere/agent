# llm-language-switch

A small travel-help assistant that follows the caller when they change language in the middle of the call. Speak English, then start speaking German, Spanish or French: the runner detects the language, switches speech-to-text and the voice, and replays the utterance, and the LLM answers in the new language in the new voice. Source: `templates/llm-language-switch/agent.ts` and `language.ts`.

## What you need

- A project secret named `AGENT_OPENROUTER_API_KEY` (a key from openrouter.ai).
- These project settings. Without them the call stays in English and the agent logs `language_switch.auto_off`:
  - voice language settings: language identification on and `autoSwitch` on, with replay of the switching utterance and voice switching on;
  - VoiceThere speech-to-text and text-to-speech on both sides (auto-switch needs both);
  - `voice.allowedLanguages` set to `["en", "de", "es", "fr"]`.

## How it works

The runner owns the switch. The agent never calls `setVoiceLanguage`.

- `onVoiceLanguageChanged` records the committed language and sends `{ "type": "language", "language": "de" }` to the client. The runner sends it after it has replayed the switching utterance, so the replayed final (`replay: true`) is answered in the language detected for it; every other final is answered in the committed language. The agent appends one line ("The caller now speaks German (de). Reply only in German.") to a copy of the last caller message on every LLM call, so it never piles up in the history.
- `onUserLanguage` only reports what was heard: `{ "type": "language_detected", "language": "it", "supported": false }`. The runner may still reject a detection, so a detection alone does not change the LLM note: only the replay that follows a switch uses it.
- When the detected language is not in `SUPPORTED_LANGUAGES`, the runner does not switch and the transcript comes from the wrong language's speech model. The agent skips the LLM for that utterance and says, in the current language, "I heard Italian. I can talk with you in English, German, Spanish or French." That notice is not added to the LLM history.
- Typed chat messages are answered in the language they are written in (the agent guesses the language from common words and characters, limited to the supported languages, and adds a one-line note naming it to the chat message, for example "The caller typed this message in Spanish (es). Reply only in Spanish."; when the text is short or mixed it adds a general "reply in the language of this message" note instead. The note is not stored in the history, so the reply does not follow the voice language); chat does not change the voice.

## Files

- `agent.ts` wires `createLlmAgent` into `languageSwitchAgent`.
- `language.ts` holds `SUPPORTED_LANGUAGES`, the language note and the unsupported-language notice. Keep `SUPPORTED_LANGUAGES` equal to the project's `voice.allowedLanguages`.
- `voicethere.llm.json` holds the model (`anthropic/claude-haiku-5.5` on OpenRouter), greeting and limits.
- `prompt.md` is the system prompt.
- `md.d.ts` lets TypeScript accept `import x from "./x.md"`.

## Output token cap

`maxOutputTokens` is 1024 in `voicethere.llm.json`. Thinking models count hidden reasoning against `maxOutputTokens`, so keep spoken replies short in the prompt, not with a small cap. A reply cut off by the cap before anything was spoken ends the turn with `LLM_OUTPUT_TRUNCATED` and the fallback text.

## Cost

Measured on VoiceThere's demo: see the use-case page.
