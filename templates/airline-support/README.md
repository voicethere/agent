# airline-support

A bilingual (English and Spanish) support hotline for a fictional airline, Skyline Air. The caller picks a language, and the rest of the call runs in it. Source: `templates/airline-support/agent.ts`.

## How the call goes

1. The main flow greets the caller and asks for English or Spanish. If the caller says neither, it uses the language the speech recognizer detected (`last.language`), and English when that is not Spanish.
2. It stores the choice in `lang` and calls the `desk` sub-flow with `"language": "{{lang}}"`. For a Spanish caller the session switches to Spanish for the whole desk and goes back to English when the desk exits. For an English caller the language does not change, so nothing switches.
3. The desk asks what the caller needs and routes on English and Spanish keywords and example sentences. Baggage, rebooking and refund questions each call their own sub-flow, which asks for the booking code and looks it up with a `tool` node that calls a local tool. A `decision` on the result (`found`, then a field such as `eligible`) picks one of fixed texts, each with a Spanish translation, so the answer never depends on a model. A request for a person calls the `human` sub-flow, which ends the call with `handoff`. Anything else goes to an `llm` node that answers general questions.
4. Every spoken `speak` and `end` node has an English `text` and a Spanish entry in `translations`. The sub-flows have no `language` of their own, so they speak in the language of the desk that called them.
5. An error nothing else handles runs the `sorry` sub-flow, which apologizes and ends the call with `flow_error`. This includes a language switch that fails.

## Files

- `agent.ts` wires the flow and the tools to the agent runtime. You rarely need to change it.
- `voicethere.flow.json` is the conversation. The dashboard Flow tab edits this file; you can edit it by hand too.
- `tools.ts` holds four tools over a small in-memory sample: `lookup_booking`, `bag_status`, `rebook_options` and `refund_eligibility`. The sample bookings are `SKY123` (flex fare) and `SKY456` (basic fare). The tools return fields and codes, not sentences: the flow turns them into text. Replace the lookups with calls to your reservation system.
- `voicethere.flow.mocks.json` holds mock answers for `route`, `llm`, `tool` and call nodes. It is for local runs only, and the deployed agent never reads it.
- `voicethere.flow.tests.json`, `flow.test.ts` and `jest.config.js` test the flow without any key or network. `.github/workflows/flow-tests.yml`, at the project root, runs them in CI.

## Set the API key

The flow runs on OpenRouter with the model `anthropic/claude-haiku-5.5`. Create a key at openrouter.ai, add it as a project secret named `AGENT_OPENROUTER_API_KEY`, then deploy. Only project secrets whose names start with `AGENT_` reach the agent. To use another provider, change the `models` block and import that provider's module in `agent.ts`.

## Test it locally

Run these from the `airline-support/` folder, or pass the file from the project root (`npx @voicethere/agent flow validate airline-support/voicethere.flow.json`).

```bash
npx @voicethere/agent flow validate
npx @voicethere/agent flow run --mock
npx @voicethere/agent flow test
```

`npm test` from the project root runs `flow.test.ts` with Jest. `flow test` runs the scenarios in `voicethere.flow.tests.json`: English and Spanish baggage, refund and rebooking calls (found, not found, a basic fare, bags still at check-in, a lookup that fails), language detection, a hand-off, and a failed language switch. A scenario can state the languages the call switched to with `expect.languages`: `["es", "en"]` for a Spanish call that ended normally, `[]` for an English call. In Jest, read the same list from `run.trace` (each event with a `language` field).

## Change the languages

To add a language, add its code to the `translations` of every `speak` and `end` node, and add keywords and examples for it to the `route` nodes. To offer it, add a path to `pick_lang` and a `set` node that stores its code in `lang`. `flow validate` warns about a translation that is empty.
