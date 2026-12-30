# Changelog

All notable changes to `@voicethere/agent` are documented here.

Format based on [Keep a Changelog](https://keepachangelog.com/). Versioning follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.69.0] - 2026-12-30

### Changed

- The `language-switch` template (manual mode) asks the caller which language they want, at the start of the session, on `/language` and when a final asks to change the language. It switches language ID on with `setLanguageId` for the answer and off again when a language arrives, or after three unanswered questions. It says `Hello!` at once and asks when language ID is on. When language ID cannot be switched on, it says `How can I help you?` at the start of the session, and the failed-switch message after a request in the middle of a call. The question can be overridden per language with `LANGUAGE_SWITCH_ASK_MESSAGES_JSON`. Runner auto-switch mode is unchanged.

## [0.68.0] - 2026-12-27

### Added

- `messaging.ignoreComments(sessionId, { scope?, days? })` for code agents, and the flow node `msg_ignore_comments` (`scope`, `days`, `next`, `onError`), both Instagram only. They tell the platform to ignore the further comments of the person whose comment started the turn: later comments start no automation, direct messages work as before. `scope` is `"post"` (default, the post of that comment) or `"account"` (every post of the Instagram account); `days` is an integer from 1 to 365, absent means forever. Neither sends a message, and the node adds nothing to the chat history. Without a comment for `scope: "post"` the call rejects, and the node takes `onError`, with the new code `MSG_NO_COMMENT`. `scope: "account"` gets `MSG_NO_COMMENT` too when no comment run is found and the conversation is still keyed to a comment instead of a person, and either scope gets it when the comment was erased. An invalid option is `MSG_INVALID_MESSAGE` in code and `FLOW_SCHEMA` in a flow. The node needs a runner and a messaging gateway that know the request; with an older one the node takes `onError` (`MSG_INVALID_MESSAGE` or `BAD_REQUEST`). The validation behind a `trigger_entry` covers the node through the channel support table.
- `facebook` is a messaging session channel and a flow channel. A flow can list `facebook` in `channels`, and an agent's `onMessage` runs for Messenger and Facebook comment conversations. Facebook is text only, like Instagram: buttons, lists, media, voice notes and templates are refused, and the flow validator reports `FLOW_NODE_UNSUPPORTED_ON_CHANNEL` naming `facebook`.
- `sendPrivateReply` and the flow node `msg_private_reply` also work on Facebook comments. The text is limited to 1000 bytes (UTF-8) and is not split.
- `facebook` is a contact identity kind and a `getContactHistory` channel, and `proposeContactLink` accepts `kind: "facebook"`.
- A messaging session announces the messaging channels this agent version serves, in a `messaging_channels` message sent when the session starts, before `onSessionStart` and the other start handlers run, and again as `messagingChannels` on every `session_start_ack`. A runner that gets a conversation on a channel an older bundle did not announce can then refuse it, instead of running a handler that takes the channel for a voice session, and it does not have to wait for a slow handler. An older runner ignores both. A bundle without them serves `whatsapp`, `telegram` and `instagram`.

### Changed

- `SessionChannel`, `MessagingChannel`, `FlowChannel`, `ContactHistoryChannel`, `ContactLinkProposalKind` and the `channel` of `MessagingMessage` now include `facebook`, so an exhaustive `switch` or a `Record` over them needs the new case.
- The `MessageTrigger.type` documentation names `postback`, `referral` and the comment trigger types.
- On Instagram, the errors for buttons and lists now name the channel; the voice and media errors already did. On Facebook all four name it. Lists on both stay `MSG_UNSUPPORTED_ON_CHANNEL`; buttons are `MSG_INVALID_MESSAGE`.
- `validateFlow` now checks the nodes behind a `trigger_entry` against the channels the flow serves (chat, WhatsApp, Telegram, Instagram, Facebook). Before, a node the channel cannot send, or a text over a channel's limit, passed validation and failed when the trigger ran. When no served channel can run the node, or the text is over the limit on every served channel that supports the node, it is an error with the existing codes (`FLOW_NODE_UNSUPPORTED_ON_CHANNEL`, `FLOW_SCHEMA`). When some served channel can, it is the new warning `FLOW_TRIGGER_NODE_CHANNEL`, which names the channels that cannot: the document does not say which channel a trigger arrives on, so a flow that works on some channel is not refused. A node behind an entry that a channel's own path already reports as an error is reported once. `FLOW_LLM_SPEAK_UNSERVED_ON_CHANNEL` is now also raised behind a trigger entry. The editor, the CLI and the build use this validator, so a flow with a node that no served channel can run behind a trigger entry no longer builds.

## [0.67.0] - 2026-12-26

### Changed

- The default of `maxOutputTokens` is 1024 (was 512). It applies to every agent that does not set its own `maxOutputTokens` in `voicethere.llm.json`; the JSON schema, the `llm-language-tutor` template and the dashboard placeholder follow. The cap is a ceiling, so a model that answers briefly costs the same, but longer replies are now possible. Hidden reasoning of a thinking model counts against the cap, which is why a small one cut replies off. To keep the old limit, set `"maxOutputTokens": 512` in `voicethere.llm.json`. Projects on `^0.66.x` do not take this version until their owner upgrades.
- The flow classifier asks for up to 1024 output tokens (was 200), which leaves a thinking model more room before its `choose_path` call. The route's own time limit (`timeoutMs`, 3 s by default) still applies. This was not measured with a thinking model.

### Fixed

- In a session with more than one client, a flow no longer skips a language switch after one client changed its language automatically while a switch for the whole session was still running. The result of the older switch counted as the language of every client.

## [0.66.2] - 2026-12-25

### Fixed

- The `llm-language-switch` and `llm-board` templates set `maxOutputTokens` to 1024 (was 256 and 512). Their model thinks before it answers, and that thinking counts against the cap, so with the old values some replies were cut off, and when nothing was left to speak the agent spoke its fallback text. Both READMEs now explain the cap. Existing projects keep their own `voicethere.llm.json`: if your model thinks before it answers, set `maxOutputTokens` there to at least 1024.

## [0.66.1] - 2026-12-25

### Fixed

- A flow no longer skips a language switch after a client joined or reconnected in another language. The session's voice counted as already switched, although that client ran in its own language.

## [0.66.0] - 2026-12-25

### Added

- The platform can change the customer context, the end user or the contact of a running session without starting it again (`session_update`). Handlers that are running keep going and `onSessionStart` does not run a second time. Later handlers read the new context from `env.AGENT_CUSTOMER_CONTEXT`. An unverified user never replaces a verified one.
- Optional handler `onCustomerContextChange({ sessionId, env, customerContext })` runs when the customer context of a running session changed.
- `session_start_ack` carries `sessionUpdate: true`, so a runner knows that the agent handles the message.
- A warning in the agent log when output is dropped because the session was started again after the handler that sent it: one line per session start and message type, with the type and the session id and no content.

## [0.65.0] - 2026-12-22

### Added

- A trigger can carry two optional ids: `activityId`, the id of the comment that started the turn, and `objectId`, the id of the post it is on. A code agent reads them as `ctx.trigger.activityId` and `ctx.trigger.objectId`; a flow reads `trigger.activityId` and `trigger.objectId`, which are read-only and empty when the trigger has none. Every trigger turn sets both again, so an id from an earlier turn never shows through. Each id is a string of up to 128 characters; anything else drops the whole trigger, as with any other invalid trigger field.
- `messaging.sendPrivateReply(sessionId, text)` answers the comment that started the turn with a private message. It takes no comment id and works only in a turn that a comment started on Instagram. In any other Instagram turn the platform refuses the send and the promise rejects; on other channels it throws `MSG_UNSUPPORTED_ON_CHANNEL`. The text is limited to 1000 bytes (UTF-8) and is not split; longer text rejects with `MSG_INVALID_MESSAGE`.
- Flow node `msg_private_reply` with `text`, `next` and an optional `onError`: the same send from a flow. The validator reports `FLOW_NODE_UNSUPPORTED_ON_CHANNEL` when a channel other than Instagram reaches it, and `FLOW_SCHEMA` when a literal text is longer than 1000 bytes. A templated text that renders longer takes `onError` with `MSG_INVALID_MESSAGE`.
- `getContactHistory` accepts `instagram` in `channels`, and `proposeContactLink` accepts `kind: "instagram"`.

## [0.64.0] - 2026-12-22

### Added

- `createRealtimeAgent({ instructions, tools, hooks })` from `@voicethere/agent/llm` for speech-to-speech sessions. The runner runs the vendor realtime voice model; the agent supplies instructions and tools and runs the tool calls the runner forwards. New IPC messages: `realtime_session_config` (agent to runner, sent once before `session_start_ack`), `realtime_tool_call` and `realtime_event` (runner to agent), `realtime_tool_result` (agent to runner). Hooks: `onUserTranscript`, `onAgentTranscript`, `onInterrupted`, `onError`.
- Template `realtime-agent` with one example tool, `get_time`.

## [0.63.0] - 2026-12-22

### Added

- `instagram` is a messaging session channel and a flow channel. A flow can list `instagram` in `channels`, and an agent's `onMessage` runs for Instagram conversations. Instagram is text only. Buttons, lists, media and voice messages are refused with `MSG_UNSUPPORTED_ON_CHANNEL` or `MSG_INVALID_MESSAGE` before anything is sent. `reply` answers a voice note with text.

## [0.62.1] - 2026-12-21

### Fixed

- A flow `subflow` or `loop` node with `language` now switches the voice after a switch that changed only speech recognition or only the voice, and after an older switch's event arrives late. Before, the node could count the language as already switched and keep speaking in the old one. With a runner that reports which sides a switch changed, the agent reads that instead of guessing.

## [0.62.0] - 2026-12-21

### Added

- A trigger can carry a `payload`: a plain JSON object up to 16 KiB (values `null`, booleans, finite numbers, strings, arrays and plain objects, nested at most 16 deep). `MessagingMessage.trigger.payload` and `MessageTrigger.payload` carry it, and a code agent's `onMessage` reads it as `ctx.trigger.payload`, a frozen copy. `text` of a trigger may be empty. A payload that is too large or not plain JSON drops the whole trigger, and the turn runs as a plain message, as with any other invalid trigger field. The warning names the reason, never the content.
- Flow built-in `trigger.payload` (also `FlowTriggerInput.payload`): the payload of a trigger turn, read-only. Fields read as `{{trigger.payload.order.id}}` in templates and conditions. A trigger turn without a payload sets it to `{}`, so a payload from an earlier trigger turn never shows through. The validator accepts `trigger.payload` and `trigger.payload.<path>` as known names.

### Notes

- An older agent version ignores the `payload` and runs the trigger turn without it. Redeploy the agent to use payloads.

## [0.61.2] - 2026-12-20

### Fixed

- Fixed three cases where a flow `subflow` or `loop` node with `language` skipped its switch although only speech recognition or only the voice had changed: `setVoiceLanguage` got a `language` with only `stt`, `sttVendor`, `voice` or `ttsVendor`, no `scope`, and the client was not connected yet; the event of a voice-only change was handled after its result; speech recognition switched on its own and the voice stayed (with an in-house voice at once, with a cloud voice after the client's state was reported again).

### Documentation

- README: photos in messages arrive from Telegram as well as WhatsApp.

## [0.61.1] - 2026-12-20

### Changed

- `mcp-example` and `docs-rag-mcp` log one `auth_off` line at start when `MCP_TOKEN` is not set. They start as before.

### Fixed

- A flow `subflow` or `loop` node with `language` now switches the voice when only the detected language matched. Before, a language that language ID had detected counted as already switched, so the voice stayed in the old language. The node now compares with the language the voice really runs in.
- A `speaker_gate_state` that arrives while `onAgentStart` is still running is no longer lost when `session_start` is repeated or the session restarts in that time. The gate state is now set when `session_start` arrives, like the language ID state, so `getSpeakerGate` and `ctx.speakerGate` in `onSessionStart` show the state the runner sent.

### Documentation

- README and JSDoc for `setLanguageId`, `getLanguageId` and `LanguageIdStateMessage` now say when the session state changes with a `clientId`, that the runner switches language ID on by itself only with `languageId.enabled` in the project settings, which cases answer `not_available`, the 20 s runner and 25 s agent timeouts, and that switching it on does not start automatic language switching.

## [0.61.0] - 2026-12-16

### Added

- `setLanguageId(sessionId, { enabled, clientId? })` switches language ID on or off for a live session, or for one client. It resolves `{ ok: true, enabled, loadMs }` or `{ ok: false, reason }` (`not_available`, `load_failed`, `timeout`, `invalid`, `session_ended`) and applies from the next utterance. `getLanguageId(sessionId)` returns `{ available, enabled? }`. `SessionContext.languageId` reports availability and the starting state. On runners that cannot switch language ID, `setLanguageId` resolves `not_available` without sending anything and `getLanguageId` returns `{ available: false }`.

## [0.60.0] - 2026-12-15

### Added

- Flow language switch on a voice session waits for the pools and says so. A `subflow` or `loop` node with `language` now prepares the target pools first; when that takes longer than 1.2 s the agent speaks one wait message in the language being left (`filler`, not interruptible; the project's `waitMessages` text, else the built-in text), and sends `setVoiceLanguage` only once the pools are ready. The whole wait is capped at `FLOW_LANGUAGE_SWITCH_TOTAL_MS` (25 s); past it the node raises `LANGUAGE_SWITCH_FAILED` and takes `onError`, and no switch request is sent that could land late. `waitMessageMode: "off"` turns the message off. A warm switch is silent. Logs: `language_switch_wait`.

### Notes

- A runner that sends no language-switch settings keeps the old path: `setVoiceLanguage` directly, no message, no cap.

## [0.59.0] - 2026-12-15

### Added

- Photos on WhatsApp. `MessageContext.media` is a new `MessageMedia` (`mimeType`, `bytes`, `data?`): for a photo (JPEG, PNG or WebP, up to 5 MB), `data` holds the bytes. `MessagingMessage.media.data` carries them over the protocol.
- Image input for the LLM adapters. `LlmMessage` user turns take `images: LlmImage[]`; the OpenAI-compatible, Anthropic and Gemini providers send them as `image_url`, `image` and `inlineData` parts. `toLlmImage` turns message media into an `LlmImage`. A request without images is unchanged.
- The flow `llm` node sees photos. The photo's text is its caption, or `[Photo]`. The newest 4 photos (10 MB in total) stay in memory for the open session; snapshots, traces and classifiers get the text only. `send: "message"` attaches the photo of the current turn. If the model refuses the request, the node repeats it once without the photo, adds `[This model cannot read the photo.]` to the message and logs `flow_image_input_rejected`.
- `FlowImage` and `FlowLlmCall.messages[].images` in `@voicethere/agent/flow`; `UserInputOptions.photo`.

### Notes

- An older agent version gets the caption only, with `type: "media"` and no `data`. Redeploy the agent to read photos.

## [0.58.0] - 2026-12-10

### Added

- Flow node `trigger_entry` (`{ id, name, next }` or `{ id, name, subflow }`): the entry for a turn that an automation's "Run flow" starts. `name` matches `^[a-z0-9][a-z0-9_-]{0,63}$` and is unique in the document. The node belongs in the main flow and runs on chat, WhatsApp and Telegram. With a `subflow`, the sub-flow's Return ends the conversation, as on a `channel_entry`. New validator code `FLOW_TRIGGER_ENTRY_DUPLICATE` and warning `FLOW_TRIGGER_ENTRY_UNREACHABLE` (the document serves no chat, WhatsApp or Telegram channel). The exported flow JSON schema covers the node.
- Trigger turns. A message that carries a `trigger` starts the flow at the named `trigger_entry` instead of continuing where it is parked: the sub-flow stack is cleared, flow variables are kept, and the built-ins `trigger.type`, `trigger.provider`, `trigger.automationId`, `trigger.text` and `trigger.entry` are set (readable in templates and conditions). An unknown entry ends the turn with `FLOW_TRIGGER_ENTRY_MISSING`, which `messaging_turn_done.error` reports. A message without `trigger` continues the parked flow as before.
- `MessagingMessage.trigger` (protocol) and `MessageContext.trigger` (`MessageTrigger`: `entry`, `type`, `provider`, `automationId`, `text`). A code agent's `onMessage` sees it on a trigger turn and decides what to do.
- `FlowSession.start(turn)`, `FlowSession.restore(snapshot, turn)` and `FlowSession.onTrigger(turn)` take a trigger turn; `CompiledFlow.triggerEntries` maps entry names to node indexes.

### Notes

- An older agent version ignores `trigger` and runs a normal turn. Redeploy the agent to use "Run flow".

## [0.57.0] - 2026-12-10

### Added

- `proposeContactLink(sessionId, { kind, value, reason })` proposes an identity (`external`, `whatsapp` or `telegram`) for the session's contact. It never links: the runner stores a pending suggestion the customer accepts or rejects. It uses the new IPC pair `contact_link_proposal` / `contact_link_proposal_ack` and carries no contact id. `value` is 1-256 and `reason` 1-500 characters after trimming; invalid input throws a `TypeError` (`validateContactLinkProposal`). `reason` is `no_contact`, `rate_limited` (5 per session, enforced by the runner), `invalid`, `unavailable`, `timeout` or `session_ended`; outside a runner it resolves `local_mock`.

## [0.56.1] - 2026-12-09

### Fixed

- `user_identified` with `contact: null` clears the session's contact (`ctx.contact` is undefined afterwards, also in `onUserIdentified`). An absent `contact` still keeps it.

## [0.56.0] - 2026-12-09

### Added

- `ctx.contact` (`{ id, displayName?, attributes, identities: [{ kind, value, verified }] }`) on the session start context, on client joins and on `onMessage`, when the project has a contact store and the runtime allows the agent to see it. It is absent otherwise. WhatsApp identity values are masked to the last 4 digits unless the project shares caller numbers. Also `getSessionContact(sessionId)`.
- `getContactHistory(sessionId, { limit?, maxTurns?, channels? })` returns earlier voice sessions and web, WhatsApp and Telegram conversations of the session's contact across the projects of its contact store, newest first, excluding the current session. It uses the new IPC pair `contact_history_request` / `contact_history_response` and carries no contact or store id. `reason` is `no_contact`, `disabled`, `unavailable`, `timeout` or `session_ended`; outside a runner it resolves `local_mock` like `getUserHistory`. `getUserHistory` is unchanged.
- `defineAgent({ contact: { profile?, history?, attributes? } })` declares the contact access your code needs. The runtime serves only the intersection with the project's settings: code narrows, never widens. Invalid values throw a `TypeError` (`validateContactAccess`). The declaration is sent as `contactAccess` on `session_start_ack`.
- `user_identified` may carry the identified user's `contact`; it updates `ctx.contact` for the rest of the session.

## [0.55.0] - 2026-12-09

### Added

- `requestCallPermission(sessionId, { body? })` (also `messaging.requestCallPermission`) asks a WhatsApp user for permission to call them. It sends a `messaging_send` with the new kind `call_permission_request` and throws `MSG_UNSUPPORTED_ON_CHANNEL` on other channels. The user's answer arrives later as an interactive reply on `onMessage`.
- Flow node `wa_call_permission` (WhatsApp only) with an optional templated `body` (at most 1024 characters). It sends the request and continues to `next`; `onError` takes the send failure.
- `ctx.whatsappCall.direction` (`"user_initiated"` or `"business_initiated"`) on the start context of a WhatsApp call. For both directions `from` is the WhatsApp user's number, masked as before. Any other value is dropped.

## [0.54.0] - 2026-12-09

### Added

- `ctx.whatsappCall` (`{ callId, from }`) on the session start context of a WhatsApp call. It is set on the start context only. `from` shows only the caller's last 4 digits unless the project turned on "Share the caller's number with your agent" (off by default). It is absent on other sessions, and `ctx.channel` is unchanged.
- Flow variables `session.provider` (`whatsapp` on a WhatsApp call, otherwise empty) and `session.caller_number` (the same `from` value, otherwise empty).

## [0.53.0] - 2026-12-08

### Added

- `dialClient(sessionId, { to, timeoutMs? })` calls a `+E.164` number and adds the callee to the session as a phone client. It resolves with `{ result, clientId?, reason? }`. Runners that cannot dial out answer `unsupported`, so it is safe to call against older runners.
- Flow node `dial` with `to`, `timeoutMs` and the branches `next`, `onBusy`, `onNoAnswer` and `onFailed`.
- `CallInfo.direction` can now be `"outbound"` for the call leg created by `dialClient`.
- `TelephonyControlMessage` gains `to` and `timeoutMs`, and `TelephonyControlAckMessage` gains `clientId` and `reason`, for the `dial` action. `TelephonyControlMessage.clientId` is optional because a dial has no client yet.
- Per-participant voice. `ClientInfo.voice` (`{ stt, tts }`, each `{ provider, model?, voice?, language? }`) comes from runners that set the new `clientVoiceAvailable` capability. `speak`, `announce` and `speakAndChat` take `clientId` and `audience` (`"all"` or `"target"`), `setVoiceLanguage` takes `clientId`, and `VoiceLanguageChangedContext` gains `clientId`, `stt` and `tts`. New helpers `getClientVoice`, `isClientVoiceAvailable` and `getVoiceLanguage(sessionId, clientId?)`, new types `VoiceSide` and `ClientVoice`, and the speak error codes `invalid_client`, `client_left`, `client_voice_unavailable` and `invalid_options`.
- Flow node `speak` gains `client` and `audience`. It speaks to the participant whose input the flow handles unless `client` names another, and `translations` follow that participant's language.
- Older runners stay safe: `clientId` on `speak` is dropped with one warning, a `"target"` speak is never sent (`unsupported`, `client_voice_unavailable`), and `setVoiceLanguage` with a `clientId` resolves `unsupported` without sending.

### Changed

- `disconnectClient(sessionId)` without a `clientId` throws (`invalid_client`) while more than one participant is connected. Pass the `clientId` to remove, or use the new `endSession(sessionId, { reason? })` to end the whole call. With several participants it sends one `disconnect_client` with `scope: "session"` (new optional field on `DisconnectClientMessage`), which requires a runner that supports session-scoped disconnect; an older runner rejects it and the call stays up. The flow `end` node and the LLM agent's fail-close use it.
- `getVoiceLanguage(sessionId)` follows a participant's language change only while that participant is the only one connected. Otherwise read `getVoiceLanguage(sessionId, clientId)`.

## [0.52.0] - 2026-12-08

### Added

- Template `telegram-voice-or-text`: a Telegram-only flow that offers a voice call with a `tg_call_button` ("Talk to us live" / "Call"), asks whether replies should be voice messages or text, stores the choice in `preferred_reply`, and answers questions with an LLM in that format.

## [0.51.0] - 2026-12-08

### Added

- Template `whatsapp-voice-or-text`: a WhatsApp-only flow that asks whether replies should be voice messages or text, stores the choice in `preferred_reply`, and answers questions with an LLM in that format. A voice reply that could not be made or uploaded is sent as text.

### Changed

- `SessionChannel` was widened to include `whatsapp` and `telegram` in 0.50.1, so an exhaustive `switch` over the old type needs the new cases.
- The messaging codes `MSG_VOICE_RATE_LIMITED`, `MSG_VOICE_KEY_INVALID`, `MSG_VOICE_TIMEOUT`, `MSG_VOICE_NOT_AVAILABLE` and `MSG_MEDIA_UPLOAD_FAILED` are reported as they are in flow error telemetry instead of `EXTERNAL`.

## [0.50.1] - 2026-12-08

### Added

- `session_start.transport` (`"webrtc" | "sip"`): how a voice session is carried. Runners send it on voice sessions; `channel` carries the messaging channel (`whatsapp` or `telegram`) only. An agent reads `channel: "sip"` from a 0.50.0 runner as `sip` too. Exported type: `SessionTransport`.

### Changed

- `ctx.channel` on a messaging session is now the real channel, `"whatsapp"` or `"telegram"`. 0.50.0 reported `"webrtc"` for messaging sessions. `SessionChannel` is now `"webrtc" | "sip" | "whatsapp" | "telegram"`. The flow variable `session.transport` stays `sip` or `webrtc` and is set on voice sessions only.

### Fixed

- A flow `recording` or `send_dtmf` node reached on a messaging channel takes its `onFailed` branch instead of calling the effect.

## [0.50.0] - 2026-12-08

### Added

- `ctx.channel` (`"webrtc" | "sip"`) and `ctx.call` (`callId`, `direction`, `from`, `to`, `diversion`, `assertedIdentity`, `headers`) on the session context for phone calls. `onClientJoin` and `onClientLeave` also receive `client` (`clientId`, `kind: "browser" | "phone"`, `call`). Exported types: `CallInfo`, `CallParty`, `ClientInfo`, `SessionChannel`. All additive; older runners send none of them and `channel` is then `"webrtc"`.
- Phone functions: `sendDtmf`, `holdClient`, `resumeClient`, and the handlers `onDtmf` and `onClientStateChange`. `disconnectClient` takes an optional `clientId`. They need a runner that sets `telephonyAvailable` on `session_start`; otherwise they return `"unsupported"` without sending anything. New IPC messages: `telephony_control` / `telephony_control_ack`, `dtmf`, `client_state_change`, `client_join`, `client_leave`. Further participants of a session reach `onClientJoin` / `onClientLeave` through the last two: `onClientJoin` now fires once per additional client.
- Flow nodes and variables for phone calls: `session.transport` (`sip` or `webrtc`), `call.from`, `call.to`, `call.callId` and `call.headers.<name>`; a `dtmf` option on `listen` (`maxDigits`, `terminator`, `timeoutMs`) that sets `last.source` and `last.digits` (keypad digits count only from the phone client that started the session, when there is one; `timeoutMs` is the pause between digits, default 5000; `maxDigits` default 1); new `recording` and `send_dtmf` nodes with `next` and `onFailed` branches. New validator code `FLOW_DTMF_DIGITS_INVALID`. In flow tests, `run.dtmf(digits)` and `run.sentDtmf`. The flow JSON schema covers the new nodes and option.
- `clientId` on `speech_event` messages, surfaced on the `onSpeechEvent`, `onUserSpeechFinal` and `onUserLanguage` payloads, so an agent with several participants knows who spoke. Optional; older runners send none and handlers see `undefined`.

## [0.49.1] - 2026-12-08

### Fixed

- Downloading a local speech model on a Linux system without `bzip2` failed with the generic `ARCHIVE_UNREADABLE: the archive could not be read`. It now fails with `BZIP2_MISSING: bzip2 is not installed; install it (e.g. apt-get install bzip2) and retry`, and the `model job failed` log line carries tar's stderr (trimmed to 2 KB). `agent mcp` prints `missing system tool: bzip2 (needed to unpack local speech models)` at startup on Linux when `bzip2` is not on PATH.

## [0.49.0] - 2026-12-08

### Added

- Flow nodes for messaging channels (WhatsApp and Telegram; every node takes `onError` with the send's `MessagingError` code in `lastError.code`, or `FLOW_NODE_UNSUPPORTED_ON_CHANNEL` on a channel that does not run it):
  - `msg_send_voice { text, voice?, next }` sends a voice message.
  - `msg_reply { text, mode, next }` answers with `match` (voice for voice), `text` or `voice`; `mode` can be a variable such as `{{preferred_reply}}`. Text mode also runs on chat; voice mode does not.
  - `msg_buttons { body, buttons: [{ id, title, next }], onOther, timeout?, onNoInput? }` and `msg_list { body, buttonText, sections: [{ title?, rows: [{ id, title, description?, next }] }], onOther, timeout?, onNoInput? }` send the message and wait. The button or row whose id the reply carries routes to its `next`; any other message goes to `onOther`. Lists run on WhatsApp only. The validator checks counts and lengths per channel, and a restored conversation resumes inside the waiting node.
  - `msg_media { url, mediaType: "image" | "document", caption?, next }` and `wa_template { name, language, parameters?, next }` (WhatsApp only).
  - The built-in variables `last.messageType`, `last.buttonId` and `last.wasVoice`, set from every inbound messaging message.
  - `FlowEffects` gains the optional `sendVoice`, `reply`, `sendButtons`, `sendList`, `sendMedia` and `sendTemplate`; `createFlowAgent` fills them from `messaging.*`.

## [0.48.0] - 2026-12-08

### Added

- `ctx.via` (code agents) and the flow variable `session.via` are filled for calls started from the Telegram Mini App (`telegram_miniapp`).

## [0.47.0] - 2026-12-08

### Added

- Telegram as a messaging channel. `MessageContext.channel` and flow channels accept `"telegram"`, and `MessageContext.user.telegramId` carries the sender. Button ids on Telegram are checked as at most 64 UTF-8 bytes (the `callback_data` limit); buttons are capped at 8 with 64-character titles (our own limits, Telegram documents none). `MSG_UNSUPPORTED_ON_CHANNEL` means the feature does not exist on the channel (lists and templates on Telegram, `sendCallButton` outside Telegram); `MSG_INVALID_MESSAGE` stays for limit and shape violations.
- `messaging.sendCallButton(sessionId, { text, label })` and the flow node `tg_call_button { text, buttonLabel, next }` send a message with a button that opens the call page. Both are Telegram-only.
- The built-in flow variable `session.via` (empty unless the session says how it started, for example `telegram_miniapp`).

## [0.46.3] - 2026-12-08

### Fixed

- Hanging up a local voice call (`voice_session_stop`, or the dashboard Hang up) no longer waits about 2 seconds for the agent process. The agent child closes its IPC channel once `session_end` is handled and exits on its own; the local MCP host sets `VOICETHERE_EXIT_AFTER_SESSION_END=1` for it. The SIGTERM after 2 seconds stays as a backstop for an agent that hangs in `onSessionEnd`. A child started without that variable (the cloud runner) behaves as before.

## [0.46.2] - 2026-12-08

### Fixed

- The shipped flow templates (`flow-agent`, `airline-support`) are at the current flow schema (version 2, with `channels`). A new flow project used to open in the editor with the "migrated" banner and an unsaved-changes prompt, because its `voicethere.flow.json` was still version 1. A test now fails when a template flow document is left on an older version.

## [0.46.1] - 2026-12-08

### Fixed

- The local MCP server (`npx @voicethere/agent mcp`) builds a project whose vendor SDK is not installed. A flow agent that imports `@voicethere/agent/llm/openai` (the `flow-agent` template, which runs on OpenRouter) used to fail every build with `Could not resolve "openai"` when only `@voicethere/agent` was installed, so tool names, chat and voice sessions all failed. The local build now leaves a missing optional SDK (`openai`, `@anthropic-ai/sdk`, `@google/genai`) out of the bundle, and the provider loads it when it is first used.
- Using a provider whose SDK is not installed throws `LlmProviderSdkMissingError` (an `LlmProviderError` with code `LLM_BAD_REQUEST` and `packageName`), with the install command in the message, for example `npm install openai@7.43.0`.
- `npx @voicethere/agent build`, `verify` and the hosted build still inline the SDK and still fail the build when it is missing, because a deployed bundle has no `node_modules`.
- A flow agent's spoken text now reaches the client as captions. Each `speak` node and each spoken sentence of an `llm` node sends `assistant_delta` (`turnId`, `text`, `spoken: true`) before its audio, and `assistant_done` (`turnId`, `text`, `spoken: true`, `status`) once the speaks of that caption have ended, which is the same shape an LLM agent sends. `@voicethere/client` shows it through `onAgentText`. Before, only LLM agents sent captions, so a flow agent's greeting and replies were heard but never shown.
- In a local voice call (`agent mcp`), client messages the agent sends before the browser joins (the greeting's caption) are held and delivered with the queued speech, in the order they were sent. Before, they were dropped.

### Added

- `agent mcp` prints one line at startup for each feature whose optional packages are missing: voice calls (`@node-webrtc-rust/*`) and the LLM provider SDK of each `@voicethere/agent/llm/<provider>` import in the agent entry, with the install command. The server starts either way.

## [0.46.0] - 2026-12-08

### Added

- `onMessage(ctx)` handler for messaging channels (WhatsApp). `ctx` carries `sessionId`, `conversationId`, `channel`, `messageId`, `type` (`text`, `audio`, `interactive`, `media`), `text`, `transcript`, `interactiveReplyId`, `media`, `receivedAt` and `user`. Messages of one session run one at a time, in order.
- Messaging runtime API: `messaging.sendText(...)`, `messaging.sendVoice(...)`, `messaging.sendTemplate(...)`, `messaging.sendButtons(...)`, `messaging.sendList(...)`, `messaging.sendMedia(...)` and `messaging.reply(sessionId, text, { mode: "match" | "text" | "voice" })`. Each resolves to `{ messageId }` and throws a `MessagingError` carrying a `code` when the send fails. Inputs are validated per channel (`CHANNEL_LIMITS`; WhatsApp: at most 3 buttons, title 20, id 256, body 1024 characters; lists: body 4096, at most 10 rows) and rejected with `MSG_INVALID_MESSAGE` before anything is sent. `sendTemplate` is WhatsApp only.
- `onMessage` counts as a verification callback for `verify`.
- Flows serve messaging channels. A top-level `channels` field lists the channels the `start` node serves (default `["voice", "chat"]`). A `channel_entry` node (`{ channel, next }` or `{ channel, subflow }`) gives one channel its own first node; a sub-flow entry's Return ends the conversation. New validator codes: `FLOW_CHANNEL_DUPLICATE`, `FLOW_NODE_UNSUPPORTED_ON_CHANNEL` (checked through entries, sub-flows and loops), and the warnings `FLOW_CHANNEL_UNSERVED`, `FLOW_ENTRY_SUBFLOW_EXIT` and `FLOW_LLM_SPEAK_UNSERVED_ON_CHANNEL` (an `llm` node with `speak: true` on a WhatsApp path).
- Messaging nodes `msg_send_text` and `msg_listen` (`saveAs`, ISO 8601 `timeout` up to 7 days, `onNoInput`). They run on WhatsApp and chat. `speak` and `listen` stay voice and chat nodes; on a WhatsApp path they are reported as `FLOW_NODE_UNSUPPORTED_ON_CHANNEL`. An `end` node's text is sent as a message on WhatsApp.
- A flow session on a messaging channel is saved after each message and resumed from that state on the next one, including inside sub-flows. When a republished flow no longer has the saved node, the session restarts at the channel's entry and `last.resetReason` is `flow_changed`.

### Changed

- The flow schema version is now 2. Version 1 files still load: they migrate to `channels: ["voice", "chat"]` (`npx @voicethere/agent flow migrate --write` rewrites the file).
- An agent without `onMessage`, or a flow that serves neither a WhatsApp entry nor `whatsapp` in `channels`, answers a WhatsApp message with `FLOW_CHANNEL_UNSERVED`.

## [0.45.1] - 2026-12-07

### Security

- `readBundleToolNames` runs the bundle without network access: the child no longer gets `--allow-net`.

## [0.45.0] - 2026-12-07

### Added

- `readBundleToolNames(bundlePath, opts?)` in `@voicethere/agent/build`: loads a built bundle in the sandboxed child of the local MCP server and returns the names of its custom tools, or `{ names: null, reason }` with `reason` one of `timeout`, `load_failed` or `no_tools`. The child is killed on timeout; a failed read logs one line with `waitedMs`.

### Changed

- The tool-name loader core behind `tools_list_custom` moved to a shared module; its behaviour is unchanged.

## [0.44.0] - 2026-12-07

### Added

- `npx @voicethere/agent mcp [dir]`: a local MCP server for a project. It speaks stdio for coding tools and, with `--http`, serves the dashboard on `127.0.0.1` only. HTTP clients pair with an 8-digit terminal code plus a signed grant from the dashboard, and each session is bound to the dashboard's Origin and the project.
- Tools for files (`project_*`), flows (`flow_load`, `flow_validate`, `flow_save`, `flow_run_tests`, `flow_sim_*`, `tools_list_custom`), text chat (`chat_*`), settings and write-only secrets (`settings_*`, `secrets_*`) and models (`models_*`). File, flow and settings writes carry an `expectedRevision` and fail with `CONFLICT` when stale.
- `voicethere.project.json` for voice, environment and secret names, with the schema at `@voicethere/agent/project/schema.json`. Secret values go to a git-ignored file under `.voicethere/` and are never returned by a tool.
- Model manager: pinned sherpa STT, TTS and language ID models download with checksums and a safe extract into `--models-dir` (or `VOICETHERE_MODELS_DIR`).
- Local voice: `voice_config_get`, `voice_session_start` and `voice_session_stop` run the project agent with local speech behind the paired HTTP session. Errors: `VOICE_HTTP_ONLY`, `VOICE_DEPS_MISSING`, `VOICE_NOT_READY`. `azure` and `aws` are not supported locally yet.

### Changed

- `@modelcontextprotocol/sdk` moved from a peer dependency to a dependency, and `zod` 4.6.7 is a new dependency.
- `@node-webrtc-rust/helpers`, `@node-webrtc-rust/signaling` and `@node-webrtc-rust/voice-catalog` (0.23.5 or newer) are optional peer dependencies, needed only for local voice.

## [0.43.2] - 2026-12-07

### Changed

- Published through npm trusted publishing; releases carry a provenance attestation.

## [0.43.1] - 2026-12-06

### Fixed

- `airline-support` template: its CI workflow now lands at `.github/workflows/flow-tests.yml` in new projects. The dashboard and CLI project loaders returned the package path (`airline-support/.github/workflows/flow-tests.yml`), a nested workflow GitHub never runs. Registry entries can now map a package path to a project path (`projectPaths`), and every loader applies it.

## [0.43.0] - 2026-12-06

### Added

- Flow `tool` node: calls a custom tool (`defineTool`) by name with no LLM, parses its JSON result and saves it with `map` (variable to JSON Pointer, as on `http`) and `saveAs`. `args` accept templates. Failures take `onError` with `TOOL_TIMEOUT` (slower than `timeoutMs`), `TOOL_FAILED` (the tool threw, reported an error, or no custom tool has that name) or `TOOL_ERROR` (the call could not be made at all). A `map` pointer that does not resolve sets its variable to `null`. New validator codes `FLOW_TOOL_NODE_UNKNOWN` (when the tool list is given), `FLOW_MAP_POINTER` and `FLOW_MCP_SOURCE_RESERVED` (an MCP source can no longer be named `custom`). Mock cases take a `tool` answer shaped like `mcp`, `flow mock generate` and `flow run --record` handle `tool` nodes, and the tests-file runner supports them.

### Changed

- `airline-support` template: the baggage, rebooking and refund lookups are `tool` nodes followed by a `decision` on `found` and a result field, and every answer is a fixed text with a Spanish translation. The demo tools return codes and fields (`status` is `loaded` or `at_checkin`, `current` and `alternatives` are objects) instead of English sentences. Seven new test scenarios; the existing ones keep their names.

## [0.42.0] - 2026-12-06

### Added

- Flow sub-flows can run in another language. `language` on a `subflow` or `loop` node (an ISO 639-1 code or one `{{variable}}`) switches the session language for the call and restores it on exit or after an error. `translations` on `speak` and `end` nodes pick the text by session language, and the top-level `language` sets the flow's base language. `session.language` is a root variable, `llm` nodes with `speak: true` reply in it, and a failed switch raises `LANGUAGE_SWITCH_FAILED`. New validator codes `FLOW_LANGUAGE_INVALID`, `FLOW_TRANSLATION_EMPTY` and `FLOW_BASE_LANGUAGE_MISSING`. A mock case `{ name, languageFails: true }` on a call node makes the switch fail.
- `expect.languages` in `voicethere.flow.tests.json`: the ordered list of successful language switches of a turn or of the whole run, restores included. A mismatch lists expected and actual.
- `airline-support` template: a bilingual (English and Spanish) airline support desk built from sub-flows, with local tools over an in-memory sample (`lookup_booking`, `bag_status`, `rebook_options`, `refund_eligibility`), mock answers, eight test scenarios, a Jest test file and its own GitHub Actions workflow.

## [0.41.0] - 2026-12-04

### Added

- `@voicethere/agent/flow/testing`: `createFlowTestRun` runs a flow through the real engine on text, with mock cases, inline overrides, a virtual clock and `silence()` for the listen no-input path. A run exposes `replies`, `path`, `vars`, `ended`, `errors` and `trace`.
- `@voicethere/agent/flow/testing/node`: `loadFlowFiles()` and `realHttp({ only, baseUrl })`, which lets chosen `http` nodes call out for real, to a local server (exact-origin `baseUrl` rewrite) or through the global `fetch` so nock and msw can answer. A real call is bounded by the node's `timeoutMs` (default 5 seconds).
- `@voicethere/agent/flow/testing/jest`: matchers `toHaveVisited`, `toHaveSaid`, `toHaveEndedWith`, `toHaveHandledError`, `toHaveUnhandledError` and `toHaveVar`, for Jest and Vitest.
- `npx @voicethere/agent flow test`: runs the scenarios in `voicethere.flow.tests.json` (schema at `@voicethere/agent/flow/tests-schema.json`) with `--file`, `--flow`, `--mocks`, `--filter` and `--reporter text|junit`. Exit code 0 when all pass, 1 on a failure or when `--filter` matches nothing, 2 for an unusable tests file.
- `flow-agent` template: an invoice `lookup` http node, a Jest test file with mock, own-server (supertest) and nock examples, a `voicethere.flow.tests.json`, and a GitHub Actions workflow at the project root `.github/workflows/flow-tests.yml` that needs no secret. The README starts with how to run the tests in CI.

### Changed

- Template registry entries can set `devDependencies` (exact pins) and `scripts`. `buildCustomerPackageJson` writes them into the customer `package.json`; a fixed script (`build`, `verify`, `upload`, ...) wins over a template script with the same name, and runtime `dependencies` are unchanged. Only `flow-agent` sets them: the Jest dev dependencies and `npm test`.
- `flow-agent` template: the billing path now calls `https://api.example.com/invoices/latest` through a `lookup` node before the reply, with mock cases `found` and `missing`, and the reply names the invoice status.

## [0.40.0] - 2026-12-04

### Added

- Flow agents report each node error to the runner as a typed `flow_error` message (node id, sub-flow name, error code, handled or not; no message text or values), and their `session_start_ack` carries `flow: true`. An error taken by a node's own `onError` or by a calling node's `onError` is handled. An error that reaches the flow-wide or sub-flow `onError`, `errorSubflow` or ends the call with `flow_error` is unhandled. An effect failure (`FLOW_EFFECT_ERROR`, call ends `error`) and the step limit (`FLOW_STEP_LIMIT`, call ends `step_limit`) each count as one unhandled error. Engine error codes only (`HTTP_<status>` included); anything else is reported as `EXTERNAL`. The message is not an agent log line, so the agent-log level does not drop it. New `FlowEffects.flowError` hook.

## [0.39.0] - 2026-12-04

### Added

- Flow sub-flows: a top-level `subflows` map of named node groups, called with the new `subflow` node and left with the new `exit` node. An isolated sub-flow has `inputs`, local `variables` and `outputs`. A sub-flow with `shareVariables: true` runs in the caller's variables. Isolated frames see only the root prefixes `last.`, `session.` and `lastError.`.
- Flow `loop` node: runs a sub-flow `times` times (1 to 100, `FLOW_LOOP_MAX`, or a number variable), with an optional `until` rule group and `loop.index` / `loop.count` inside the pass. A count of 0 or less, or above 100, is capped at run time and reported as `FLOW_LOOP_CAPPED` in the trace.
- Flow `errorSubflow`: a sub-flow that runs when an error reaches the top without a handler. It sees `lastError.code` and `lastError.node` and must finish with an `end` node.
- Error propagation: a failing node uses its own `onError`, then the sub-flow's `onError`, then the calling node's `onError` one level up at a time, then the flow-wide `onError`, then `errorSubflow`, then ends the call with `flow_error`.
- Traces and mock keys name sub-flow nodes `<sub-flow>/<node id>`, and trace events carry `flow` with the sub-flow name.
- Validation codes: `FLOW_SUBFLOW_UNKNOWN`, `FLOW_SUBFLOW_CYCLE`, `FLOW_SUBFLOW_UNUSED`, `FLOW_SUBFLOW_INPUT_UNKNOWN`, `FLOW_SUBFLOW_INPUT_MISSING`, `FLOW_SUBFLOW_OUTPUT_UNKNOWN`, `FLOW_SUBFLOW_SHARED_FIELDS`, `FLOW_SUBFLOW_SHARED_CALLER`, `FLOW_SUBFLOW_ID_CLASH`, `FLOW_EXIT_IN_MAIN`, `FLOW_LOOP_TIMES`, `FLOW_LOOP_VAR_OUTSIDE_LOOP`, `FLOW_ERROR_SUBFLOW_EXIT`, `FLOW_ERROR_SUBFLOW_INPUTS`, `FLOW_ERROR_UNHANDLED` and `FLOW_VARIABLE_RESERVED`.

### Changed

- A main-flow node with an error path is valid with a flow-wide `onError` or an `errorSubflow` instead of its own `onError`. Flows without `subflows` behave as before. The flow schema stays at version 1, and an older agent rejects a flow that uses `subflows` when it validates it.

## [0.38.1] - 2026-11-27

### Fixed

- Flow validation rejects a `decision` branch with the id `default` (`FLOW_RESERVED_BRANCH_ID`), because the trace edge `default` means the default path.

## [0.38.0] - 2026-11-27

### Added

- Flow `decision` node: ordered branches, the first branch whose rules match is taken, otherwise `default`. Up to 16 branches per node. The trace edge is the branch id or `default`.
- Flow rule operator `matches` (regular expression, optional `flags: "i"`), with validation code `FLOW_INVALID_REGEX`.
- Flow-wide `onError` target for nodes without their own, and validation code `FLOW_MISSING_ERROR_TARGET`.

### Changed

- `onError` on `route`, `http`, `mcp` and `llm` nodes is optional when the flow sets a flow-wide `onError`.

## [0.37.1] - 2026-11-25

### Fixed

- MCP tool sources: a tool call that fails because the connection dropped (for example `fetch failed` on a reused socket) is sent once more on the reconnected client when the server marks the tool `readOnlyHint` or `idempotentHint`, within the call's remaining timeout. Other tools still return `unavailable` after one attempt, and a tool's own error result is never retried. The `mcp source connection lost` log line now carries the error cause class and code (`cause`, `causeCode`).

## [0.37.0] - 2026-11-20

### Breaking

- game-sync and redis-sync wire format is now quantized int16 with a 4-byte header; game-sync broadcasts at 30 Hz. A client that reads the old Float32 snapshots must switch to the new frames. game-sync sends `u8 format (2) · u8 version (1) · u16le objectCount` and 18 B per live object (a full 25-object frame is 454 B instead of 900 B). redis-sync sends `u8 kind (1 keyframe, 2 delta) · u8 version (1) · u16le slotCount` and 6 B per slot, as a delta of changed slots with a keyframe on join and every second. The Redis world key of redis-sync is now `e2e:redis-sync:world:v2`.

- `@voicethere/agent/templates/redis-sync/world-layout`: the world is 128 int16 slots of 6 B (`SLOT_BYTES`, `slotOffset`, `encodeKeyframeInto`, `encodeDeltaInto`, `decodeFrame`, `applyFrameToWorld`). Removed: `PEER_STRIDE`, `WORLD_FLOAT_COUNT`, `PEER_SLOT_BYTE_LENGTH`, `PEER_FIELD_INDEX`, `PEER_FIELD_X`, `PEER_FIELD_Y`, `PEER_FIELD_ACTIVE`, `LUA_PATCH_PEER_SLOT`, `peerSlotOffset`, `decodeWorldBuffer`, `worldBufferToArrayBuffer`. `createEmptyWorldBuffer`, `clearPeerSlot`, `readPeerSlot` and `normalizeWorldBuffer` now use `Uint8Array` instead of `Float32Array`, and `normalizeWorldBuffer` requires `dest`.

### Added

- Exports for the shared quantizer and frame layouts: `@voicethere/agent/templates/redis-sync/quantize`, `@voicethere/agent/templates/game-sync/quantize`, `@voicethere/agent/templates/game-sync/world-layout` and `@voicethere/agent/templates/game-sync/sim`.
- `@voicethere/agent/templates/redis-sync/quantized-frames.vectors.json`: encoded frames and their decoded values for both templates, so a client decoder can be tested against the same bytes.

### Changed

- world-sync and world-sync-binary coalesce poses: a pose only marks the world dirty and a 30 Hz tick sends one shared snapshot when dirty, so a session receives at most 30 frames/s however many peers send poses. Join and leave still broadcast at once.
- redis-sync writes a position with one 6 B `SETRANGE` instead of a Lua patch, and reuses its buffers between ticks.
- The binary send path is covered by a test that mutates a buffer after the send, to keep the copy-on-send behavior the reused buffers rely on.

### Fixed

- game-sync with Redis: world writes are conditional on the sim lock token, so a pod whose lock expired can no longer overwrite a newer world.
- game-sync with Redis: the world carries its own sim time, so several pods no longer step the same interval twice (double-step).
- game-sync answers `register_nack` / `unregister_nack` with `reason: "busy"` when the lock was lost twice in a row, instead of writing without it.
- game-sync velocity range is 1024 px/s; a larger component is clamped and counted.

## [0.36.1] - 2026-11-17

### Added

- `RUNNER_LANGUAGE_SWITCH_EVENTS`: the speech event types the runner sends only when the project uses language switching (`voice_language_switching`, `voice_language_changed`, `voice_language_switch_failed`, `user_speech_final_held`, `user_speech_final_released`, `stt_hold_started`, `stt_hold_ended`).

### Changed

- README: the speech event table for `agent_speak_failed` now says `reason` holds why a speak failed (it said `error`), `speaker_gate_ready` is described as the speaker model finishing loading, and a second table lists the language-switch events, which 0.36.0 had dropped.
- The starter template and `examples/agent.ts` print `reason` in their event log lines when it is set, and no longer keep unused per-peer state.

## [0.36.0] - 2026-11-17

### Added

- `AgentInterruptedMessage.cutPlayedChars`: the number of code points of the cut speak's played part, counted by the speak controller. It covers only the speak that was playing when the caller cut in, not earlier speaks of the same turn, so a reply with repeated words ("yes yes no") no longer has to be matched back by text.
- `RUNNER_FORWARDED_SPEECH_EVENTS`: the speech event types the cloud runner delivers to an agent, exported from the package root.

### Changed

- The README table of speech events now lists only the types the runner delivers: `user_speech_final`, `user_speech_ignored`, `user_utterance_split`, `user_language`, `agent_speaking_start`, `agent_speaking_end`, `tts_wait`, `agent_speak_failed`, `tts_phrase_cache_hit`, `speaker_gate_ready` and `barge_in`. Partial transcripts, VAD and speaking state, `stt_stream_*`, `user_stt_*` and `error` are not delivered in cloud. The starter template and `examples/agent.ts` no longer branch on them.
- `barge_in` reaches the agent once the runner forwards it. The runner does not send it for the cut it makes itself when it handles a `speak_cancel`.

## [0.35.4] - 2026-11-16

### Changed

- Docs for `onUserUtteranceSplit` and `UserUtteranceSplitEvent`: `from` and `to` can be either `caller` or `other`. With `splitOnSpeakerChange` on, the runner now also cuts an utterance where a bystander's speech runs straight into the caller's, not only the other way round. It does so only when an earlier part of the utterance scored clearly below the caller (under 0.20 on the speaker score); otherwise the utterance is treated as the caller's, as before. The split event and the handler context have the same fields as before, so no code change is needed. The behavior applies once the platform runs the updated runtime.

### Fixed

- Templates `llm-store-support` and `llm-language-tutor`: the prompts now name two instructions the model was skipping. The store assistant says exactly the price the price tool returned. The tutor, when the search finds nothing, suggests a lesson topic instead of explaining an idiom it did not look up.

## [0.35.3] - 2026-11-15

### Fixed

- Template `llm-language-switch`: a typed chat message could still be answered in the wrong language, for example a Spanish question after English and German turns got an English reply. The agent now guesses the language of the typed message from common words and characters (English, German, Spanish or French) and adds a note that names it, such as "The caller typed this message in Spanish (es). Reply only in Spanish." When the text is too short or mixed to tell, it adds the general note as before. The note is added to a copy of the message, is not stored in the history, and never changes the voice language.

### Changed

- Template `llm-language-switch` uses `anthropic/claude-haiku-5.5` on OpenRouter instead of `amazon/nova-micro-v1`, which followed the language instruction less reliably. The API key secret is unchanged. Projects created from the template earlier keep their own `voicethere.llm.json`.

## [0.35.2] - 2026-11-10

### Fixed

- Template `llm-language-switch`: a typed chat message after the caller switched the voice language was answered in the voice language (a Spanish message got a German reply), because the model followed the German history. The agent now adds a one-line note to a copy of the chat message, asking for a reply in the language the message is written in. The note is not stored in the history, and voice turns are unchanged.

## [0.35.1] - 2026-11-10

### Fixed

- Template `llm-language-switch`: the reply to the utterance that switched the language came in the old language. The runner replays that utterance through the new speech-to-text first and sends `voice_language_changed` only after the replay, so the LLM call for the replay started while the agent still told the model the old language ("Reply only in English"). A replayed final is now answered in the language detected for it (the last supported `user_language`), and any other final in the committed language. The client's `{ type: "language" }` message still follows the commit only. An unsupported detection and typed chat behave as before.

## [0.35.0] - 2026-11-10

### Added

- `failedReplies` in `voicethere.llm.json`: `{ "closeAfter": 1..20, "message": "…" }` ends the call after that many failed replies in a row. The agent speaks and chats `message` (default "Sorry, I can't answer right now. Please try again later.") instead of `fallbackText` on the closing reply, waits for the speech for at most 15 seconds, then disconnects the caller with the reason `llm_failed_replies`. A completed reply resets the count. Off when absent.
- `vendorConfig` in `voicethere.llm.json`: a plain JSON object (up to 8 KB) merged into the provider request next to the fields the agent sets. OpenAI, OpenRouter and Anthropic send the keys as given; Gemini takes `GenerateContentConfig` keys. Keys the agent sets itself (model, messages, system, tools, tool choice, stream, max tokens, temperature) are rejected at load time with the key named.

## [0.34.0] - 2026-11-10

### Added

- New template `llm-language-switch`: a travel-help assistant built on `llm-agent` that follows a mid-call language switch. The runner (project auto-switch with VoiceThere speech on both sides) detects the language, swaps speech-to-text and the voice, and replays the utterance. The agent never calls `setVoiceLanguage`: it appends one line naming the committed language to the last caller message on every LLM call, and sends `{ type: "language", language }` to the client when the switch commits and `{ type: "language_detected", language, supported }` for every detection. A detected language outside `SUPPORTED_LANGUAGES` (en, de, es, fr) is not switched to: the agent skips the LLM for that utterance and says, in the current language, which language it heard and which ones it speaks. The model is `amazon/nova-micro-v1` on OpenRouter (answered 10 of 10 sample prompts in the requested language).

## [0.33.2] - 2026-11-10

### Fixed

- A new caller message could land straight after a tool result in the conversation history, and Amazon Nova (through OpenRouter) fails such a request mid-stream with 424 "Model produced invalid sequence as part of ToolUse", so the caller heard "Sorry, something went wrong". This happened when a chat message arrived before the answer after a tool call played, when a turn was cancelled or failed between the tool result and its answer, or when a cancelled turn wrote its tool result late. History now keeps an answer that follows a tool result, closes the previous turn when the next caller message arrives (an unanswered tool round is removed, and a spoken preamble before the tool call stays as plain text), and drops writes to a closed turn, logging `history late write dropped` with the turn id, kind and count only.
- The `llm turn failed` agent log row now carries safe error metadata: the HTTP `status`, the provider's `error.code` as `vendorCode`, and `stream: true` when the error arrived inside a streamed response. The provider's error message is still never logged.

## [0.33.1] - 2026-11-10

### Fixed

- The example MCP service image crashed on start: `server.ts` used a TypeScript parameter property, which Node's strip-only type stripping rejects (`ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`). The image is now covered by a boot test and an `erasableSyntaxOnly` typecheck.

## [0.33.0] - 2026-11-10

### Added

- `llm-store-support` template: a phone support assistant for a sample outdoor store. It answers shipping, returns, warranty, sizing and store questions from Markdown files in `knowledge/` (Redis) and looks up every price with `get_product_price` on a project service. It runs on `amazon/nova-micro-v1` with `toolChoice: "required-first-round"`.
- `mcp-example-service` image: new tools `list_products` and `get_product_price` over a sample eight-product catalog (sample data, not real prices). `get_plan_price` and `get_server_time` are unchanged.

## [0.32.0] - 2026-11-09

### Added

- `bargeIn.typedMessages` in `voicethere.llm.json` (default `true`): set it to `false` to let the agent finish its earlier speech when a typed message arrives.

## [0.31.2] - 2026-11-09

### Fixed

- createLlmAgent: a typed chat message now cuts off the agent's earlier speech that is still queued or playing, the same way caller speech does (speech sent with `interruptible: false` keeps playing), so the new reply no longer waits behind the old one.

## [0.31.1] - 2026-11-09

### Fixed

- llm-board: renaming or rewording a note now changes that note with update_note instead of adding a second one. The prompt and the add_note and update_note descriptions say which tool does what, and the template uses anthropic/claude-haiku-5.5 on OpenRouter (same AGENT_OPENROUTER_API_KEY secret).

## [0.31.0] - 2026-11-09

### Added

- `onUserSpeechFinal` contexts carry `reason` when the runner ended the utterance at a speaker change: `speaker_split`, or `speaker_split_redecode_timeout` when re-decoding the first part timed out. Any other value is not passed on.
- New handler `onUserUtteranceSplit({ sessionId, fromUtteranceId, toUtteranceId, splitAtMs, from, to })`, called when the runner splits one utterance in two because the speaker changed from the caller to someone else without a pause. Events without both ids are ignored. New types `UserUtteranceSplitEvent`, `UserUtteranceSplitContext` and `UserSpeechFinalReason`.

### Fixed

- llm-language-tutor: the tutor looks up an idiom before it answers, instead of guessing first.

## [0.30.0] - 2026-11-08

### Added

- New template `llm-language-tutor`: an English practice partner built on `llm-agent`, with `knowledge.store: "redis"` over `knowledge/lessons.md`.
- New template `llm-board`: a shared sticky-note board over the data channel with an LLM facilitator. Clients add, move and remove notes with `note.add`, `note.update`, `note.remove`, `board.join` and `board.sync`; the model reads and edits the board with `list_notes`, `add_note` and `update_note`. Boards are scoped to rooms: a session has a private board until it sends `board.join` with a room id (`a-z`, `0-9`, `-`, 6 to 40 characters). Sessions in the same room share one board, which is deleted when the last of them ends.

## [0.29.2] - 2026-11-06

### Fixed

- `chat_reply` now carries the `turnId` of its turn. Typed LLM turns send the same `turnId` as the `assistant_done` before it, and flow replies send the flow turn's `turnId` (the one stored with the reply). A client can pair a reply with its turn by id instead of by arrival order. Messages without a turn keep sending no `turnId`.

## [0.29.3] - 2026-11-06

### Added

- The runner can send `speaker_gate_state` when a speaker model fails to load and the gate falls back to `disabled`. `getSpeakerGate(sessionId)` then returns the mode in effect (`disabled`), not the last requested one. A state that arrives before `session_start` is applied once when the session starts.
- `setSpeakerGate` and `resetSpeakerEnrollment` resolve `{ ok: false, reason: "session_ended" }` as soon as the session ends, instead of waiting for the 10 second `timeout`.

### Changed

- The `speaker-gate` template's final log line carries `utteranceId` and, when the runner sets it, `reason` (the speaker unknown reason), before `text`.

### Fixed

- `templates/README.md` no longer names a private repository, and a test fails if one comes back.

## [0.29.1] - 2026-11-06

### Fixed

- The greeting's `assistant_done` is now sent as soon as the greeting text is complete, before the audio plays, like every other spoken turn. It used to arrive after playback, so it could come after the `assistant_done` of a turn the caller started during the greeting. It always carries `status: "completed"`; a caller cutting the greeting off is reported as `barge_in` / `agent_interrupted`, as for a reply.

## [0.29.0] - 2026-11-06

### Added

- `setSpeakerGate(sessionId, { mode?, bargeIn? })`, `resetSpeakerEnrollment(sessionId)` and `getSpeakerGate(sessionId)` control the caller speaker gate of a live session. Modes are `disabled`, `auto` and `manual`; the barge-in policy is `caller_only` or `anyone`. The change applies from the next utterance and the enrolled caller is kept. Both calls resolve `{ ok: false, reason: "not_available" }` on runners or nodes without a speaker gate. `SessionContext.speakerGate` reports availability and the starting mode.
- `onUserSpeechFinal` contexts carry `speaker` (`caller`, `other`, `unknown`), `speakerUnknownReason`, `speakerCheckWindows` and `speakerRechecked` when the runner sends them (`manual` mode).
- `onUserSpeechIgnored({ sessionId, utteranceId, reason })` fires when the gate in `auto` mode drops a bystander's utterance. It carries no text.
- Template `speaker-gate`: shows the three modes with chat commands (`speaker-gate:auto|manual|disabled|reset`) and spoken switches.

## [0.28.1] - 2026-11-04

### Fixed

- `wrapRecording` no longer records a call the flow session cancelled (`stop()`) as a `*_TIMEOUT` case. A caller that flushed the recorder after the cancelled call settled got a timeout case that replay could pick. Timeouts are still recorded. `flow run --record` was not affected.

## [0.28.0] - 2026-11-04

### Added

- `FlowEffects.beforeNode(nodeId)`: an optional hook the flow interpreter awaits before it enters each node, so a step debugger can pause a run for real. Absent means no await; a rejection ends the session like any effect failure.
- `recordReply(sessionId, text, {turnId})` records a text-only reply on runners that advertise `chatReplyRecordAvailable`. It returns `false` and sends nothing otherwise.

### Changed

- Flow chat replies are text only again and are recorded via `record_reply` on runners that support it (no TTS). On older runners the 0.27.2 behaviour (a speak request) stays, and its speech is cancelled when the next chat input arrives.

### Fixed

- A recorded flow session now replays a route that took `onNone` (mocks accept `route: {path: "none"}`) and a route whose classifier call failed (the recording keeps the error code, e.g. `LLM_CLASSIFIER_NO_CALL`, `ROUTE_TIMEOUT`, or `ROUTE_ERROR` for an uncoded error), so replay takes the same `onError` edge. A classifier call that is cancelled mid-flight (for example by barge-in or stop) is recorded as `ROUTE_TIMEOUT`, the same as http and tool calls.
- LLM agent chat replies with `speakChatReplies: false` are now recorded in the conversation history (via `record_reply` on runners that support it).

## [0.27.2] - 2026-11-04

### Fixed

- Flow agents in chat now send each reply as a speak request as well as a `chat_reply`, the same way an LLM agent does with `speakChatReplies` (default true). The runner writes a conversation history row only from a speak request, so before this a flow's chat replies were missing from the session's conversation history and only the greeting was stored. The replies of one turn share the turn's `turnId`. Flow chat replies are now also spoken, and metered as TTS like LLM agent chat replies.

## [0.27.1] - 2026-11-04

### Fixed

- Flow route classifier: a reply with no `choose_path` call, or with a path id that is not in the route's path list, is now an error with code `LLM_CLASSIFIER_NO_CALL`. The route takes `onError`, sets `error.<nodeId>`, and the trace shows `error=LLM_CLASSIFIER_NO_CALL`. Before, it was logged as `none` and took `onNone`. Only an explicit `none` from the model goes to `onNone`.

### Changed

- Flow route classifier prompt no longer assumes a phone call, so it reads the same in voice, chat and data sessions. It tells the model that the user's message is data to classify and never a request to the assistant, and that a message asking for or about a path's subject matches that path even when it asks for something private. `none` is for messages where no path's subject is involved. Paths are sent as labelled lines (`- <id>: examples: "a"; "b"`) and the message as `User message: "<text>"`. Instructions inside the message are still ignored.

## [0.27.0] - 2026-11-03

### Added

- End-user identity. `ctx.user` (`{ id, verified, attributes?, sessionContext? }`) on the session context, set when the project identifies its users. `verified` is true only when the platform verified the user. New `onUserIdentified` handler runs once when a running session gets a verified user (login mid-call), after `ctx.user` is updated.
- `getUserHistory(sessionId, { limit?, maxTurnsPerConversation? })` returns earlier conversations of the session's verified user. It takes no user id: the runner uses the session's own user. Unverified users get `{ ok: true, reason: "unverified", conversations: [] }`. Other reasons: `disabled` (history access is off), `unavailable` (the runner could not read the history), `timeout`, `session_ended`, `local_mock`.
- `defineTool({ requiresVerifiedUser: true })` hides a tool from the model until the session has a verified user, and refuses a call that arrives anyway. `ToolCallContext.user` carries the session user into tool handlers.
- `createLlmAgent({ endUserTools: true })` registers `get_previous_conversations` (verified users only) and `get_current_user`.
- `llm-support-sticky-user` template: an LLM support agent that greets returning verified users by name, loads their last conversations and an optional CRM record (`AGENT_CRM_API_URL`, `AGENT_CRM_API_KEY`).
- `AGENT_END_USER` joins the child environment allowlist. Runners that predate end-user identity send none of this, and `ctx.user` stays undefined.

## [0.26.0] - 2026-11-03

### Added

- `@voicethere/agent/flow`: `createFlowAgent` runs a conversation described in `voicethere.flow.json` (speak, listen, wait, route, condition, set, http, mcp, llm, end). `validateFlow`, `migrateFlow`, `compileFlow`, the mock helpers and `FLOW_JSON_SCHEMA` come from the same module, and `@voicethere/agent/flow/core` is the browser-safe part. The schema is also published as `@voicethere/agent/flow/schema.json`.
- `flow-agent` template ("Conversation flow"): a greeting, a route between billing and support, and an LLM answer, with mock answers for local runs.
- `npx @voicethere/agent flow validate|migrate|mock generate|run`. `flow run` is a text REPL over the real interpreter: real HTTP, MCP and LLM calls by default, `--mock [case]` for no key and no network, `--record` to save the real answers (redacted) as mock cases, `--trace out.json`, `--step` and `--values`. Mock cases for `mcp`, `llm` and `route` nodes can be error cases (`{ "error": "MCP_TIMEOUT" }`) that drive the node's `onError`; a recording marks a result that arrived after its timeout this way.
- `LlmRequest.toolChoice` accepts `{ name }` and forces one tool call in the OpenAI, OpenRouter, Anthropic and Gemini adapters.
- `LLM_PROVIDERS[*].cheapModel`: the model id used to prefill route classifiers.

## [0.25.0] - 2026-11-02

### Added

- `assistant_filler`: each filler the LLM agent speaks is also sent to the client once as `{ type: "assistant_filler", turnId, text }`, through the same client-message path as `assistant_delta`. Fillers stay out of `assistant_delta`, `assistant_done`, `chat_reply` and the model's conversation history. A filler that is not spoken sends nothing. Clients that do not know the message ignore it.
- `SpeakOptions` and the `speak` message gain `kind?: "filler"` and `fillerKind?: "thinking" | "toolCall" | "toolWait"`. The LLM agent sets them for fillers only; replies carry neither. Runners that predate the options ignore them.

## [0.24.0] - 2026-11-02

### Fixed

- Bare domains in a reply (`example.com/path`) are sent as https links like full URLs; the host stays in the spoken text and the path is removed from it. Only a closed list of top-level domains counts (`com`, `org`, `net`, `dev`, `io`, `ai`, `app`, `co`, `cloud`, `eu`, `de`, `uk`, `us`), so names such as `Node.js`, `package.json` and `README.md` stay text. With `links.requireToolSource`, a bare domain is offered only when a tool result contains its `https://` URL or the text as written.

## [0.23.2] - 2026-11-01

### Fixed

- `console.*` lines are now attributed to the session whose handler produced them (including timers and promises started there), so two sessions sharing one agent process no longer share one session id. Lines from module load, webhooks or code outside a handler carry no session. The runtime publishes the current session id through a global getter that the sandbox loader reads; a loader from an older runner keeps sending the process-level id until the runner is updated.

## [0.23.1] - 2026-11-01

### Fixed

- `createLlmAgent`: a final LLM round that stops at the output cap (`stopReason: "max_tokens"`) before any reply text was spoken now fails the turn with `errorCode: "LLM_OUTPUT_TRUNCATED"`, speaks the fallback text and logs a warn line with metadata only (round, output tokens, `maxOutputTokens`, `partial: false`). Before, the turn ended `completed` with an empty reply and nothing was logged. An answer round that is cut off before any text fails the turn even when a preamble was spoken before a tool call. When the answer round already spoke reply text, the turn keeps it (it is not sent again), ends `completed` and logs the same warn code with `partial: true`.
- docs-rag-mcp: the embedder no longer starts one ONNX Runtime thread per host core, which throttled searches to many seconds and made `/healthz` miss its probe timeout in CPU-limited containers. New env `DOCS_RAG_THREADS` (default 1) sets the thread count; the `ready` log line reports it.

### Changed

- `TurnSummary` and the `llm turn` log line carry `stopReason` (of the last LLM round) and `reasoningTokens` (hidden thinking tokens, when the provider reports them; included in `outputTokens` except on Gemini, where they are counted separately: OpenAI/OpenRouter `usage.completion_tokens_details.reasoning_tokens`, Anthropic `usage.output_tokens_details.thinking_tokens`, Gemini `usageMetadata.thoughtsTokenCount`). The `done` stream event's `usage` has the new optional `reasoningTokens` field (new `LlmUsage` type).
- The `llm-agent`, `llm-docs-rag` and `llm-mcp-service` templates set `maxOutputTokens` to 1024 (was 300). Thinking models count hidden reasoning against `maxOutputTokens`; keep spoken replies short in the prompt, not with a small cap. The template READMEs and the `maxOutputTokens` schema description say so.

## [0.23.0] - 2026-11-01

### Added

- The sandboxed child runs with `--no-warnings` and a `--require` preload (`dist/sandbox/warning-forwarder.cjs`) that sends every Node process warning to the parent as `{ type: "node_warning", name, code?, message, messageLength, stack? }` (new `NodeWarningMessage` type). Warnings no longer reach stderr, so they cannot appear in agent logs. Local `voicethere` runs print forwarded warnings to the terminal in Node's format.

### Changed

- `buildChildExecArgv` takes a new required `warningForwarderPath` option (the path of `dist/sandbox/warning-forwarder.cjs`). Callers outside this package must pass it.

## [0.22.0] - 2026-11-01

### Added

- LLM agent: links in a reply are no longer read aloud. The agent removes each URL from the text before TTS (so `speak`, `assistant_delta` and `assistant_done` never contain it) and sends every https URL of the turn once as `{ "type": "assistant_content", "turnId", "content": { "kind": "link", "url", "label"? } }` before `assistant_done`. Voice turns add `spoken: true` and `inReplyTo`. Markdown links keep their label in the spoken text. `http://` links are removed and not sent.
- Config `links`: `mode` (`extract` default, `off`), `requireToolSource` (send only URLs a tool returned in the same turn) and `maxPerTurn` (default 3).
- `ctx.sendContent({ kind: "link", url, label? })` for hooks and tools (https only). Turn summaries report `linksSent` and `linksDropped`.
- `LinkExtractor` and `cleanLinkSentence` are exported for custom loops.
- Config `toolChoice`: `"required-first-round"` makes the first LLM call of every turn call a tool (OpenAI and OpenRouter `tool_choice: "required"`, Anthropic `tool_choice: { type: "any" }`, Gemini function calling mode `ANY`). Use it when every answer must come from a tool, such as a docs search. Later calls in the turn stay `auto`; the default `"auto"` never forces a tool.

### Changed

- The OpenRouter default model is now `anthropic/claude-haiku-5.5` (catalog default and the `llm-agent`, `llm-docs-rag` and `llm-mcp-service` templates). `amazon/nova-micro-v1` does not support `tool_choice` on OpenRouter and often answered from memory instead of calling the docs search. Projects that set `model` keep it.
- The `llm-docs-rag` template sets `"toolChoice": "required-first-round"`, so every turn starts with a docs search.

## [0.21.0] - 2026-10-31

### Added

- Docs RAG MCP service. The image `ghcr.io/voicethere/docs-rag-mcp` (source in `services/docs-rag-mcp`) searches your docs with a read-only index of two stores: vectors (`sqlite-vec`) and full text (SQLite FTS5), fused by weighted reciprocal rank fusion. Embeddings come from the local model `bge-small-en-v1.5`, so there is no API key and no outside call. It is an MCP server (streamable HTTP, `/mcp`, `GET /healthz`, port 8080) with the tools `search_docs` and `get_doc`. Build your docs into it with `docs-rag build --docs <dir> --out /index` in an image `FROM` the base image (`examples/Dockerfile.customer`), or from a corpus JSON file; `docs-rag eval` reports recall@4 and MRR and can fail the build. `DOCS_RAG_TOOL_PREFIX` and `DOCS_RAG_DESCRIPTION` rename the tools and describe them for your docs.
- Template `llm-docs-rag`: an LLM agent that takes its docs tools from a project service running that image. The prompt searches before it states a fact and names the page URL; `knowledge` stays off.

## [0.20.1] - 2026-10-31

### Fixed

- LLM agent: the greeting is sent as spoken assistant text (`assistant_delta`/`assistant_done`, `spoken: true`), so `onAgentText` shows it like any spoken reply.

## [0.20.0] - 2026-10-30

### Changed

- Voice replies of an `llm-agent` project now also reach the client as text. Each spoken sentence is sent as `assistant_delta` and the turn ends with one `assistant_done`, both with `spoken: true` and the same `turnId`. `assistant_done` carries `status` (`completed`, `failed`, `interrupted` or `cancelled`) and the text of the sentences delivered so far. When the runner sends an utterance id for the caller's final, both also carry `inReplyTo` (the caller utterance the reply answers), and the speak requests of that reply carry it too. `onUserSpeechFinal` receives it as `ctx.utteranceId`. Voice turns send no `chat_reply`. Chat turns are unchanged. Fillers and announcements send no text.
- The `llm-agent` and `llm-mcp-service` templates' `fillers.thinking.phrases` are now `Okay.`, `Right.`, `Sure.` and `Let me see.`: the old `Hmm.` and `Mm-hm.` were read out letter by letter. Existing projects keep their own phrases; edit `fillers.thinking.phrases` in `voicethere.llm.json` to change them.

## [0.19.0] - 2026-10-28

### Added

- Session time limit control. `getSessionTimeLimit`, `setSessionTimeLimit`, `enableSessionTimeLimit` and `disableSessionTimeLimit` read, disable or (re-)enable the project's session limit for one session, with minutes (integer 1 to 1440) and a close reason (up to 200 characters) the client sees. Each returns `{ ok: true, state }` or `{ ok: false, error }` (`invalid_minutes`, `invalid_reason`, `no_limit_minutes`, `session_closing`, `unknown_session`, `unsupported`, `timeout`). The new handler `onSessionTimeLimit` runs before the client is told and before the session closes, so the agent can say goodbye; the runner waits up to `ctx.graceMs` (10 s). `ctx.sessionTimeLimitAvailable` is `true` on runners that support it; older runners return `unsupported`. New IPC messages: `session_time_limit_control`, `session_time_limit_control_ack`, `session_time_limit`, `session_time_limit_done`.

## [0.18.2] - 2026-10-28

### Fixed

- A tool turn could end on "Let me check that for you." without the tool being called. The `llm-agent` and `llm-mcp-service` template prompts and `CALL_AGENT_PROMPT_GUIDANCE` no longer ask the model to say a sentence before a tool call; the tool-call fillers already cover that moment.

## [0.18.1] - 2026-10-27

### Fixed

- An LLM agent no longer speaks or shows `<thinking>...</thinking>` blocks. The blocks are removed from chat messages, speech and the history the model sees on the next turn, also when a tag arrives split over several chunks; an opening tag without a closing tag drops the rest of that reply. The `llm turn` log line carries `thinkingCharsStripped`, a count only, never the text.

## [0.18.0] - 2026-10-27

### Added

- The `llm-agent` template ships a sample `knowledge/about.md` and a `knowledge` block in `voicethere.llm.json` with `"store": "off"`. Set `"store": "redis"` (Project Redis) or `"supabase"` to turn retrieval on; the template README explains the three steps.
- New product template `llm-mcp-service`: the `llm-agent` template with the project service as its tool source (`toolSources: [{ "kind": "service", "path": "/mcp" }]`), plus a README section for external MCP servers (`kind: "mcp"` with bearer auth).
- Example MCP server `services/mcp-example` (streamable HTTP at `/mcp`, `GET /healthz`, tools `get_plan_price` with sample data and `get_server_time`), published on each release as the public image `ghcr.io/voicethere/mcp-example-service:<version>` and `:latest`. Set it as the project service image, port 8080, health check `/healthz`.
- `@voicethere/agent/llm` exports `createLlmEmbedder` and `withEmbedBounds`: text embeddings for `openai`, `openrouter` and `gemini` (the OpenAI and Gemini provider modules gain `createEmbedder`). Calls are bounded (15 s per attempt, two retries, 96 inputs per request), check the vector length and return L2-normalized vectors. `anthropic` throws the new error code `LLM_EMBEDDINGS_UNSUPPORTED`. Also exported: `DEFAULT_EMBEDDING_MODEL` (`text-embedding-3-small`, `gemini-embedding-001`), `DEFAULT_EMBEDDING_DIMS` (512) and the types `LlmEmbedder`, `EmbeddingsRequest`, `EmbeddingsResult`, `EmbedBounds`.

- `@voicethere/agent/llm` exports `createRedisKnowledgeBase` and `chunkMarkdown`: a knowledge base (RAG) on Project Redis 8 vector search. Markdown documents are split by heading into chunks of about 300 words (50-word overlap), embedded with your embedder and stored as a versioned HNSW index (cosine, no TTL). `ensureIndexed()` hashes the documents, model and dimensions and skips embedding when nothing changed; when several workers with the same content start together one builds and the others wait (the build lock is renewed while it runs). Every content version has its own index, so old and new workers of a rolling deploy each search their own version; open knowledge bases send a heartbeat, and `gc()` (also run after a build) drops the index of a version whose workers stopped. `search(query, k)` returns the top chunks with title, source and score and rebuilds the index if it is missing. The index refuses to grow past 80 % of `maxmemory` with `KnowledgeIndexError` code `KB_MEMORY_LIMIT`. Every Redis call is bounded and log lines carry counts and durations only, never chunk or query text. Needs Redis with the Query Engine (Redis 8) and `ioredis` in your agent. Also exported: `KnowledgeIndexError` and the types `KnowledgeBase`, `KnowledgeDocument`, `KnowledgeHit`, `IndexReport`, `RedisKnowledgeBaseOptions`.

- `@voicethere/agent/llm` exports `createSupabaseKnowledgeBase`, `searchKnowledgeTool` and a `knowledge` block for `voicethere.llm.json`. `createSupabaseKnowledgeBase` calls your own Supabase project's `match_documents` function (the one from the Supabase pgvector guide) over REST: `POST {url}/rest/v1/rpc/match_documents` with `apikey` and bearer headers, bounded to 8 s with one retry on a 5xx or network error. Errors carry the HTTP status only (`KB_SUPABASE_ERROR`), never the key, body or query. With Project Redis the results are cached for 10 minutes (the cache keys carry a TTL, so `volatile-lru` can evict them); a cache failure never fails a search. `searchKnowledgeTool(kb)` is the `search_knowledge` tool the model calls. In `voicethere.llm.json`, `knowledge: { store: "redis" | "supabase" | "off", topK, embeddings, redis, supabase }` wires it up: `createLlmAgent({ knowledge: { documents } })` indexes `store: "redis"` on start (in the background) and registers the tool; without `AGENT_REDIS_URL` or documents it logs once and registers no tool. `anthropic` is rejected as an embeddings provider. The JSON schema gains the `knowledge` block.

### Changed

- `prettier` is pinned to an exact version in `devDependencies`.

## [0.17.0] - 2026-10-27

### Added

- An LLM agent writes one `llm.tool.call` line to the project's agent logs for every tool call (project service, MCP server, custom tool, a call answered by the `onToolCall` hook, or a call to a tool name that does not exist; `kind` is `service`, `mcp`, `custom`, `hook` or `unknown`): tool name, source, input, output, error flag and duration, with the turn and the model's call id. Input and output are cut to 2048 characters.
- Tool-call lines are redacted by default: values of the agent's secrets, values under keys such as `password`, `token`, `apiKey` or `authorization`, and emails, phone numbers, card numbers and IBANs are replaced. Set `"toolCallLogs": "full"` in `voicethere.llm.json` to keep personal data in the line (secret values are still removed), or `"off"` to write no line.
- `@voicethere/agent/llm` exports `secretValuesFromEnv` and the types `ToolCallLogMode` and `ToolCallLogOptions`, used by the ejected LLM loop to build the same tool-call log redaction.

## [0.16.0] - 2026-10-27

### Added

- When an LLM agent connects to a tool source (the project service or an MCP server), it writes one `llm tools discovered` line to the project's agent logs with the tools the source offers (as many as fit the agent log size limit; `truncated` is set when some are left out): name, a description cut to 120 characters and whether the `allow` / `deny` lists expose it. The line is written again only when the tool list changes.

## [0.15.0] - 2026-10-27

### Changed

- The `llm-agent` template now starts on OpenRouter with `amazon/nova-micro-v1` and the project secret `AGENT_OPENROUTER_API_KEY`. Projects that already have a `voicethere.llm.json` keep it.

### Added

- `openrouter` has a default model in the provider catalog, so a config without `model` resolves to `amazon/nova-micro-v1` instead of failing.
- `npm run check:openrouter-model` confirms the default model is listed by OpenRouter and supports tools. The release workflow runs it before publishing.

## [0.14.1] - 2026-10-26

### Fixed

- Bundles built with `@voicethere/agent build` that include the LLM agent (`createLlmAgent`) failed to load with `SyntaxError: Identifier 'createRequire' has already been declared`. The bundle no longer declares a name that bundled modules can also declare.
- `verify` now checks that the bundle parses as a module (new check "Bundle parses"), so a bundle that does not load fails `verify` instead of only timing out in `verify-start`.
- `verify-start` passes `AGENT_*` environment variables to the sandboxed child, as a deployed agent gets its project secrets, so agents that read a key at start (such as the LLM API key) can be verified.

## [0.14.0] - 2026-10-26

### Added

- LLM agents: the `fillers` block in `voicethere.llm.json` has three situations, each with its own phrases: `thinking` (the caller waits for the first sentence, after `afterMs`, default 1500), `toolCall` (the model asked for a tool and has said nothing yet, spoken at once) and `toolWait` (a tool round runs longer than `afterMs`, default 4000). At most 3 fillers per turn, never back to back, never the same phrase twice in a row, and barge-in may cut them (`interruptible`, default true). Fillers are speech only and never reach the conversation sent to the model. Off unless set; the `llm-agent` template ships all three.
- `speech.coalesceMs` (default 150): sentences that complete within the window are spoken as one utterance, so a reply that arrives at once has no gap between sentences. `0` keeps one utterance per sentence.
- `CALL_AGENT_PROMPT_GUIDANCE` exported from `@voicethere/agent/llm`, and a "Voice call" section in the `llm-agent` template prompt.
- `validateLlmAgentConfig` returns `warnings`. `createLlmAgent` accepts a `random` option for tests.

### Deprecated

- `tools.filler` (one fixed text, spoken only during tool calls). It still works when `fillers.toolCall` and `fillers.toolWait` have no phrases; otherwise it is ignored and the agent logs a warning.

## [0.13.0] - 2026-10-25

### Breaking

- `createLlmProvider(config, modules)` and `createLlmAgent({ providers })` now take the provider SDK modules explicitly. Import them from `@voicethere/agent/llm/openai`, `@voicethere/agent/llm/anthropic` or `@voicethere/agent/llm/gemini` (`openrouter` uses the `openai` module). A provider that is selected but not registered throws `LLM_CONFIG_INVALID` from `createLlmAgent()`, so the deploy check reports it.
- Why: a bundle now carries only the selected provider's SDK. The `llm-agent` template bundle drops from 4.8 MB to about 1.8 MB before minification.

## [0.12.1] - 2026-10-25

### Added

- `getService()` / `serviceFetch()` for the project service.

### Fixed

- LLM agent env names use the `AGENT_` prefix (`AGENT_OPENAI_API_KEY`, `AGENT_SERVICE_URL`/`AGENT_SERVICE_TOKEN`); the config validator rejects secret names the sandbox would drop.

## [0.12.0] - 2026-10-25

### Added

- `@voicethere/agent/llm`: streaming provider adapters (OpenAI, Anthropic, Google Gemini, OpenRouter) with first-token and total timeouts.
- `McpToolSource` (Streamable HTTP MCP client with reconnect) and `ToolRegistry` (custom + MCP tools, name rules, 128-tool cap, 16 KiB result cap).
- `createLlmAgent` (`@voicethere/agent/llm`): a turn loop for LLM-driven agents. Streams sentences to `speak()` under one `turnId`, runs tool rounds (parallel calls, filler, round and timeout limits), handles barge-in through `onAgentInterrupted` (history keeps what the caller heard, with an interruption note), and takes chat input from the data channel. Never blocks the session queue.
- `defineTool`, `LlmAgentHooks` (`onBeforeLlmCall`, `onAssistantText`, `onToolCall`, `onToolResult`, `onTurnEnd`, `respond`), `SentenceSplitter` and `ConversationHistory`.
- `validateLlmAgentConfig`, `LLM_AGENT_CONFIG_DEFAULTS` and a JSON Schema for the config at `@voicethere/agent/llm/schema.json`.
- `llm-agent` template (`agent.ts`, `voicethere.llm.json`, `prompt.md`, `tools.ts`, `hooks.ts`), created with a prebuilt seed bundle. The config accepts a top-level `$schema` string.
- `buildAgentBundle` and `agent build` load `.md` and `.txt` imports as text.
- Eject source for the turn loop at `@voicethere/agent/llm/eject/loop.ts` (generated into `eject/llm/loop.ts`), importing only `@voicethere/agent` and `@voicethere/agent/llm`.

## [0.11.0] - 2026-10-25

### Added

- **Speak results**: `speak()` returns a handle with `requestId`, `done` (resolves with `played`, `interrupted`, `cancelled`, `failed` or `unsupported`, plus `playedMs`) and `cancel()`.
- **`turnId` and `inReplyTo`** options on `speak()` to group several speaks into one reply and tie it to the caller turn it answers.
- **`announce()`**: a speak that the caller's speech never cuts or drops from the queue.
- **`cancelSpeech()`**: cancel one speak, one turn, or everything pending for the session.
- **`setBargeIn()` and `withoutBargeIn()`**: switch caller barge-in off for a stretch of work and back on, also when the work throws.
- **`onAgentInterrupted`** handler: after a barge-in cut the agent's speech, reports `playedText`, `unplayedText`, `replyPlayedMs` and the cancelled speaks, in session order before the next `user_speech_final`.
- **`setAgentState()`**: report `listening`, `thinking`, `tool_call` or `speaking` with an optional short detail.
- **`isSpeakControlAvailable()`** and `SessionContext.speakControlAvailable`. On runners without speak control the old behaviour stays: `speak()` plays as before and its result is `unsupported`.
- **`@voicethere/agent/host`**: transport-free host logic (`SessionSpeakController`, `estimatePlayedText`) that implements the parent-side rules for speak results, cancellation, barge-in flushing and the interruption report.

### Changed

- `speak()` returns a handle instead of `undefined`; `speakAndChat()` returns the handle (or `undefined` for empty text).

## [0.10.1] - 2026-10-23

### Fixed

- **mix-smoke template**: the inline clip is a 440 Hz tone. It was a constant value, which Opus removes, so listeners heard two short clicks instead of a 2 s clip.

## [0.10.0] - 2026-10-20

### Added

- **`voicethere` provider id**: `sttVendor.provider` and `ttsVendor.provider` take `voicethere` for the built-in VoiceThere speech. Results show it as `voicethere` in `sttProvider` and `ttsProvider`. The SDK translates the id on the wire, so it also works with older VoiceThere runtimes.
- **`message` on results**: `setVoiceLanguage` and `prepareVoiceLanguage` results carry a `message` that says what to change. When an older runtime sends only a `reason`, the SDK fills in the text for `unknown_stt`, `unknown_voice`, `invalid_language`, `language_unavailable`, `unavailable`, `timeout`, `nothing_to_apply` and `invalid_scope`.
- **Request validation in the SDK**: both calls check the request before sending it and fail with a named `reason` (`invalid_request`, `invalid_scope`, `missing_provider`, `conflicting_fields`, `scope_mismatch`, `unsupported_field`, `nothing_to_apply`).
- **`VoiceSwitchFailureReason`** type, plus `toWireProviderId` and `toPublicProviderId` helpers.
- **Provider lists**: the docs and JSDoc now name every provider the runtime accepts, including `groq`, `azure` and `aws` on both sides.

### Changed

- **`language-switch` template**: the default profile asks for `voicethere` on both sides. The chat commands are `/tts voicethere <lang>` and `/stt voicethere <lang>`; `sherpa` still works as the vendor word. Failed switches log the `message`.

### Deprecated

- Top-level `voice` and `stt` in `setVoiceLanguage` options. Use `ttsVendor.voice` and `sttVendor.model`. Combined with the matching vendor object they fail with `conflicting_fields`.
- The provider ids `local-sherpa` and `cluster-sherpa`. Use `voicethere`.

## [0.9.8] - 2026-10-13

### Added

- **Template registry** — every template definition now has `title` (short label), `summary` (one sentence for pickers) and `category` (`voice`, `data`, `voice-data`, `integration`, `debug`). The VoiceThere dashboard and CLI build their template lists from these fields.

## [0.9.7] - 2026-10-13

### Changed

- **`language-switch` template** — manual mode now names the target language in the holding message it speaks in the current voice when the pools are not ready ("One moment, switching to German."; texts in `HOLDING_MESSAGES`, `{language}` is replaced in project and env texts too). If the pools did not start within 20 seconds, the agent repeats the holding message and prepares once more. If that also times out, or `setVoiceLanguage` answers `language_unavailable`, it says in the current voice that the language isn't available (`UNAVAILABLE_MESSAGES`, override with `LANGUAGE_SWITCH_UNAVAILABLE_MESSAGES_JSON`) and the call stays in the old language, about 40 seconds in total. `WAIT_MESSAGES` remains as another name for `HOLDING_MESSAGES`. New log lines: `language_switch.retry` and `language_switch.unavailable`.
- **README** — documents the `voice_language_switch_failed` fields (`reason: "language_unavailable"`, `error`, `fallbackLanguage`, `attempts`) and the `setVoiceLanguage` result when the new language's models do not start.

## [0.9.6] - 2026-10-05

### Added

- **`prepareVoiceLanguage(sessionId, options)`** — warms the pools for a language switch (same options as `setVoiceLanguage`) and resolves `{ ok, ready, reason, language? }` without changing anything. Resolves `reason: "timeout"` after 50 s on runners that do not support it.
- **`replayLastUtterance(sessionId)`** — asks the runner to run the caller's last utterance through the current STT again. The replayed final reaches `onUserSpeechFinal` with `replay: true`. Resolves `reason: "timeout"` after 10 s on older runners.
- **`getVoiceLanguageSwitchSettings(sessionId)`** — the project's wait and ready messages and timing from `session_start` (`voiceLanguageSwitch`), or `undefined` on older runners.

### Changed

- **`language-switch` template** — manual mode now runs the full switch flow without interrupting the caller. It warms the target pools when the language is detected, leaves the switch utterance unanswered, swaps STT and TTS after the caller stops, and has the runner replay that utterance in the new language. A wait message (current voice) plays only when the pools are not ready, a ready message (new voice) only when the switch was slow, and every step logs a `language_switch.<decision>` line. A per-language `PROFILES` map selects other vendors. Older runners without the new primitives time out and the agent apologises in the old language.

## [0.9.5] - 2026-10-05

### Changed

- **`language-switch` template** — switches voice and STT in one `setVoiceLanguage` call (`scope: "both"`) so both pools start together instead of one after the other.

## [0.9.4] - 2026-10-05

### Added

- **`speak(sessionId, text, { interruptible: false })`** — optional third argument so the caller's speech (barge-in) does not cut that utterance. Needs a runner that supports the field; older runners ignore it and behave as before.

### Fixed

- **`language-switch` template** — the manual-switch wait message is no longer cut by barge-in when early language detection fires while the caller is still talking.

## [0.9.3] - 2026-10-04

### Changed

- **`language-switch` template** — in manual mode (runner auto-switch off) the agent now speaks a per-language wait message in the language being left and waits for `agent_speaking_end` (at most 8 s) before it calls `setVoiceLanguage`, because the runner plays nothing for manual switches and the target pools can be cold for several seconds. If the switch fails it speaks a short fallback in the old language and stays. Override the texts with `LANGUAGE_SWITCH_WAIT_MESSAGES_JSON` and `LANGUAGE_SWITCH_FAILED_MESSAGES_JSON` (JSON object keyed by ISO 639-1 code). Auto mode is unchanged.

## [0.9.2] - 2026-10-03

### Changed

- **`language-switch` template** — with project auto-switch on, the agent now answers what the user said in the new language (for example "Du hast gesagt: …") right after the runner switches and replays the utterance. It no longer speaks a fixed greeting and no longer drops the next transcript. It still never calls `setVoiceLanguage` in this mode. Manual mode is unchanged.

## [0.9.1] - 2026-09-29

### Added

- **`setVoiceLanguage`** — agent code changes STT, TTS, or both for one live session, including the vendor (`sttVendor` / `ttsVendor`). `scope: "stt"` or `"tts"` leaves the other side in place. Spoken-language detection does not change either side until you call it. API keys stay in project secrets.
- **`getVoiceLanguage`** — last known ISO 639-1 from a successful switch ack or LID / `voice_language_changed` events.
- **`onVoiceLanguageChanged`** — `defineAgent` handler when the runner commits a language change (`voice_language_changed` IPC).
- **`voiceLanguageSwitchAvailable`** on `session_start` plus **`isVoiceLanguageSwitchAvailable`** / **`isRunnerLidAutoSwitchEnabled`** helpers for manual vs project auto-switch.
- **`language-switch` template** — `onUserLanguage` switches the Sherpa voice and STT model as two calls. Chat commands `/tts` and `/stt` change one vendor mid-conversation. When `session_start.env` has truthy **`SHERPA_LID_AUTO_SWITCH`**, the template skips `setVoiceLanguage` in `onUserLanguage` (runner owns the switch; use `onVoiceLanguageChanged` for prompts).

## [0.9.0] - 2026-09-27

### Added

- **`setVoiceLanguage`** — agent code changes STT, TTS, or both for one live session, including the vendor (`sttVendor` / `ttsVendor`). `scope: "stt"` or `"tts"` leaves the other side in place. Spoken-language detection does not change either side until you call it. API keys stay in project secrets.
- **`language-switch` template** — `onUserLanguage` switches the Sherpa voice and STT model as two calls. Chat commands `/tts` and `/stt` change one vendor mid-conversation.

## [0.8.3] - 2026-09-26

### Changed

- **`spatial-showcase` orbit** — pose and mix updates run at 60 Hz so the circling voice moves smoothly.
- **`spatial-showcase` clip origins** — `https://www.voicethere.io` and `https://voicethere.io` are allowed asset origins for showcase sound URLs.

## [0.8.2] - 2026-09-24

### Added

- **Conversation history controls:** `setConversationHistoryEnabled`, `enableConversationHistory`, and `disableConversationHistory` (`ConversationHistoryControlMessage`) return `Promise<ConversationHistoryControlResult>` after a parent `conversation_history_control_ack` (`requestId`). `SessionStartMessage.conversationHistoryAvailable` matches `recordingAvailable`.

## [0.8.1] - 2026-09-21

### Added

- **`speakAndChat`** — sends a `chat_reply` to the client, then `speak()` with the same text (send-then-play). Optional `{ stream: true, utteranceId }` adds stream caption metadata for clients with spoken-text streaming enabled. Echo and voice-showcase spoken lines set `stream: true`.

## [0.8.0] - 2026-09-19

### Added

- **World sync templates** — `world-sync` (JSON `onDataChannelMessage`, one in-memory agent, no Redis) and `world-sync-binary` (`onDataChannelBinary` + `sendBinaryToClient` with 12-byte `ArrayBuffer` poses). `game-sync` remains the Redis + binary snapshot starter. Binary templates reuse one pose/snapshot/`Float32Array` world buffer (no per-tick `ArrayBuffer.slice` copies).
- **Per-template folders** — every template now lives in `templates/<id>/` with a `README.md` and `agent.ts` entry (`game-sync` files moved out of the templates root).
- **World-sync tests** — JSON / binary / game-sync / redis-sync agent handler coverage plus Lua tests against real Redis (`AGENT_TEST_REDIS_URL`, localhost:6379, or spawned `redis-server`). Mini-redis remains the sandbox PING mock only.
- **`broadCastBinaryToClients`** is now exported from `@voicethere/agent` — wraps the payload once and fans the same `Buffer` view out to every session.

### Changed

- **Zero-copy `sendBinaryToClient`** — passing a `Uint8Array` (or any typed-array view) no longer clones the bytes via `Buffer.from(typedArray)`; the runtime wraps the same `ArrayBuffer` with `Buffer.from(buffer, byteOffset, byteLength)`. `Buffer` inputs are forwarded as-is.
- **Allocation-free `game-sync` tick** — `collectActiveObjectIdsInto` fills a reusable `Int32Array`; `simulateWorldStep` accepts any `ArrayLike<number>` plus a `count` (plain arrays still work). Tick bodies are stable module functions; `dt` is measured when the step runs inside the mutation chain, not when it is scheduled. `game-sync` / `redis-sync` broadcast via one `broadCastBinaryToClients` call over a live session array.
- **`redis-sync` binary inbound** — clients send a 12-byte `Float32Array([clientIndex, x, y])` on `voicethere-sync`; `onDataChannelBinary` patches Redis slots. JSON `{ type: "position" }` is no longer accepted.

- **Breaking (0.x):** template source paths. `templates/echo.ts` is now `templates/echo/agent.ts`; `templates/game-sync.ts` is `templates/game-sync/agent.ts`; `templates/agent.ts` is `templates/voice-starter/agent.ts`. Update local `build --entry` flags and GitHub permalinks.

## [0.7.13] - 2026-09-19

### Added

- **`spatial-showcase` orbit** — per-session sine frequency, start/stop playback vs orbit cycle, drag-to-place (`orbit` `action: "place"`), gapless clip restart, and `orbit_say_status` while TTS plays (voicethere/agent#90).
- **`spatial-showcase` soundboard** — `pad_move` repositions an active play via `setPlayPose` (voicethere/agent#91).

## [0.7.12] - 2026-09-17

### Added

- **`setPlayPose`** — world pose for an active clip play (`PlayPoseMessage` IPC; `PlayPoseResult` ack).
- **`spatial-showcase` orbit demo** — looping 440 Hz sine via `play` + `setPlayPose`; greeting and Say-it TTS via `setTtsPose`; STT echo off on orbit join (voicethere/agent#87). Requires `@node-webrtc-rust/helpers` **0.9.9** (`setPlayPose`, no mix drain on pose updates).

### Fixed

- **`spatial-showcase` soundboard pads** — pad acks include `clipId`, `x`, and `z`; loop replay re-acks on restart; stop same-clip loop before `MAX_ACTIVE_PLAYS` (12); invalid `clipId` rejected (voicethere/agent#88).

### Changed

- **Dev deps** — `@node-webrtc-rust/{helpers,sdk,signaling}` **0.9.9**.

## [0.7.11] - 2026-09-15

### Fixed

- **`spatial-showcase` template** — emit first `orbit_pose` and proximity `room_state` before greeting `speak()` so clients can apply spatial pose on the first TTS chunk (voicethere/agent#85).

## [0.7.10] - 2026-09-14

### Added

- **`spatial-showcase` template** — one Voice+Data product template for landing `/showcase` demos. A `{ type: "join", demo }` DataChannel message selects `orbit` (per-listener TTS pose), `soundboard` (positional clips by `clipId` only; agent resolves allowlisted `assetOrigin`), or `proximity` (mix group + `setClientPose`). Caps: 8 room peers, 4 concurrent plays per session.

## [0.7.9] - 2026-09-13

### Fixed

- **`echo-smoke` / `crash` templates** — TTS reply prefix `Okay.` instead of `echo.` (local STT emits no token for ~5% of Piper `echo.` renders; audio was intact).

## [0.7.8] - 2026-09-11

### Fixed

- **`game-sync` Redis world blob** — use ioredis `set` (not `setBuffer`) for binary world writes so dashboard `code-compile-smoke` typechecks against ioredis 5.11 types.

## [0.7.7] - 2026-09-11

### Added

- Template npm `package.json` for dashboard/CLI workspaces (`loadTemplateProjectWorkspace`, `buildCustomerPackageJson`); image-provided dependency strip helper (`stripImageProvidedNpmDependencies`).

### Fixed

- **`echo-smoke` template** — keep `echo. ${text}` (sentence boundary before echoed phrase). Hang-up language ID no longer runs a second Whisper job, so dotted TTS is safe again.

## [0.7.6] - 2026-09-10

### Fixed

- **`echo-smoke` and `crash` templates** — speak `echo. ${text}` instead of `echo:${text}` so Piper gets a sentence boundary before the echoed phrase (fixes voice-smoke prefix miss when `echo:One` skipped "echo colon").

## [0.7.5] - 2026-09-10

### Changed

- **`mix-smoke` DataChannel `play`** — trigger only; the template generates a loud 2s inline WAV (optional `bytes` / `url` still override). Avoids oversized SCTP messages when e2e clients used to send the clip on `voice-control`.

## [0.7.4] - 2026-09-09

### Added

- **`onUserLanguage`** — convenience handler for spoken-language identification (`user_language` speech events; ISO 639-1).

### Changed

- **Peer dependency** — `@node-webrtc-rust/sdk` `>=0.9.0` (spoken language identification / `user_language`).

## [0.7.3] - 2026-09-09

### Added

- **Clip playback APIs** — `play`, `getPlay`, and `stopPlay` (`PlayMessage` IPC; HTTPS URL or small inline `bytes`; optional `sessionIds`, `volume`, `placement` / `pose`).
- **`setTtsPosition`** — MixPlacement or world pose for TTS (passthrough to the runner).
- **`mix-smoke` DataChannel `play`** — inline clip fixture for voice-data-mix-smoke one-listener vs all-target probes.

### Changed

- **Dev deps** — `@node-webrtc-rust/{helpers,sdk,signaling}` **0.9.0** (native ClipPlayer / `playAudio`).

## [0.7.2] - 2026-09-07

### Added

- **`mix-smoke` TTS pan DataChannel actions** — `set_tts_pose`, `speak`, and `clear_tts_pose` for E2E positional TTS energy probes (pan vs the listener session id).

## [0.7.1] - 2026-09-07

### Added

- **Mix mute APIs** — `setGlobalMute`, `setListenerMute`, and `getClientMixStatus` (`MixControlMessage` IPC, `MixControlResult` acks; `get_status` acks may include optional `statuses`).
- **`mix-smoke` DataChannel actions** — `set_global_mute`, `set_listener_mute`, and `get_status` for E2E positional-mix mute smoke tests.

## [0.7.0] - 2026-09-03

### Added

- **Mix group APIs** — `createMixGroup`, `addClientToMix`, `removeClientFromMix`, `setPositionalMixing`, `setDefaultMixPlacement`, `setTtsMixPlacement`, and `setClientPose` for Voice+Data sessions (`mixAvailable` on `session_start`). Gated by `isMixAvailable(ctx)`.
- **`setTtsPose` / `clearTtsPose`** — positional TTS orbit per session (`ttsPoseAvailable` on `session_start`); `isTtsPoseAvailable(ctx)` helper.
- **`setSttEnabled`** — toggle STT for one client or all agents in a session (`SttControlMessage` IPC).
- **`positional-tts` product template** — orbiting speaker demo using TTS pose APIs.
- **`mix-smoke` E2E template** — DataChannel commands for positional mix smoke tests (Voice+Data, shared child).

### Changed

- **Dev deps** — `@node-webrtc-rust/{helpers,sdk,signaling}` **0.8.0** (mix graph, `setTtsPose`, `setSttEnabled` in live-test stack).

## [0.6.0] - 2026-09-01

### Added

- **`loadTemplateWorkspaceSources`** — template sources with registry `sourceFiles` paths preserved (e.g. `voice-showcase/agent.ts`, `redis-sync/world-layout.ts`).
- **`@voicethere/agent/build`** — exports `buildAgentBundle` and `BuildAgentBundleOptions` for dashboard workspace bundling.

### Changed

- **`voice-showcase` TTS order** — send spoken text to the client (`chat_reply` / menu) first, then trigger TTS play (`speak`). Greeting and later turns no longer start playback before the client has the utterance.

### Fixed

- **`game-sync` join snapshot** — `world_snapshot` lists live Redis/world slots via `collectActiveObjectIds`, not in-process `objectOwners` only; join hydrates from Redis when enabled.
- **`game-sync` Redis sim tick** — lock holder runs one GET, simulate with clamped real dt, one SET, and broadcasts that buffer (no second GET or `commitSimulatedWorld` in the tick).
- **`game-sync` lock-miss relay** — when the sim lock is busy but clients are connected, one GET plus broadcast instead of trailing GET on every tick.

## [0.5.6] - 2026-08-31

### Added

- **`recording-consent` product template** — consent on session connect, pause for name/birthdate, resume only if consented and recording available; skip consent + warn when project recording is off.
- **`startRecording` / `resumeRecording` deny** — when session `recordingAvailable` is false, return `{ ok: false, reason: "disabled" }` and warn; agent cannot turn recording on.

## [0.5.5] - 2026-08-30

### Fixed

- **`game-sync` remove by `objectId`** — `{ type: "remove" | "unregister", objectId }` targets that slot on the public board (no session-owner check). Lua release failure nacks (`not_found`).
- **`game-sync` Redis persist** — sim tick uses a second GET plus `preserveEmptySlots` so a concurrent Lua release is not overwritten. World keeps simulating with zero connected clients; leave no longer Lua-releases owned slots.
- **ioredis sandbox CI flake** — mini-redis mock now parses complete RESP commands (pipelined HELLO+PING no longer desyncs ioredis). Probe child is killed on timeout so `afterEach` cannot hang on `server.close()`.
- **`voice-showcase` weather** — country-only replies (e.g. “Thailand”) no longer overwrite a stored city/ZIP, so the agent does not loop on “Which country is that in?”. Spoken ZIP digits plus a trailing country name parse in one utterance.

## [0.5.4] - 2026-08-28

### Added

- **`voice-showcase` product template** — conversational demo (greeting, name, menu: weather via Open-Meteo, count 1–10, recipes, fun facts). Pure `conversation.ts` state machine for unit tests; `seedOnCreate` prebuilt bundle at `dist/templates/voice-showcase/agent.js`.
- **`game-sync` world cap** — max **25** live objects; `register_nack` with `reason: "world_full"`. `{ type: "unregister" }` / `{ type: "remove" }` control messages with ack/nack. Protocol parsers extracted to `game-sync-protocol.ts`.
- **`game-sync` Redis world sync** — when `AGENT_REDIS_URL` is set, the world buffer (`game-sync:world`) is shared across runner workers with Lua atomic allocate/release and a sim lock; cap and unregister behavior unchanged. Falls back to in-memory world when Redis is unset.

## [0.5.3] - 2026-08-26

### Added

- **`game-sync-smoke` `env_probe`** — data-channel message `{ type: "env_probe", key }` returns `{ type: "env_probe_ack", key, value }` for allowlisted `AGENT_E2E_*` keys only (reads `process.env`; rejects webhook/OpenAI and other secrets).

## [0.5.2] - 2026-08-26

### Added

- **`sessionIds` on webhook IPC** — optional `WebhookMessage.sessionIds` and `WebhookContext.sessionIds` so the runner can pass live orchestrator session ids (parent is source of truth). `webhooks` / `webhooks-redis` templates prefer `ctx.sessionIds` over in-child `connectedSessions`.

### Fixed

- **Webhook template HMAC** — signature header lookup is case-insensitive (`X-Agent-Webhook-Signature` and variants).

## [0.5.1] - 2026-08-26

### Fixed

- **`verify`** — accept `onWebhook` and `onSessionStart` as sufficient handlers so webhook-only and session-start-only agents pass local verify (no dummy DataChannel handler required).

## [0.5.0] - 2026-08-25

### Added

- **`onWebhook`** — process-wide inbound HTTP webhook handler (`WebhookMessage` / `WebhookContext`). The runtime delivers the **raw body** as a `Buffer` plus inbound headers so you can verify HMAC (or any signature) **before** `JSON.parse`.
- **`webhooks` template** — verifies `x-agent-webhook-signature` (hex HMAC-SHA256 of the raw body) using `AGENT_WEBHOOK_SIGNING_SECRET`, then broadcasts `webhook_event` to connected sessions.
- **`webhooks-redis` template** — same verification, with project Redis for cross-pod session fan-out.
- **`webhook_handled` IPC** — child reports handler duration after `onWebhook` completes (parent metrics).

## [0.4.0] - 2026-08-23

### Added

- **Conversation recording controls** — `startRecording`, `pauseRecording`, `resumeRecording`, and `stopRecording` (`RecordingControlMessage` IPC) return `Promise<RecordingControlResult>` and await a parent `recording_control_ack` (`requestId` correlation).
- **`recordingAvailable` on `session_start`** — runner advertises when conversation recording is enabled for the project; exposed on `SessionContext` (defaults to `false` on older runners).
- **`local_mock` fast path** — when the agent is not a forked IPC child, recording helpers resolve immediately with `{ ok: true, reason: "local_mock" }` so local verify runs never block on a parent ACK.
- **`isRecordingAvailable(ctx)`** helper for consent gating before `startRecording`.

## [0.3.0] - 2026-08-02

### Added

- **`@voicethere/agent/templates`** — registry API (`listTemplates`, `getTemplate`, `resolveTemplateEntryPath`, `loadTemplateSources`, `loadTemplateBundle`, `hasSeedBundle`).
- Product seed-on-create templates with prebuilt `dist/templates/<id>/agent.js`: `echo`, `echo-dc`, `voice-starter`, `game-sync`.
- E2E template sources: `echo-smoke`, `crash`, `game-sync-smoke`, `redis-sync` (+ `./templates/redis-sync/world-layout` export).

## [0.2.17] - 2026-07-31

### Changed

- **Deps** — `@node-webrtc-rust/{helpers,sdk,signaling}` **0.7.0** (Opus SDP omits `maxaveragebitrate` unless env set; encode default 400 kbps).

## [0.2.16] - 2026-07-30

### Changed

- Bump `@node-webrtc-rust/{helpers,sdk,signaling}` to **0.6.24**.
- Sync Sherpa STT/TTS catalogs used by live-test model selection scripts.

## [0.2.15] - 2026-07-29

### Changed

- Bump `@node-webrtc-rust/{helpers,sdk,signaling}` to **0.6.21** (VoiceAgentSessionHost waits for voice-control DataChannel open before starting VoiceAgent).

## [0.2.14] - 2026-07-28

### Fixed

- **`SessionSerialQueue`** — keep the per-session row while connected (`pending === 0` no longer deletes it). Idle-delete made `isLive` false between inbound handlers and silently dropped timer/`sendBinaryToClient` fan-out (redis-sync world broadcast). Rows are removed only by `clear` (`session_end`); the leave-hook generation is cleared after the end handler finishes.
- **Outbound guards** — detached sends again require a registered live session that has not received `session_end` (not “a handler is currently running”).

## [0.2.13] - 2026-07-28

### Fixed

- **`SessionSerialQueue`** — generation-safe clear/reuse so stale handlers cannot mutate a later session generation; no per-session tombstone maps left at idle.
- **`session_end`** — invalidate/abort the live queue immediately on message arrival, then process end on a fresh generation.
- **Outbound guards** — generation-aware execution context blocks speak/send after clear or reuse.

## [0.2.12] - 2026-07-25

### Fixed

- **`SessionSerialQueue`** — task rejections are contained at the queue tail so they do not surface as process `unhandledRejection` events; pending state clears and later same-session tasks still run.
- **`defineAgent`** — installs a once-per-process `unhandledRejection` guard for detached customer promises, reporting a single `agent_error` (with active session id when AsyncLocalStorage context is available). Awaited handler failures remain reported only by the existing try/catch path. Does not install a non-fatal `uncaughtException` listener.

## [0.2.11] - 2026-07-20

### Added

- **Structured `agentLog`** — levels `debug|info|warn|error`, optional `fields` JSON, and `ts` on IPC `{ type: "log" }` payloads (backward-compatible sessionId argument).
- **Sandbox console overrides** — `console.debug/log/info/warn/error` send structured log IPC (object first-arg with `message`/`fields` supported).

## [0.2.10] - 2026-07-17

### Fixed

- **Sandbox IPC** — `startSandboxedChild` now forks with `serialization: "advanced"` so `sendBinaryToClient` payloads remain real `Buffer`s across parent/child IPC (default JSON serialization turned them into `{ type: "Buffer", data: [...] }` and broke WebRTC binary fan-out).

## [0.2.9] - 2026-07-17

### Changed

- **Node 26+** — CI, `engines`, and `verify` require Node **26+** because sandbox `--allow-net` is only enforced on Node 26. Runner images use Node 26 as well.
- **Sandbox network** — `buildChildExecArgv` always emits boolean `--allow-net` (opt out with `allowInternet: false`) so customer agents can `fetch` LLM APIs under `--permission`.

### Added

- **`test/fetch-sandbox.test.ts`** — sandboxed child can `fetch` `https://www.google.com/` with production execArgv flags.
- **`test/ioredis-bundle-sandbox.test.ts`** — builds an `ioredis` agent bundle and verifies `onAgentStart` can PING Redis under production sandbox flags.

### Fixed

- **`build` / `buildAgentBundle`** — bundle banner injects `createRequire` so inlined CJS deps (e.g. `ioredis`) can load Node built-ins (`events`, `net`, `stream`) without `Dynamic require of "events" is not supported`; stubs optional `supports-color` so debug code does not escape the sandbox fs allowlist.

## [0.2.8] - 2026-07-17

### Added

- **`onAgentStart`** — optional one-shot hook on `defineAgent` that runs before any session IPC is handled. Use it to open process-wide resources (for example an `ioredis` client via `process.env.AGENT_REDIS_URL` / `ctx.env.AGENT_REDIS_URL`). Errors are logged and reported as `agent_error`; session IPC is still accepted afterward so the child does not hang.
- **Sandbox `allowNetHosts`** — `buildChildExecArgv({ allowNetHosts })` emits scoped `--allow-net=<host>` flags so sandboxed children can reach project Redis while still denying `child_process`, fs writes, and addons.

### Docs

- Prefer depending on **`ioredis`** in your agent bundle and connecting inside `onAgentStart` when VoiceThere injects `AGENT_REDIS_URL`.

## [0.2.7] - 2026-07-17

### Changed

- **Dev tooling** — align `@node-webrtc-rust/helpers` to `^0.6.10` and matching `sdk` / `signaling` `0.6.9` for live-test `SessionPod` typing (no published runtime API change).

## [0.2.6] - 2026-07-13

### Fixed

- **`onIdleTimeout` TypeScript narrowing** — bind optional handler to a local before `await` so `tsc` accepts the call after the early-return path.

### Added

- **Idle timeout IPC logging** — `agentLog` lines when `idle_timeout` is received and when `idle_timeout_done` is sent (visible in runner Loki as `source: agent-child`).

## [0.2.5] - 2026-07-13

### Fixed

- **Idle timeout without `onIdleTimeout`** — when the agent bundle does not define `onIdleTimeout`, the child now sends `idle_timeout_done` immediately instead of going through the hook path (avoids an extra runner callback grace wait when no customer handler exists).

## [0.2.4] - 2026-06-30

### Added

- **`verify-start` command** — new `npx @voicethere/agent verify-start` runs a sandbox startup check that launches the bundle in the restricted child process, validates sandbox permission flags, and requires `session_start_ack`.

## [0.2.3] - 2026-06-30

### Changed

- **Static-only bundle verification** — `npx @voicethere/agent verify` no longer executes or imports customer bundle code; verification now performs static checks only.
- **Verification callback criteria** — replaced the `speak()` runtime requirement with callback coverage checks; bundles pass when they register `defineAgent(...)` and define at least one of: `onSpeechEvent`, `onUserSpeechFinal`, `onDataChannelMessage`, `onDataChannelBinary`.
- **Game/data-only compatibility** — game-only servers without `speak()` usage now pass verification when valid callback handlers are present.

## [0.2.2] - 2026-06-28

### Added

- **Configurable session start init delay** — runtime now supports `AGENT_SESSION_START_INIT_DELAY_ENABLED` (default `true`) and `AGENT_SESSION_START_INIT_DELAY_MS` (default `500`) to control startup stabilization wait before `onSessionStart`.
- **Runner export for queue utility** — `SessionSerialQueue` is now exported from `@voicethere/agent/runner`.
- **Queue pending-state API** — added `SessionSerialQueue.hasPending(sessionId)` for per-session queue state checks.

### Changed

- **Runtime tests** — added coverage for default/custom/disabled session-start delay behavior.

## [0.2.1] - 2026-06-28

### Added

- **Server-authoritative game live test page** — added `examples/live-test/game-sync.html` with room bootstrap, binary world render, per-client ownership colors, and incoming server sync-rate metrics.
- **Dedicated game stack command** — added `live-test:stack:game` for one-command data-only runs using `templates/game-sync.ts` and the game page.

### Changed

- **`templates/game-sync.ts` behavior** — switched to server-authoritative 60Hz simulation with wall/object collision bounce; client binary state writes are ignored by default.
- **Game template docs** — expanded `templates/README.md` and root/live-test docs to describe server-authoritative sync flow and usage.
- **Live-test binary robustness** — improved starter/runtime handling for binary payload forwarding across IPC/DataChannel boundaries.

## [0.2.0] - 2026-06-28

### Added

- **Standalone local live-test stack in `agent`** — added a self-contained starter and browser page (`scripts/live-test-starter.*`, `examples/live-test`) to run signaling + sandboxed agent bundle locally without runner-repo coupling.
- **Public runner runtime surface** — added `@voicethere/agent/runner` export and runtime entry (`src/runner.ts`) for shared sandbox child startup and bundle resolution logic.
- **Sherpa local model tooling in `agent`** — added standalone model catalogs (`scripts/sherpa-*.json`) and interactive selector (`scripts/select-sherpa-models.sh`) that downloads models into `agent/.models` and writes live-test env settings.

### Changed

- **Live-test scripts and docs** — moved local live testing to agent-only workflows (`live-test:starter`, `live-test:stack`), updated README/live-test docs, and added `.env.live-test.example`.
- **Protocol/runtime ergonomics** — re-exported `SpeechEvent` from `protocol.ts` for consistent type imports from `@voicethere/agent`.

## [0.1.14] - 2026-06-28

### Added

- **`agentLog` session context** — `sessionId` is now automatically attached to `AgentLogMessage` IPC; the runtime injects the active orchestrator session from handler context so `agentLog(level, message)` keeps its two-arg signature.

### Changed

- **Peer dependency** — `@node-webrtc-rust/sdk` `>=0.6.5` (aligns with latest SDK release).

## [0.1.13] - 2026-06-23

### Fixed

- **`speak()` after `session_end`** — no-op when the session is already ended (avoids errors from late TTS in teardown races).

### Changed

- **Peer dependency** — `@node-webrtc-rust/sdk` `>=0.6.2` (aligns with inbound STT finalize and post-utterance silence).

## [0.1.12] - 2026-06-20

### Added

- **`session_start_ack` IPC** — child confirms `session_start` handling completed so the parent can gate `speech_event` / data-channel messages until startup finishes.

### Fixed

- **Session serial queue tail cleanup** — compare the settled promise when removing per-session queue tails (avoids stale tail references under overlapping handlers).

## [0.1.11] - 2026-06-20

### Fixed

- **Shared child IPC ordering** — `defineAgent` serializes inbound parent messages per `sessionId` (FIFO) so `session_start` handlers (e.g. greet `speak`) complete before `session_end` for the same session under `shared_child_per_session` load.

## [0.1.10] - 2026-06-18

### Fixed

- **Sandbox bundle path** — `realpathSync` on bundle file for ESM `import()` under Node `--permission`; allowlist includes canonical bundle path (parity with runner child fork).

## [0.1.9] - 2026-06-16

### Fixed

- **`package.json` exports** — add `default` and `require` conditions for `.` and `./verify` so Node/tsx CJS resolution works (fixes `ERR_PACKAGE_PATH_NOT_EXPORTED` in platform workers and scripts).

## [0.1.8] - 2026-06-16

### Added

- Binary DataChannel IPC: `data_channel_binary` (parent→child) and `send_binary_to_client` (child→parent).
- `DataChannelContext.rawBinary`, optional `raw`, and `channel` (`control` | `sync`).
- `sendBinaryToClient(sessionId, data, channel?)` helper.

### Changed

- Peer dependency `@node-webrtc-rust/sdk` **>=0.5.4** (ArrayBuffer send/receive on data channels).

## [0.1.7] - 2026-06-15

### Added

- **`templates/echo.ts`** — full echo agent: TTS **"you said: …"** on voice finals and typed chat, plus DataChannel speech events and `chat_reply` (for platform **Echo (voice + chat)** template).
- **`AGENT_ECHO_PREFIX`** env override for the spoken/chat prefix (default `you said:`).

### Changed

- **`templates/README.md`** — documents `echo.ts` vs `echo-dc.ts`.

## [0.1.6] - 2026-06-15

### Added

- **`sendToClient(sessionId, payload)`** — send JSON to the browser over DataChannel from agent handlers.
- **`onDataChannelMessage`** handler on `defineAgent` for inbound client messages.
- **`templates/echo-dc.ts`** — starter template that echoes DataChannel chat (for dashboard debug chat).

## [0.1.5] - 2026-06-15

### Changed

- MIT license (A KIRILYUK LLC)

## [0.1.4] - 2026-06-09

### Added

- `./verify` package export — `runAgentVerify` for server-side bundle validation (`@voicethere/agent/verify`)

### Changed

- `@node-webrtc-rust/sdk` is **peerDependency only** (removed from `dependencies`) so consumers like the platform control plane can install verify without pulling native WebRTC bindings

## [0.1.3] - 2026-06-09

### Added

- `npx @voicethere/agent verify` — build (optional) and run sandbox checks on customer bundles; prints failing checks with details

### Changed

- CLI shows help when invoked with no subcommand (explicit `build` or `verify` required)
- Sandbox verify harness ships in the npm package (`src/sandbox`, `src/verify`)

## [0.1.2] - 2026-06-09

### Added

- `npx @voicethere/agent build` — bundle customer `agent.ts` to `dist/agent.js` (esbuild included; no separate devDependency)

## [0.1.1] - 2026-06-09

### Changed

- README and customer-facing docs: replace public runner repo links with VoiceThere agent runner (platform or internal deployment)
- Sandbox documentation: clarify that `fetch` / HTTP(S) to public APIs is supported on hosted sessions; trim internal infra details

## [0.1.0] - 2026-06-09

### Added

- Initial `@voicethere/agent` SDK: IPC protocol, `defineAgent`, `speak`, `agentLog`
- Re-exported `SpeechEvent` types from `@node-webrtc-rust/sdk/voice`
- `onSpeechEvent` handler and starter template covering all 14 `SpeechEvent` types
- Speech event IPC (`speech_event.event` with SDK `SpeechEvent` shapes)
- Local sandbox verify harness (`npm run verify:local`) aligned with runner child launcher
- Example bundle (`dist/agent.js`) and [`templates/agent.ts`](./templates/agent.ts)
- npm release workflow (`release/*` tags) — see [`scripts/RELEASE.md`](./scripts/RELEASE.md)
