# @voicethere/agent

VoiceThere **customer agent SDK** — TypeScript types and runtime helpers for sandboxed child bundles running inside the **VoiceThere agent runner** (session worker).

**Website:** [voicethere.io](https://voicethere.io)  
**npm:** `@voicethere/agent`  
**Repo:** [`voicethere/agent`](https://github.com/voicethere/agent)

## Role

| Layer     | Package                 | Runs in                              |
| --------- | ----------------------- | ------------------------------------ |
| Parent    | VoiceThere agent runner | Trusted Node + WebRTC + speech stack |
| **Child** | **`@voicethere/agent`** | Sandboxed customer `agent.js` bundle |

The child receives speech lifecycle events over IPC (same shapes as `@node-webrtc-rust/sdk/voice`) and calls `speak()` to request TTS from the parent.

## Quick start

```bash
git clone https://github.com/voicethere/agent.git
cd agent
npm install
npm run build
```

## Verify locally (static checks, no runtime execution)

Before deploying to VoiceThere, build your bundle and run static checks:

```bash
npx @voicethere/agent verify
```

This runs a short checklist: Node version, bundle build, bundle presence, `defineAgent(...)` registration, and at least one supported callback (`onSpeechEvent`, `onUserSpeechFinal`, `onUserLanguage`, `onDataChannelMessage`, or `onDataChannelBinary`).

For sandbox startup validation (without full voice/WebRTC E2E), use:

```bash
npx @voicethere/agent verify-start --no-build --bundle ./dist/agent.js
```

`verify-start` launches the bundle in the sandboxed child with restricted Node flags (`--permission` + fs-read allowlist), sends `session_start`, and requires `session_start_ack`.

| Command                                                                  | When to use                                                                  |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| `npx @voicethere/agent verify`                                           | **Default** — build `agent.ts` → `dist/agent.js`, then run all static checks |
| `npx @voicethere/agent verify --no-build`                                | Re-run checks on an existing bundle                                          |
| `npx @voicethere/agent verify --no-build --bundle ./dist/agent.js`       | Verify a specific bundle path                                                |
| `npx @voicethere/agent verify-start --no-build --bundle ./dist/agent.js` | Verify sandbox startup + restricted Node flags on a specific bundle          |

Optional flags: `--entry` / `-e`, `--outfile` / `-o` (same as `build`).

This does **not** replace a voice roundtrip with mic/WebRTC — deploy to the VoiceThere platform for full E2E.

For repository-local verify scripts, `dist/cli.js` is generated from `src/cli.ts` by `npm run build:lib`.
That is the package-local `@voicethere/agent` CLI artifact (not `@voicethere/cli`).

### Reading tool names from a built bundle (`@voicethere/agent/build`)

`readBundleToolNames(bundlePath, opts?)` runs a built bundle in the same sandboxed child the local MCP server uses and returns the names of its custom tools:

```ts
import { readBundleToolNames } from "@voicethere/agent/build";

const res = await readBundleToolNames("./dist/agent.js", { timeoutMs: 30_000 });
if (res.names)
  console.log(res.names); // ["lookup_order", ...]
else console.warn(res.reason); // "timeout" | "load_failed" | "no_tools"
```

It never throws. The child is killed on timeout and gone before the promise settles. Options: `timeoutMs` (default 30 s), `cwd` (base for a relative path) and `log` (one line with `waitedMs` on a failed read).

## Live browser test page (local stack)

The live harness runs fully from the `agent` repo:

1. local starter (`node-webrtc-rust` signaling + voice pipeline + sandboxed child bundle)
2. built child bundle (`dist/agent.js`)
3. browser page (`examples/live-test/index.html`, served by the starter)

### One-time setup

```bash
# 1) agent live-test config (optional overrides for scripts)
cd agent
cp .env.live-test.example .env.live-test
```

### Configure STT/TTS for local live testing

The starter reads env in this order: shell env → `agent/.env.live-test`.

For local Sherpa, at minimum ensure:

- `SHERPA_STT_MODEL_PATH`
- `SHERPA_TTS_MODEL_PATH`
- optional: `SHERPA_STT_LANGUAGE`, `SHERPA_TTS_SPEAKER`

Where the paths come from:

- Sherpa bundles are downloaded into:
  - `agent/.models/`
- The bundles are `.tar.bz2` files. On Linux the download needs `tar` and `bzip2` on PATH (for example `apt-get install bzip2` on a minimal image); `agent mcp` prints a hint at startup when `bzip2` is missing.
- Catalog/source list:
  - `agent/scripts/sherpa-stt-catalog.json` (STT)
  - `agent/scripts/sherpa-tts-catalog.json` (TTS)

Use the agent helper to select models, download if missing, and emit absolute env exports:

```bash
npm run live-test:models
```

The script writes selected values into `agent/.env.live-test`.

To use hosted providers instead of local Sherpa, set in `agent/.env.live-test`:

- `VOICE_STT_PROVIDER` (`openai` | `deepgram` | `assemblyai` | `google`)
- `VOICE_TTS_PROVIDER` (`openai` | `elevenlabs` | `cartesia` | `fishaudio` | `google`)
- provider API keys (`OPENAI_API_KEY`, `DEEPGRAM_API_KEY`, `ASSEMBLYAI_API_KEY`, `ELEVENLABS_API_KEY`, `CARTESIA_API_KEY`, `FISH_API_KEY`, `GOOGLE_API_KEY`)
- optional model/voice overrides: `VOICE_STT_MODEL`, `VOICE_TTS_MODEL`, `VOICE_TTS_VOICE`, `VOICE_STT_LANGUAGE`

Vendor setup reference: https://github.com/akirilyuk/node-webrtc-rust#stttts-vendors-and-config

### Start local stack

From `agent/`:

```bash
npm install
npm run live-test:models   # select/download sherpa models and export env values
npm run live-test:stack:echo  # voice echo template
# or
npm run live-test:stack:game  # data-only game-sync template
```

This starts the local starter with your sandboxed bundle and serves the page.

Live-test scripts load optional overrides from `agent/.env.live-test` (or `LIVE_TEST_ENV_FILE`).

Open:

`http://127.0.0.1:8080/examples/live-test/index.html`

If you prefer separate terminals:

```bash
# Terminal A (agent starter + bundle + signaling)
npm run live-test:starter
```

The page uses `@voicethere/client/browser` (loaded via esm.sh) and renders two visualizers:

- local microphone input
- incoming remote/agent audio

## API

```typescript
import {
  agentLog,
  defineAgent,
  speak,
  type SpeechEvent,
} from "@voicethere/agent";
import { SPEECH_EVENT_TYPE } from "@node-webrtc-rust/sdk/voice";

defineAgent({
  async onAgentStart({ env }) {
    // When project Redis is enabled, VoiceThere injects AGENT_REDIS_URL.
    // Depend on `ioredis` in your agent package and connect here (once per child).
    const redisUrl = env.AGENT_REDIS_URL; // or process.env.AGENT_REDIS_URL
    if (redisUrl) {
      // const Redis = (await import('ioredis')).default
      // globalThis.redis = new Redis(redisUrl)
    }
  },
  onSessionStart({ sessionId }) {
    speak(sessionId, "Hello!");
  },
  onUserSpeechFinal({ sessionId, text }) {
    speak(sessionId, `You said: ${text}`);
  },
  onSpeechEvent({ sessionId }, speech: SpeechEvent) {
    if (speech.type === SPEECH_EVENT_TYPE.bargeIn) {
      agentLog("info", `User interrupted on ${sessionId}`);
    }
  },
});
```

### End-user identity

When the project identifies its users, `ctx.user` is `{ id, verified, attributes?, sessionContext? }`. `verified` is true only after the platform verified the user; treat an unverified user as a hint, never as proof.

```ts
import { defineAgent, getUserHistory } from "@voicethere/agent";

defineAgent({
  onSessionStart(ctx) {
    if (ctx.user?.verified) console.log("known user", ctx.user.id);
  },
  // A user logged in during the call.
  async onUserIdentified(ctx) {
    const history = await getUserHistory(ctx.sessionId, { limit: 3 });
    // history.conversations: [{ sessionStartedAt, turns: [{ role, text, at }] }]
  },
});
```

`getUserHistory` has no user id parameter: the runner reads earlier conversations of the verified user it holds for that session. Unverified sessions get an empty list with `reason: "unverified"`. When history access is off for the project the reason is `"disabled"`, and when the runner could not read the history it is `"unavailable"` (`ok: false`; retry later).

### Customer context that changes mid-session

`env.AGENT_CUSTOMER_CONTEXT` holds the customer context as a JSON string. When it changes while the session is running, `onSessionStart` does not run again and a handler that is already running keeps the `env` it got. Later handlers see the new value, and `onCustomerContextChange` runs once per change:

```ts
import { defineAgent } from "@voicethere/agent";

const planBySession = new Map<string, unknown>();

defineAgent({
  onCustomerContextChange({ sessionId, customerContext }) {
    planBySession.set(sessionId, customerContext.plan);
  },
  onSessionEnd({ sessionId }) {
    planBySession.delete(sessionId);
  },
});
```

The value replaces the whole context; nothing is merged. A change of the end user or the contact alone does not call this handler: read the current values with `getSessionUser(sessionId)` and `getSessionContact(sessionId)`. A flow agent keeps running where it is, because a flow does not read the customer context.

### Contacts

A project can keep a contact store: one record per person across voice, web, WhatsApp, Telegram, Instagram and Facebook. When it does, `ctx.contact` is set on `onSessionStart` / `onClientJoin` and on `onMessage`:

```ts
import { defineAgent, getContactHistory } from "@voicethere/agent";

defineAgent({
  // Optional: only narrows what the project allows.
  contact: { history: true, attributes: ["plan"] },
  async onSessionStart(ctx) {
    if (!ctx.contact) return;
    // { id, displayName?, attributes, identities: [{ kind, value, verified }] }
    const history = await getContactHistory(ctx.sessionId, {
      limit: 3,
      maxTurns: 20,
      channels: ["voice", "whatsapp"],
    });
    // history.entries: newest first, excludes this session
    // { channel: "voice" | "web" | "whatsapp" | "telegram" | "instagram" | "facebook", projectId,
    //   startedAt, endedAt?, turns: [{ role, text, at }] }
  },
});
```

`getContactHistory` has no contact or store id parameter: the runner reads the contact it holds for the session. `reason` is `"no_contact"` (no contact), `"disabled"` (history is off in the project settings or by `contact.history: false`), `"unavailable"` (`ok: false`; retry later), `"timeout"` or `"session_ended"`. Outside a runner (local mode) it resolves `{ ok: true, reason: "local_mock", entries: [] }` and `ctx.contact` is unset. `getUserHistory` still returns voice history only.

`contact: { profile?: boolean, history?: boolean, attributes?: string[] }` in `defineAgent` limits what your code sees: `profile: false` hides `ctx.contact`, `history: false` turns `getContactHistory` off, `attributes` keeps only those attribute keys. It can never widen the project's settings. Treat contact data as personal data and do not log it.

#### Proposing a link

When the caller mentions another way you know them (a customer number, a WhatsApp number), the agent can propose that identity for the session's contact. It never links anything by itself: the proposal waits in the dashboard (and `GET /contacts/:id/suggestions`) until you accept or reject it.

```ts
import { proposeContactLink } from "@voicethere/agent";

const res = await proposeContactLink(ctx.sessionId, {
  kind: "external", // "external" | "whatsapp" | "telegram" | "instagram" | "facebook"
  value: "4711",
  reason: "Caller gave customer number 4711",
});
// res: { ok: true } or { ok: false, reason }
```

There is no contact id parameter: the runner uses the session's contact. `value` is 1-256 characters and `reason` 1-500 (both trimmed); an unknown kind or an empty or too long field throws a `TypeError`. `reason` is `"no_contact"` (the session has no contact), `"rate_limited"` (more than 5 proposals in one session), `"invalid"`, `"unavailable"` (not stored; retry later), `"timeout"` or `"session_ended"`. Outside a runner it resolves `{ ok: true, reason: "local_mock" }`.

### WhatsApp calls

For a WhatsApp call, the start context (`onSessionStart`, or the first `onClientJoin` when you define it) has `ctx.whatsappCall = { callId, from }`. Later hooks do not carry it. By default `from` shows only the caller's last 4 digits; the full number is passed only when "Share the caller's number with your agent" is turned on in the project's WhatsApp connection settings (off by default). `ctx.channel` stays `"webrtc"` and the call is handled like any other. Treat the number as personal data and keep it out of logs. On any other session the field is absent. In a flow, `{{session.provider}}` is `whatsapp` on such a call and empty otherwise, and `{{session.caller_number}}` holds the same `from` value (empty otherwise).

### Photos in messages

A photo a customer sends on WhatsApp or Telegram arrives in `onMessage` with `ctx.type === "media"`. The caption is `ctx.text`, the type is `ctx.media.mimeType` (`image/jpeg`, `image/png` or `image/webp`) and the bytes are `ctx.media.data`, a `Uint8Array` of at most 5 MB.

```ts
import { defineAgent } from "@voicethere/agent";
import { toLlmImage } from "@voicethere/agent/llm";

defineAgent({
  async onMessage(ctx) {
    if (ctx.type === "media" && ctx.media?.data) {
      const image = toLlmImage(ctx.media); // undefined for other mime types
      // pass `image` in `images` on a user message of `LlmProvider.stream`
    }
  },
});
```

`ctx.media.data` is missing for voice notes, when the photo was refused (wrong type, over 5 MB, or its bytes do not match its type), when it could not be loaded, and when the runner is too old to pass it. The turn still arrives with the caption, so check for `data` before you use it. Treat the bytes as personal data and keep them out of logs.

In a flow, the next `llm` node sees the photo. The customer's text is the caption, or `[Photo]` without one, and `{{last.messageType}}` is `media`. A flow keeps the photos of an open session in memory only: the newest 4, 10 MB in total. A snapshot holds the text (`[Photo] caption`) and never the bytes, so a session that ended or was restored no longer has the photo. With `send: "message"` the node attaches the photo of the current turn only. `route` classifiers read text only.

Not every model reads images. When a provider refuses a request that carries a photo (HTTP 400, 404, 413, 415 or 422 before any text arrived), the `llm` node repeats the call once without the photo and adds `[This model cannot read the photo.]` to that message. It logs `flow_image_input_rejected` with the provider and status, and no message text. Auth errors, rate limits, timeouts and aborts never trigger the retry. Pick a model that accepts images if the photo matters.

### Phone calls

`ctx.channel` is `"sip"` for a call that arrived over a SIP trunk and `"webrtc"` otherwise. For a call, `ctx.call` holds `{ callId, direction, from: { number, displayName? }, to: { number }, diversion?, assertedIdentity?, headers }`; `headers` has only the headers the trunk is configured to pass through. `onClientJoin` and `onClientLeave` also get `client: { clientId, kind: "browser" | "phone", call? }`; the platform sets `kind`, the client cannot. Treat numbers and headers as personal data and keep them out of logs.

Phone functions (all need a runner that sets `telephonyAvailable` on `session_start`; on older runners they return `"unsupported"` and send nothing):

```ts
import {
  defineAgent,
  sendDtmf,
  holdClient,
  resumeClient,
  disconnectClient,
} from "@voicethere/agent";

defineAgent({
  async onDtmf({ sessionId, clientId, digit }) {
    if (digit === "1") await sendDtmf(sessionId, { clientId, digits: "9,#" });
  },
  onClientStateChange({ sessionId, clientId, state }) {
    // state: "ringing" | "answered" | "busy" | "no_answer" | "failed" | "ended"
  },
});
```

- `sendDtmf(sessionId, { clientId?, digits, durationMs?, gapMs? })` returns `"sent"`, `"invalid_digits"`, `"invalid_options"`, `"invalid_client"`, `"not_phone"` or `"unsupported"`. Digits are `0-9*#A-D` plus `,` (500 ms pause), at most 32; they are checked before anything is sent. Without `clientId` the session's only phone client is used; with several phone clients it returns `"invalid_client"`. It can also return `"session_ended"` or `"timeout"` (no answer from the runner in time).
- `holdClient(sessionId, { clientId })` and `resumeClient(sessionId, { clientId })` return `"ok"`, `"not_phone"`, `"invalid_client"` or `"unsupported"` (also `"session_ended"` and `"timeout"`).
- `sendDtmf` also validates `durationMs` (integer 40-1000) and `gapMs` (integer 0-1000) before anything is sent and returns `"invalid_options"` otherwise. It returns `"client_left"` (as do `holdClient` and `resumeClient`) when the target client leaves while the call is waiting for the runner.
- `dialClient(sessionId, { to, timeoutMs? })` calls a phone number and adds the callee to the session as a phone client. `to` must be a `+E.164` number. It resolves with `{ result, clientId?, reason? }`. `result` is `"answered"` (with the new `clientId`), `"busy"`, `"no_answer"`, `"rejected"`, `"not_allowed"`, `"failed"` (with a `reason`), `"unsupported"`, `"session_ended"`, `"timeout"` or `"invalid_options"`. `timeoutMs` is how long the callee may ring: 5000 to 60000, default 30000. A bad number or `timeoutMs` returns `"invalid_options"` before anything is sent. A `sip:` target returns `"unsupported"`, as does a runner that does not support dialing out. While the call rings, `onClientStateChange` reports `"ringing"`, then `"answered"` or the end state. The callee's `ctx.client.call.direction` is `"outbound"`.
- A session starts once (`session_start` carries the first client); every later participant arrives as a client join and fires only `onClientJoin`, and a leaving participant fires `onClientLeave` while the session goes on. An agent that defines only `onSessionStart` is not called for the extra clients. The session's `ctx.call` stays as the first call set it, whatever kind the later clients are. The runner sends a join only after `session_start`, a repeated join of a known client fires nothing, and the last client leaves through the session end (no separate leave).
- `disconnectClient(sessionId, { clientId?, reason? })` ends one participant; without `clientId` it behaves as before.
- In a session with several participants, `onSpeechEvent`, `onUserSpeechFinal` and `onUserLanguage` carry an optional `clientId` naming who spoke. It is `undefined` on older runners and for events no single participant caused.
- `onDtmf({ sessionId, clientId, digit })` fires once per key the caller presses. `onClientStateChange({ sessionId, clientId, state })` fires when a phone leg changes state.

For LLM agents, `defineTool({ requiresVerifiedUser: true, ... })` keeps a tool away from the model until the user is verified (handlers read `ctx.user`, never an id from the model's input). `createLlmAgent({ endUserTools: true })` adds `get_previous_conversations` and `get_current_user`.

### Shared Redis (project-scoped)

On plans that include project Redis, the runner injects **`AGENT_REDIS_URL`** into the child environment and grants scoped `--allow-net` for that host. Add **`ioredis`** as a dependency of your agent, bundle it with the CLI, and open the client in **`onAgentStart`** so it is ready before any `onSessionStart` / session IPC.

For inbound HTTP webhooks, configure **`AGENT_WEBHOOK_SIGNING_SECRET`** in project settings. The runner forwards the exact request bytes on process-wide **`onWebhook`** IPC (not session-queued). Verify HMAC on `ctx.body` before `JSON.parse` — VoiceThere does not verify signatures in the SDK. See [`templates/webhooks/agent.ts`](./templates/webhooks/agent.ts).

| Export                                                                                       | Purpose                                                                                                                                                               |
| -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `defineAgent`                                                                                | Register handlers including `onUserLanguage`, `onVoiceLanguageChanged`, `onSessionStart`, …                                                                           |
| `SpeechEvent`, `SpeechEventType`                                                             | Re-exported **types** from `@node-webrtc-rust/sdk/voice` (includes `voice_language_changed`, …)                                                                       |
| `SPEECH_EVENT_TYPE`                                                                          | Import from `@node-webrtc-rust/sdk/voice` (runtime constants; not bundled into child)                                                                                 |
| `speak`                                                                                      | Request parent TTS; `speak(sessionId, text, { interruptible: false })` keeps caller speech from cutting it                                                            |
| `setVoiceLanguage`                                                                           | Change STT, TTS, or the vendor for one live session (`scope`, VoiceThere catalog ids, cloud vendors).                                                                 |
| `prepareVoiceLanguage`                                                                       | Warm the pools for a language without switching; resolves `{ ok, ready, reason }` (50 s timeout on older runners).                                                    |
| `replayLastUtterance`                                                                        | Run the caller's last utterance through the current STT again; the final arrives with `replay: true` (10 s timeout).                                                  |
| `getVoiceLanguageSwitchSettings`                                                             | Project wait/ready messages and timing from `session_start`; `undefined` on older runners.                                                                            |
| `getVoiceLanguage`                                                                           | Last known ISO 639-1 from a successful switch ack or LID / `voice_language_changed` events.                                                                           |
| `isVoiceLanguageSwitchAvailable`                                                             | `true` when `session_start.voiceLanguageSwitchAvailable` was set (runner supports agent IPC).                                                                         |
| `setSpeakerGate`                                                                             | Change the caller speaker gate (`mode`: `disabled`, `auto`, `manual`; `bargeIn`: `caller_only`, `anyone`) for one live session; applies from the next utterance.      |
| `resetSpeakerEnrollment`                                                                     | Forget the enrolled caller; the next utterance enrolls again.                                                                                                         |
| `getSpeakerGate`                                                                             | `{ available, mode?, bargeIn? }`: whether the runner has a speaker gate for the session and its current mode.                                                         |
| `setLanguageId`                                                                              | Switch language ID on or off for one live session, or one client with `clientId`; applies from the next utterance. Resolves `{ ok, enabled, loadMs }` (25 s timeout). |
| `getLanguageId`                                                                              | `{ available, enabled? }`: whether the runner can switch language ID for the session and whether it is on.                                                            |
| `isRunnerLidAutoSwitchEnabled`                                                               | `true` when `session_start.env.SHERPA_LID_AUTO_SWITCH` is truthy (runner auto-switch; optional in env).                                                               |
| `startRecording` / `pauseRecording` / `resumeRecording` / `stopRecording`                    | Request parent conversation recording control                                                                                                                         |
| `setConversationHistoryEnabled` / `enableConversationHistory` / `disableConversationHistory` | Stop or resume conversation history storage for one session                                                                                                           |
| `agentLog`                                                                                   | Forward structured logs to parent                                                                                                                                     |
| `ParentToChildMessage` / `ChildToParentMessage`                                              | IPC contract shared with the VoiceThere agent runner                                                                                                                  |

### Runner runtime subpath (minimal shared sandbox API)

For runner-side child bootstrap reuse, `@voicethere/agent` exposes:

```ts
import {
  buildChildExecArgv,
  collectAllowFsReadDirs,
  resolveBundlePath,
  startSandboxedChild,
} from "@voicethere/agent/runner";
```

This subpath is intentionally narrow: sandbox/startup primitives only. Runner-specific
session orchestration and crash policy remain in the runner codebase.

### Speech events (parent → child)

The runner forwards these SDK `SpeechEvent` payloads on `speech_event.event` (`event.type`, optional `text` / `error`). The package exports the same list as `RUNNER_FORWARDED_SPEECH_EVENTS`.

| Event                  | Typical use in custom agent                                                                                                                  |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `user_speech_final`    | Primary turn boundary (`onUserSpeechFinal` convenience)                                                                                      |
| `user_speech_ignored`  | The speaker gate dropped an utterance because it was not the enrolled caller (`reason: speaker_mismatch`, no text)                           |
| `user_utterance_split` | One utterance was cut in two because the speaker changed (`onUserUtteranceSplit`)                                                            |
| `user_language`        | Detected ISO 639-1 (`onUserLanguage`). Does not change STT/TTS unless you call `setVoiceLanguage` or the project enables runner auto-switch. |
| `agent_speaking_start` | Know when TTS playback starts                                                                                                                |
| `agent_speaking_end`   | Know when TTS playback ends                                                                                                                  |
| `tts_wait`             | Playback is waiting for speech synthesis                                                                                                     |
| `agent_speak_failed`   | A `speak` could not be synthesized (`reason` holds why)                                                                                      |
| `tts_phrase_cache_hit` | A phrase came from the TTS phrase cache                                                                                                      |
| `speaker_gate_ready`   | The speaker model finished loading (`waitMs`, no text)                                                                                       |
| `barge_in`             | The caller interrupted agent playback. Not sent for the cut the runner makes itself when it handles a `speak_cancel`.                        |

Sent only when the project uses language switching (exported as `RUNNER_LANGUAGE_SWITCH_EVENTS`):

| Event                          | Typical use in custom agent                                                                                          |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `voice_language_switching`     | A runner language switch has started                                                                                 |
| `voice_language_changed`       | The switch was applied (`onVoiceLanguageChanged`)                                                                    |
| `voice_language_switch_failed` | The switch failed and the session stays in the previous language; details below                                      |
| `user_speech_final_held`       | A final was held while a switch or language check runs (`reason` is `language_switch` or `language_check`, `holdMs`) |
| `user_speech_final_released`   | The held final was released                                                                                          |
| `stt_hold_started`             | The runner paused STT for the switch                                                                                 |
| `stt_hold_ended`               | The runner resumed STT                                                                                               |

Other types are not delivered in cloud, apart from these: partial transcripts (`user_speech_partial`), VAD and speaking state (`vad_triggered`, `user_speaking_start`, `user_speaking_end`), `stt_stream_*`, `user_stt_*` and `error` stay inside the runner.

`voice_language_switch_failed` carries `from`, `to`, `reason`, `error`, `fallbackLanguage` and `attempts`. When the new language's speech models do not start in time (two attempts of about 20 s), `reason` is `"language_unavailable"`, `error` holds the underlying cause (`pool_timeout` or `pool_unavailable`) and the session continues in `fallbackLanguage`. The event arrives before the caller's held speech is transcribed in the previous language. `setVoiceLanguage` resolves `{ ok: false, reason: "language_unavailable" }` in the same case.

Copy [`templates/voice-starter/agent.ts`](./templates/voice-starter/agent.ts) as a starting point — exhaustive `switch` over speech event types with per-peer state stubs and `agentLog` tracing.

### Spoken-language switching

The built-in speech vendor is VoiceThere (id `voicethere`). Its voice and STT catalog ids (for example `de`, `en-lessac`, `en-small`) are documented on VoiceThere at `/docs/spoken-language`.

`setVoiceLanguage(sessionId, options)` and `prepareVoiceLanguage(sessionId, options)` take the same request:

| Field          | Type                                      | Meaning                                                                                   |
| -------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------- |
| `language`     | string                                    | ISO 639-1 code such as `de`. Optional when you only change a cloud vendor.                |
| `scope`        | `"stt"`, `"tts"` or `"both"`              | Which side changes. Omit it to infer the side from the vendor objects you pass.           |
| `sttVendor`    | `{ provider, model?, language? }`         | Replaces the STT vendor. `provider` is required.                                          |
| `ttsVendor`    | `{ provider, model?, voice?, language? }` | Replaces the TTS vendor. `provider` is required; `language` only works with `voicethere`. |
| `voice`, `stt` | string                                    | Deprecated. Use `ttsVendor.voice` and `sttVendor.model`.                                  |

STT providers are `voicethere`, `openai`, `deepgram`, `assemblyai`, `google`, `elevenlabs`, `fishaudio`, `groq`, `azure` and `aws`. TTS providers are `voicethere`, `openai`, `elevenlabs`, `cartesia`, `fishaudio`, `google`, `deepgram`, `groq`, `azure` and `aws`. Cloud providers read their keys from project secrets, such as `AGENT_OPENAI_API_KEY`; a `missing_credentials` failure names the exact secret. Never put a key in the request.

A model, voice or language you leave out falls back to that vendor's default for `vendor.language ?? language ?? the session's current language`. For `voicethere`, `model` is the STT catalog id (`en`, `en-small`) and `voice` is the TTS catalog id (`en-lessac`).

```ts
// VoiceThere speech on both sides, in German
await setVoiceLanguage(sessionId, {
  scope: "both",
  language: "de",
  sttVendor: { provider: "voicethere", language: "de" },
  ttsVendor: { provider: "voicethere", language: "de" },
});

// Cloud STT only
await setVoiceLanguage(sessionId, {
  scope: "stt",
  sttVendor: { provider: "deepgram", model: "nova-3", language: "de" },
});

// Cloud TTS only
await setVoiceLanguage(sessionId, {
  scope: "tts",
  ttsVendor: { provider: "openai", model: "tts-1", voice: "alloy" },
});

// VoiceThere STT with ElevenLabs TTS
await setVoiceLanguage(sessionId, {
  scope: "both",
  language: "de",
  sttVendor: { provider: "voicethere" },
  ttsVendor: { provider: "elevenlabs" },
});
```

The SDK checks the request before it sends anything, so a bad request fails the same way on every runtime version. A failed call resolves `{ ok: false, reason, message }`; `message` says what to change.

| `reason`               | `message`                                                                                                                                                                                 |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `invalid_request`      | `setVoiceLanguage options must be an object; language, scope, voice and stt are strings; sttVendor and ttsVendor are objects.`                                                            |
| `invalid_scope`        | `scope must be "stt", "tts" or "both".`                                                                                                                                                   |
| `missing_provider`     | `sttVendor.provider is required.` or `ttsVendor.provider is required.`                                                                                                                    |
| `conflicting_fields`   | `Pass the STT model as sttVendor.model, not stt, when sttVendor is set.` or `Pass the voice as ttsVendor.voice, not voice, when ttsVendor is set.`                                        |
| `scope_mismatch`       | `scope "tts" cannot change sttVendor; use scope "both" or drop sttVendor.` or the same for `scope "stt"` and `ttsVendor`                                                                  |
| `unsupported_field`    | `sttVendor has no voice field; set the voice with ttsVendor.voice.` or `ttsVendor.language only applies to provider "voicethere"; choose a voice for that language with ttsVendor.voice.` |
| `nothing_to_apply`     | `Pass sttVendor, ttsVendor or language.`                                                                                                                                                  |
| `unknown_vendor`       | Built by the runtime: `Unknown provider "<id>". STT providers: <list>. TTS providers: <list>.`                                                                                            |
| `unsupported_vendor`   | Built by the runtime: `"<id>" cannot be used for stt.` or `… for tts.`                                                                                                                    |
| `unknown_stt`          | `No VoiceThere STT model matches sttVendor.model or the language; use a catalog id such as "en" or "en-small".`                                                                           |
| `unknown_voice`        | `No VoiceThere voice matches ttsVendor.voice or the language; use a catalog id such as "en-lessac".`                                                                                      |
| `invalid_language`     | `language must be an ISO 639-1 code such as "en" or "de".`                                                                                                                                |
| `language_unavailable` | `The models for this language did not start; try again later or pick another language.`                                                                                                   |
| `unavailable`          | `Voice switching is not available for this session.`                                                                                                                                      |
| `timeout`              | `The voice switch did not finish in time; try again.`                                                                                                                                     |
| `missing_credentials`  | Built by the runtime: `Add the AGENT_<VENDOR>_API_KEY project secret for provider "<id>".`                                                                                                |

The top-level `voice` and `stt` fields and the provider ids `local-sherpa` and `cluster-sherpa` still work, but they are deprecated. Use `ttsVendor.voice`, `sttVendor.model` and `voicethere`. Results show the built-in speech as `voicethere` in `sttProvider` and `ttsProvider`.

| Approach                | Who changes STT/TTS                                                   | Agent hooks                                                                                                       |
| ----------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| **Manual (default)**    | Your code calls `setVoiceLanguage` per side or vendor                 | `onUserLanguage` → `setVoiceLanguage`; use `isVoiceLanguageSwitchAvailable` before relying on IPC                 |
| **Project auto-switch** | Runner when LID detects a new language (opt-in project voice setting) | `onUserLanguage` / `onVoiceLanguageChanged` for prompts; do not double-call `setVoiceLanguage` on every detection |

#### Switching without interrupting the caller

Three primitives let your agent run the whole switch while the caller keeps talking. `prepareVoiceLanguage(sessionId, options)` takes the same options as `setVoiceLanguage`, warms the target pools, and resolves `{ ok, ready, reason, message? }` without changing anything. `setVoiceLanguage` then swaps the voices. `replayLastUtterance(sessionId)` runs the caller's last utterance through the new STT, and the result reaches `onUserSpeechFinal` with `replay: true`.

```ts
onUserLanguage: async ({ sessionId, language }) => {
  const profile = {
    scope: "both",
    language,
    sttVendor: { provider: "voicethere", language },
    ttsVendor: { provider: "voicethere", language },
  } as const;
  const prepare = prepareVoiceLanguage(sessionId, profile); // start early, while the caller talks
  // ... when the caller's utterance is final:
  const ready = await prepare;
  if (ready.ok && ready.ready) {
    await setVoiceLanguage(sessionId, profile);
    await replayLastUtterance(sessionId);
  }
},
```

`getVoiceLanguageSwitchSettings(sessionId)` returns the project's `waitMessageMode` (`end_of_utterance`, `immediate` or `off`), wait messages, ready messages and `readyMessageMinMs`. `profile` can name other vendors with `sttVendor` / `ttsVendor`. Older runners never answer `prepareVoiceLanguage` or `replayLastUtterance`, so both resolve with `reason: "timeout"` (50 s and 10 s) and `getVoiceLanguageSwitchSettings` returns `undefined`; fall back to your own texts and call `setVoiceLanguage` directly.

See [`templates/language-switch`](./templates/language-switch/README.md) for both modes.

### Speaker gate

With the project's speaker gate on, the runner learns the caller's voice and labels each utterance. In `auto` mode a bystander's utterance never reaches `onUserSpeechFinal`; it arrives as `onUserSpeechIgnored({ sessionId, utteranceId, reason: "speaker_mismatch" })` with no text. In `manual` mode every final reaches `onUserSpeechFinal` with `speaker` (`caller`, `other` or `unknown`) and, when the runner sets them, `speakerUnknownReason`, `speakerCheckWindows` and `speakerRechecked`. With the gate `disabled` none of these fields are present.

When the project turns on the split on speaker change, speech that runs straight from the caller into a bystander, or from a bystander into the caller, is cut at the change. `from` and `to` are `caller` or `other`, in either order. A bystander-to-caller change is cut only when the runner scored an earlier part of the utterance as confidently not the caller (below 0.20); otherwise the whole utterance is treated as the caller's, as before. `onUserUtteranceSplit({ sessionId, fromUtteranceId, toUtteranceId, splitAtMs, from, to })` fires once per split, with no text. The final of `fromUtteranceId` carries `reason: "speaker_split"` (or `"speaker_split_redecode_timeout"` when re-decoding the first part timed out), and the rest of the audio arrives as the utterance `toUtteranceId`. Pair the events by those ids. Other `reason` values are not passed on.

```ts
const gate = await setSpeakerGate(sessionId, {
  mode: "auto",
  bargeIn: "caller_only",
});
if (!gate.ok)
  agentLog(
    "warn",
    "speaker gate unavailable",
    { reason: gate.reason },
    sessionId,
  );
```

`setSpeakerGate` resolves `{ ok: true, mode, bargeIn }` or `{ ok: false, reason }` with `reason` `not_available` (older runner, or a node without the speaker model), `invalid` (unknown mode or policy), `timeout` (no answer in 10 seconds) or `session_ended` (the session ended while the request was pending). `resetSpeakerEnrollment` resolves the same way. The mode you asked for and the mode in effect can differ: if the speaker model fails to load, the runner falls back to `disabled` and tells the agent, so `getSpeakerGate(sessionId)` returns the mode in effect, not the one last requested. Read `ctx.speakerGate.available` in `onSessionStart` to find out up front. See [`templates/speaker-gate`](./templates/speaker-gate/README.md) for all three modes, and `/docs/speaker-gate` on the platform for the project settings.

### Language ID

Language ID detects which language the caller speaks and delivers it as `onUserLanguage`. A project can leave it off at the start of a call and let the agent switch it on later, for instance when the caller asks for another language.

```ts
const lid = await setLanguageId(sessionId, { enabled: true });
if (!lid.ok)
  agentLog(
    "warn",
    "language id unavailable",
    { reason: lid.reason },
    sessionId,
  );
```

The `language-switch` template does this: it switches language ID on only to ask the caller which language they want, and off again as soon as the answer's language arrives, so the call does not pay for detection the rest of the time.

The change applies from the next utterance. Language ID needs speech-to-text on to produce a language. The first switch on waits for the model to load, and `loadMs` in the result says how long that took (0 when it was already loaded, or when you switch it off). Read `ctx.languageId?.available` in `onSessionStart` to find out up front. Pass `clientId` to switch it for one client only. The session state stays as it was, unless that client is the first client of the session: the runner reports that one, so `getLanguageId` changes.

`setLanguageId` resolves `{ ok: true, enabled, loadMs }` or `{ ok: false, reason }` with `reason` `not_available` (an older runner or a session without language ID means nothing was sent; it also comes for speech-to-text from a cloud vendor, for a `clientId` that is not in the session, and when the native switch fails), `load_failed`, `timeout` (the runner answers `timeout` itself after 20 seconds; 25 seconds is the agent's own limit), `invalid` (`enabled` is not a boolean) or `session_ended`. `getLanguageId(sessionId)` returns `{ available, enabled? }`. The runner switches language ID on by itself when speech-to-text is switched on later, but only if `languageId.enabled` is on in the project settings, so read `getLanguageId` instead of keeping your own copy. Switching language ID on does not start automatic language switching, which is fixed when the runner boots: handle `onUserLanguage` and call `setVoiceLanguage` yourself. If you send two switches in a row, the state follows the one you sent last, whatever order the answers arrive in.

## Controlling agent speech

`speak()` returns a handle. `done` never rejects and tells you how the utterance ended.

```ts
import { defineAgent, speak, announce, cancelSpeech } from "@voicethere/agent";

defineAgent({
  onUserSpeechFinal: async ({ sessionId, text }) => {
    const first = speak(sessionId, "Let me check that for you.", {
      turnId: "reply-1",
    });
    const second = speak(sessionId, "Your order ships tomorrow.", {
      turnId: "reply-1",
    });
    const result = await second.done;
    // result.status: "played" | "interrupted" | "cancelled" | "failed" | "unsupported"
    // result.playedMs: how much of the utterance the caller heard
    if (result.status === "interrupted") first.cancel();

    // Never cut by the caller, never dropped from the queue.
    announce(sessionId, "This call may be recorded.");

    // Cancel by request, by turn, or everything pending for the session.
    cancelSpeech(sessionId, { turnId: "reply-1" });
  },
});
```

`turnId` groups several speaks into one reply. `inReplyTo` names the caller turn the reply answers.

`kind: "filler"` marks a speak as a filler phrase, and `fillerKind` (`"thinking"`, `"toolCall"` or `"toolWait"`) says which situation. Leave both out for a reply. The LLM agent sets them for its fillers so the runner can tag the stored utterance; runners that predate the options ignore them. The LLM agent also sends each spoken filler to the client once as `{ "type": "assistant_filler", "turnId", "text" }`.

### Barge-in control

```ts
import { setBargeIn, withoutBargeIn, speak } from "@voicethere/agent";

await setBargeIn(sessionId, false); // { ok, reason }
await setBargeIn(sessionId, true);

// Barge-in is switched back on even when the body throws.
await withoutBargeIn(sessionId, async () => {
  await speak(sessionId, "Please hold while I read the terms.").done;
});
```

### Knowing what the caller heard

When the caller cuts in, the runner sends one report per interruption, in session order before the next final transcript. `playedText` is estimated from timing unless `playedTextExact` is true.

```ts
import { defineAgent } from "@voicethere/agent";

const heard = new Map<string, string>();

defineAgent({
  onAgentInterrupted: ({ sessionId, playedText, unplayedText }) => {
    heard.set(
      sessionId,
      `You said "${playedText}" and were cut off before "${unplayedText}".`,
    );
  },
  onUserSpeechFinal: async ({ sessionId, text }) => {
    const note = heard.get(sessionId);
    heard.delete(sessionId);
    const prompt = note ? `${note}\n${text}` : text;
    // pass `prompt` to your model
  },
});
```

### Agent state

```ts
import { setAgentState } from "@voicethere/agent";

setAgentState(sessionId, "tool_call", { detail: "order lookup" }); // detail is cut to 64 characters
```

Keep customer content out of `detail`.

### Older runners

Runners that do not advertise speak control (`isSpeakControlAvailable(ctx)` is `false`) keep the old behaviour. `speak()` still plays, its result is `unsupported`, and `cancelSpeech`, `setAgentState` and `onAgentInterrupted` do nothing. `setBargeIn` resolves `{ ok: false, reason: "unsupported" }`. A warning is logged once per session.

### Host logic (`@voicethere/agent/host`)

`SessionSpeakController` implements the parent-side rules: speak results, cancellation, flushing queued speaks on barge-in, and the interruption report. It has no transport, so the VoiceThere runner and local tooling both drive it with the same code.

## Per-participant voice

In a session with several participants, each one can have its own listening (STT) and speaking (TTS) settings: vendor, model or voice, and language. The runner tells you which settings a participant has in `ctx.client.voice` (on `onSessionStart` and `onClientJoin`), shaped `{ stt, tts }` with `{ provider, model?, voice?, language? }` per side. Providers use the public ids (`voicethere`, `openai`, `deepgram`, ...). `getClientVoice(sessionId, clientId)` returns the latest settings, and `getVoiceLanguage(sessionId, clientId?)` the latest language.

- `speak(sessionId, text, { clientId?, audience? })` speaks in the voice of `clientId`. Without it the runner uses the participant the reply answers (`inReplyTo`), then the one whose last final reached the agent. `audience` is `"all"` (default, everyone hears it) or `"target"` (only `clientId` hears it). `announce` takes the same options, and so does `speakAndChat`, where `"target"` skips the `chat_reply` because it would reach everyone. A bad `audience` or an empty `clientId` resolves `{ status: "failed", errorCode: "invalid_options" }` without sending. The runner can also answer `invalid_client` (unknown participant) or `client_left`.
- `setVoiceLanguage(sessionId, { clientId, ... })` changes one participant. Without `clientId` it changes every current participant and becomes the default that later joiners inherit, so pass `ctx.clientId` from `onUserLanguage` when you only mean the speaker. `onVoiceLanguageChanged` reports `clientId` and the resulting `stt` and `tts` sides.
- `disconnectClient(sessionId)` without a `clientId` throws (`invalid_client`) while more than one participant is connected; pass the `clientId` of the one to remove. `endSession(sessionId, { reason? })` ends the whole call: with several participants it sends one `disconnect_client` with `scope: "session"` and the `reason`, and the runner ends the session for everyone with that end reason. With one participant it sends the same message as `disconnectClient(sessionId, { reason })`. A runner that predates session-scoped disconnect rejects it and the call stays up. The flow `end` node and the LLM agent's fail-close use it.
- `getVoiceLanguage(sessionId)` follows a participant's language change only while that participant is alone in the session; with several participants a change stays on that participant, so read it with `getVoiceLanguage(sessionId, clientId)`.

Runners that do not set `clientVoiceAvailable` keep one voice per session. There `clientId` on `speak` is dropped (a warning is logged once per session), a `"target"` speak is not sent and resolves `unsupported` with `errorCode: "client_voice_unavailable"` so private text never reaches the others, and `setVoiceLanguage` with a `clientId` resolves `{ ok: false, reason: "unsupported" }` without sending. `isClientVoiceAvailable(sessionId)` tells you which case you are in.

## Session time limit

A project can end sessions after `max_session_minutes`. The agent controls the limit for the current session and can say goodbye before the close.

```ts
import {
  defineAgent,
  speak,
  disableSessionTimeLimit,
  enableSessionTimeLimit,
  getSessionTimeLimit,
} from "@voicethere/agent";

defineAgent({
  onSessionTimeLimit: async (ctx) => {
    // Runs before the client is told; the runner waits up to ctx.graceMs.
    await speak(ctx.sessionId, "Time is up, thanks for talking.").done;
  },
  onSessionStart: async (ctx) => {
    const state = await getSessionTimeLimit(ctx.sessionId);
    if (state.ok) console.log(state.state.remainingMs);
    await enableSessionTimeLimit(ctx.sessionId, {
      minutes: 10,
      reason: "Demo time is up. Sign up to keep building.",
    });
    // await disableSessionTimeLimit(ctx.sessionId);
  },
});
```

Elapsed time counts from the start of the session. Enabling a limit that is already past closes the session at once. `minutes` is an integer from 1 to 1440, `reason` is trimmed, at most 200 characters, without control characters; `reason: null` goes back to the project reason. The tier limits bound the project setting only; the agent is your own code and controls the session. Results are `{ ok: true, state }` or `{ ok: false, error }`; runners without support return `unsupported`.

## Speech to speech (`createRealtimeAgent`)

In a speech-to-speech session the runner runs a vendor realtime voice model that hears and speaks directly, with no separate speech-to-text, LLM and text-to-speech steps. Your agent supplies the instructions and the tools, and runs the tool calls the model makes.

```ts
import { defineAgent } from "@voicethere/agent";
import { createRealtimeAgent, defineTool } from "@voicethere/agent/llm";

const getTime = defineTool({
  name: "get_time",
  description: "Current date and time in UTC.",
  inputSchema: { type: "object", properties: {} },
  handler: () => new Date().toISOString(),
});

defineAgent(
  createRealtimeAgent({
    instructions: "You are a friendly voice assistant. Keep answers short.",
    tools: [getTime],
    hooks: {
      onUserTranscript: (text, { sessionId }) => console.log(sessionId, text),
    },
  }),
);
```

- A tool handler returns a string; return `JSON.stringify(...)` for structured data. A handler that throws, an unknown tool name and arguments that are not valid JSON all come back to the model as an error result, so it can tell the caller.
- Handlers get the same context object as LLM tools: `sessionId`, `callId`, `user`, `timeoutMs` and an abort `signal` that fires when the session ends or closes (`turnId` is not set). A result that arrives after the session ended is dropped. `requiresVerifiedUser` works too: the tool is offered only if the user is verified when the session starts, and every call is checked again.
- Every call writes one `llm tool call` log line, like the LLM agent. `toolCallLogs` sets what it holds: `"redacted"` (default), `"full"` or `"off"`.
- The tool list is sent once per session. `toolTimeoutMs` (default 15000) bounds one tool call.
- Hooks, all optional: `onUserTranscript(text, ctx)`, `onAgentTranscript(text, ctx)`, `onInterrupted(ctx)`, `onError({ code, message }, ctx)`. A hook that throws is logged and ignored.
- The `realtime-agent` template is a working starting point.

## Embeddings (`@voicethere/agent/llm`)

`createLlmEmbedder` returns an embedder for providers that publish an embeddings API: `openai`, `openrouter` and `gemini`. `anthropic` throws `LLM_EMBEDDINGS_UNSUPPORTED` (Anthropic has no embeddings API). Calls are bounded: 15 s per attempt, two retries on rate limits, 5xx and timeouts, 96 inputs per request. Returned vectors are L2-normalized (unit length) for every provider, so cosine similarity and inner product give the same ranking. Error messages never contain the input text.

```ts
import {
  createLlmEmbedder,
  DEFAULT_EMBEDDING_DIMS,
  DEFAULT_EMBEDDING_MODEL,
} from "@voicethere/agent/llm";
import { openai } from "@voicethere/agent/llm/openai";

const embedder = createLlmEmbedder({ provider: "openai", apiKey }, [openai]);
const { vectors } = await embedder.embed({
  model: DEFAULT_EMBEDDING_MODEL.openai,
  inputs: ["hello"],
  dimensions: DEFAULT_EMBEDDING_DIMS, // 512
});
```

## Knowledge base (RAG) on Project Redis (`@voicethere/agent/llm`)

`createRedisKnowledgeBase` indexes Markdown documents in the project's Redis (Redis 8 Query Engine, HNSW vector index, cosine) and returns the chunks closest to a question. It needs `ioredis` in your agent and an embedder from `createLlmEmbedder`. Redis 7 has no vector search: the call fails with `KB_REDIS_ERROR`.

```ts
import {
  createLlmEmbedder,
  createRedisKnowledgeBase,
  DEFAULT_EMBEDDING_DIMS,
  DEFAULT_EMBEDDING_MODEL,
} from "@voicethere/agent/llm";
import { openai } from "@voicethere/agent/llm/openai";
import pricing from "./knowledge/pricing.md";

const kb = createRedisKnowledgeBase({
  redisUrl: process.env.AGENT_REDIS_URL,
  documents: [{ id: "pricing.md", text: pricing }],
  embedder: createLlmEmbedder({ provider: "openai", apiKey }, [openai]),
  model: DEFAULT_EMBEDDING_MODEL.openai,
  dims: DEFAULT_EMBEDDING_DIMS,
});
await kb.ensureIndexed(); // embeds only when the documents, model or dims changed
const hits = await kb.search("how much is the starter plan?", 4);
// [{ text, title: "Pricing › Plans", source: "pricing.md", score }]
```

- Documents are split on `#`..`###` headings into chunks of about 300 words with 50 words of overlap. The same content (documents, model, dimensions) is not embedded twice, also across workers: one worker builds, the others wait and report `built-by-other-worker`. Each content version has its own index (`kb:<namespace>:idx:<hash>`), so during a rolling deploy old and new workers each search their own version. Open knowledge bases keep their version alive with a heartbeat; an index whose workers stopped is dropped about 90 s later (`gc()` forces a pass).
- Vectors have no TTL, so `maxmemory-policy volatile-lru` never evicts them. The index refuses to grow past 80 % of `maxmemory` (`KB_MEMORY_LIMIT`). Plan on about 6.5 KB per 300-word chunk at 512 dimensions, which puts roughly 30,000 chunks in a 256 MB Project Redis (estimate; measured figures follow). Two versions side by side during a deploy both count.
- Use a namespace per knowledge set (`namespace` option). Keys are `kb:<namespace>:...`.
- Log lines carry the namespace, chunk count and durations, never chunk or query text.

### Config block and the `search_knowledge` tool

An LLM agent turns retrieval on with a `knowledge` block in `voicethere.llm.json`:

```json
{
  "knowledge": {
    "store": "redis",
    "topK": 4,
    "embeddings": { "provider": "openai", "dimensions": 512 },
    "redis": { "namespace": "default" }
  }
}
```

`store` is `redis`, `supabase` or `off`. `embeddings.provider` is `openai`, `gemini` or `openrouter` (Anthropic has no embeddings API); `apiKeySecret` defaults to the top-level one when the provider is the same, and must be an `AGENT_*` secret name. Register the embeddings provider module in `providers`. With `store: "redis"` pass the documents to `createLlmAgent({ knowledge: { documents: [{ id: "pricing.md", text: pricing }] } })`; the agent needs `AGENT_REDIS_URL` (Project Redis) and indexes in the background on start. The model gets one tool, `search_knowledge({ query, k })`, which returns numbered chunks with title and score.

The `llm-agent` template ships this block with `"store": "off"` and a sample `knowledge/about.md`, so turning retrieval on is one edit. The `llm-mcp-service` template adds a project service as an MCP tool source; its example server is the public image `ghcr.io/voicethere/mcp-example-service`. The `llm-docs-rag` template answers from your own docs: build them into the public base image `ghcr.io/voicethere/docs-rag-mcp` (vector and full-text search, no API key) and run it as the project service; see `services/docs-rag-mcp`.

### Your own Supabase pgvector table

With `store: "supabase"` the agent searches a table in **your** Supabase project; VoiceThere never stores your vectors. Run this SQL in your own project, then fill the table yourself:

```sql
create extension if not exists vector;

create table documents (
  id bigint primary key generated always as identity,
  content text not null,
  embedding vector(512)
);

create or replace function match_documents (
  query_embedding vector(512),
  match_threshold float,
  match_count int
)
returns table (id bigint, content text, similarity float)
language sql stable
as $$
  select
    documents.id,
    documents.content,
    1 - (documents.embedding <=> query_embedding) as similarity
  from documents
  where 1 - (documents.embedding <=> query_embedding) > match_threshold
  order by documents.embedding <=> query_embedding asc
  limit least(match_count, 200);
$$;
```

It is adapted from the two Supabase guides ([Semantic search](https://supabase.com/docs/guides/ai/semantic-search) and [Vector columns](https://supabase.com/docs/guides/ai/vector-columns)). The returns clause `table (id bigint, content text, similarity float)` is required, and the vector size must match `knowledge.embeddings.dimensions` (512 by default).

```json
{
  "knowledge": {
    "store": "supabase",
    "embeddings": { "provider": "openai", "dimensions": 512 },
    "supabase": {
      "urlSecret": "AGENT_SUPABASE_URL",
      "keySecret": "AGENT_SUPABASE_KEY",
      "rpc": "match_documents",
      "matchThreshold": 0.5,
      "cacheTtlSeconds": 600
    }
  }
}
```

The agent calls `POST {AGENT_SUPABASE_URL}/rest/v1/rpc/match_documents` with the arguments `query_embedding`, `match_threshold` and `match_count` and reads `id`, `content` and `similarity` from each row. Use a key that may only execute that function (a restricted role), not a service-role key. With Project Redis enabled, identical questions are answered from a Redis cache for `cacheTtlSeconds` (10 minutes by default; cache entries have a TTL so they are evicted first when memory is full). `createSupabaseKnowledgeBase` and `searchKnowledgeTool` are exported for custom agents.

## Conversation flows (`@voicethere/agent/flow`)

A flow is a graph of nodes saved as `voicethere.flow.json`: speak, listen, wait, route by example sentences, condition, decision, set, http, mcp, llm, subflow, loop, exit and end. `createFlowAgent` runs it for voice and chat sessions, and the dashboard Flow tab edits the same file. Create a project from the `flow-agent` template to start (or from `airline-support` for a bilingual example):

```ts
import { defineAgent } from "@voicethere/agent";
import { createFlowAgent } from "@voicethere/agent/flow";
import { openai } from "@voicethere/agent/llm/openai";
import flow from "./voicethere.flow.json";

defineAgent(createFlowAgent({ flow, providers: [openai] }));
```

`createFlowAgent` migrates and validates the file at start and throws `FLOW_INVALID` with the first problems. Secrets are referenced by name only (`apiKeySecret`, `{ "secret": "AGENT_..." }`), and only `AGENT_*` project secrets reach the agent. The JSON schema is at `@voicethere/agent/flow/schema.json`.

A flow reply to a typed message reaches the client as `chat_reply` with the `turnId` of the flow turn that produced it. Pair a reply with its turn by that id, not by arrival order.

#### Decision node

A `decision` node picks one of several exits. Branches are checked in order and the first one whose rules match is taken. If none match, the flow continues at `default`. Each rule names its own variable, so a branch can test the last user message (`last.transcript`), the variable an `llm` node saved, an `mcp` node result or a field mapped from an `http` response. A flow can hold up to 16 branches per decision node, and branch ids must be unique within the node. The branch id `default` is reserved for the default path.

```json
{
  "id": "intent",
  "type": "decision",
  "branches": [
    {
      "id": "refund",
      "label": "Refund request",
      "rules": {
        "all": [
          {
            "var": "last.transcript",
            "op": "matches",
            "value": "refund|money back",
            "flags": "i"
          }
        ]
      },
      "next": "refundFlow"
    },
    {
      "id": "known",
      "rules": { "all": [{ "var": "lookup.result", "op": "exists" }] },
      "next": "greetKnown"
    }
  ],
  "default": "askAgain"
}
```

In the trace and the `flow_step` log, the exit of a decision node reports the branch id as `edge`, or `default` when no branch matched.

#### The `matches` operator

A rule with `"op": "matches"` tests a string variable against a regular expression in `value`. The pattern is compiled with the `u` flag, is limited to 500 characters, and `flags` may be `"i"` for case-insensitive matching. A non-string variable never matches. A pattern that does not compile is reported by validation as `FLOW_INVALID_REGEX`.

```json
{
  "var": "last.transcript",
  "op": "matches",
  "value": "^(yes|yeah)\\b",
  "flags": "i"
}
```

#### Tool node

A `tool` node calls one of your own tools, the ones you define with `defineTool` and pass to `createFlowAgent({ flow, tools })`, by name. No model is involved: the node runs the tool, parses its JSON result and saves fields of it into variables. Use it for lookups whose answer a later `decision` branches on. An `mcp` node reaches MCP sources only; use `tool` for a custom tool.

```json
{
  "id": "check",
  "type": "tool",
  "tool": "refund_eligibility",
  "args": { "ref": "{{ref}}" },
  "map": {
    "found": "/found",
    "eligible": "/eligible",
    "amountEur": "/amountEur"
  },
  "next": "found",
  "onError": "unavailable"
}
```

- `tool` is the custom tool's name. `args` holds strings (templates allowed), numbers and booleans, and is sent as the tool's input object.
- `map` copies fields of the JSON result into variables, as on an `http` node: variable name to JSON Pointer. A pointer that does not resolve sets its variable to `null`, so a second call never keeps a value from the first (unlike `http`, which leaves the variable as it is). Validation rejects a pointer that is neither `""` nor starts with `/` (`FLOW_MAP_POINTER`). `saveAs` stores the whole result in one variable. With neither, the result is saved as `<id>.result`. A result that is not a JSON object or array is kept as text.
- `timeoutMs` bounds the call (default 15 seconds).
- A tool that is slow, fails or returns an error sets `error.<id>` to `TOOL_TIMEOUT` (slower than `timeoutMs`), `TOOL_FAILED` (the tool threw, reported an error, or no custom tool has that name) or `TOOL_ERROR` (the call could not be made at all, for example the tool runtime failed to start), and takes `onError`.
- When you pass the project's tool names to `validateFlow` (`toolNames`), a `tool` that is not among them is the error `FLOW_TOOL_NODE_UNKNOWN`. Without the list the check does not run, and an unknown name fails at run time with `TOOL_FAILED`.
- In tests, a `tool` node is answered by a `tool` mock case, with the same shapes as `mcp`: `{ "tool": { "result": { "found": true } } }`, `{ "tool": { "isError": true, "content": "..." } }` or `{ "tool": { "error": "TOOL_ERROR" } }`.

#### Flow-wide error handler

Set `onError` at the top level of the flow to the id of a node that handles failures. Any `route`, `http`, `mcp`, `tool` or `llm` node without its own `onError` continues there when it fails. A node's own `onError` takes precedence. If a node has an error path and neither it nor the flow sets a target, validation reports `FLOW_MISSING_ERROR_TARGET`.

```json
{
  "version": 1,
  "start": "greet",
  "onError": "sorry",
  "models": {},
  "nodes": []
}
```

#### Sub-flows

A sub-flow is a named group of nodes that the main flow, or another sub-flow, can call. Use one to reuse a sequence (look up an order, ask for a date) or to keep a large flow readable. Sub-flows live under the top-level `subflows` key of the same file. They need no schema version change, and a flow without `subflows` behaves as before. A project must use `@voicethere/agent` 0.39.0 or later to run a flow that has them.

```json
"subflows": {
  "orderStatus": {
    "label": "Order status",
    "start": "fetch",
    "inputs": { "id": { "type": "string", "required": true } },
    "variables": { "state": { "type": "string", "default": "unknown" } },
    "outputs": ["state"],
    "nodes": []
  }
}
```

Sub-flow names match `^[A-Za-z][A-Za-z0-9_-]{0,63}$`. A sub-flow has its own `start`, and its nodes can only point at nodes of the same sub-flow. In the editor, the `exit` node is shown as "Return" and the `end` node as "End call".

**Calling and returning.** A `subflow` node names the sub-flow in `flow` and continues at `next` when the sub-flow returns. A sub-flow returns when it reaches an `exit` node. An `exit` node is only allowed inside a sub-flow (`FLOW_EXIT_IN_MAIN`). An `end` node inside a sub-flow ends the whole call, not just the sub-flow.

**Inputs and outputs.** An isolated sub-flow declares `inputs` (each with a type, an optional `default` and `required`) and local `variables`, and lists in `outputs` the names it hands back. The call maps values in with `inputs` (strings may use `{{templates}}` from the caller) and maps results out with `outputs`, written as `{ "<caller variable>": "<sub-flow output name>" }`. Validation reports a call that maps an unknown input (`FLOW_SUBFLOW_INPUT_UNKNOWN`), leaves out a required input that has no default (`FLOW_SUBFLOW_INPUT_MISSING`), or maps an output the sub-flow does not list or into a caller variable that is not declared (`FLOW_SUBFLOW_OUTPUT_UNKNOWN`). An entry in a sub-flow's own `outputs` must name one of its inputs or variables, or it is reported with the same code.

**Scopes.** An isolated sub-flow runs in its own variables: its inputs plus its `variables`. It cannot read the caller's variables. The only names it sees from the root are the prefixes `last.`, `session.` and `lastError.`. Variables set inside it are discarded on return, except the ones you map through `outputs`. With `"shareVariables": true` a sub-flow runs directly in the caller's variables and has no `inputs`, `variables` or `outputs` (`FLOW_SUBFLOW_SHARED_FIELDS`). A shared sub-flow can only be called from the main flow or from another shared sub-flow (`FLOW_SUBFLOW_SHARED_CALLER`), and it checks its references against the flow-level `variables`.

**Node ids.** Ids are unique inside the main flow and inside each sub-flow. An `http`, `mcp`, `tool`, `route` or `llm` node writes `error.<nodeId>` variables, so two such nodes with the same id, one in the main flow and one in a shared sub-flow (or in two shared sub-flows), would overwrite each other. Validation rejects this with `FLOW_SUBFLOW_ID_CLASH`. Isolated sub-flows may reuse ids, because their variables are separate.

**Cycles.** A sub-flow cannot call itself, directly or through other sub-flows (`FLOW_SUBFLOW_CYCLE`). A sub-flow that nothing calls produces the warning `FLOW_SUBFLOW_UNUSED`.

**Loops.** A `loop` node calls a sub-flow repeatedly. It takes the same `flow`, `inputs`, `outputs`, `next` and `onError` as a `subflow` node, plus `times` and an optional `until`.

- `times` is a whole number from 1 to 100 (`FLOW_LOOP_MAX`), or a single `{{variable}}` that holds a number. Anything else is `FLOW_LOOP_TIMES`. At run time a value of 0 or less is raised to 1 and a value above 100 is lowered to 100, and the trace event carries the warning `FLOW_LOOP_CAPPED`.
- `until` is a rule group checked against the caller's variables after each pass. When it matches, the loop stops early.
- Each pass sees `loop.index` (starting at 0) and `loop.count`. Outputs are copied back to the caller after every pass. Using `loop.index` or `loop.count` in the main flow is `FLOW_LOOP_VAR_OUTSIDE_LOOP`; in a sub-flow that no loop calls it is a warning with the same code.

#### Error handling with sub-flows

When a node fails, the flow looks for a handler in this order and uses the first one it finds:

1. The failing node's own `onError`.
2. The `onError` of the sub-flow that contains it (a node id inside that sub-flow).
3. The `onError` of the `subflow` or `loop` node that called the sub-flow. If there is none, the error leaves that frame too and the check repeats one level up. The sub-flow's variables are discarded and its outputs are not copied.
4. The flow-wide `onError`.
5. The top-level `errorSubflow`.
6. Otherwise the call ends with the reason `flow_error`.

Set `errorSubflow` to the name of a sub-flow that handles any failure nothing else caught, for example to apologize and end the call. It runs with `lastError.code` (the error code) and `lastError.node` (the id of the failing node, qualified as `<sub-flow>/<node id>` when the node is inside a sub-flow) set in the root variables. A variable you declare with the name `lastError` is rejected with `FLOW_VARIABLE_RESERVED`. The handler sub-flow must finish with an `end` node. An `exit` node in it is `FLOW_ERROR_SUBFLOW_EXIT`, and a required input without a default is `FLOW_ERROR_SUBFLOW_INPUTS`. If the handler itself fails and nothing inside it catches the error, the call ends with `flow_error`. It does not run a second time.

A main-flow node that has an error path no longer needs its own `onError` when the flow sets `onError` or `errorSubflow`. A `subflow` or `loop` node in the main flow with none of the three gets the warning `FLOW_ERROR_UNHANDLED`. Inside a sub-flow an unhandled error is always valid, because it leaves to the caller.

#### Traces and mocks with sub-flows

A node inside a sub-flow is named `<sub-flow>/<node id>` everywhere that identifies a node: the trace `nodeId`, the `flow_step` log and the keys of `voicethere.flow.mocks.json`. Main-flow ids stay as they are. A trace event for a sub-flow node also carries `flow` with the sub-flow name. The exit of a `subflow` node reports the first node of the sub-flow as `edge`, and a `loop` node reports `pass:<n>`. A call that fails and leaves the sub-flow reports the error code on the call node's exit.

Mock cases for a node in a sub-flow must use the qualified key. An unqualified key applies to the main-flow node with that id, or fails validation with `MOCK_UNKNOWN_NODE` when there is none. `flow mock generate` writes qualified keys.

#### Multilingual sub-flows

A sub-flow can run in its own language, so one flow serves callers in several languages without a copy per language.

- `language` on a `subflow` or `loop` node is an ISO 639-1 code (`"es"`) or a single `{{variable}}` that holds one. Anything else is `FLOW_LANGUAGE_INVALID`. The language is switched before the first node of the sub-flow runs and restored when it exits, or after an error leaves it. A call without `language` inherits the language it is called in, so nested sub-flows need no `language` of their own.
- A loop switches once and restores once, not on every pass.
- `translations` on a `speak` or `end` node maps a language code to the text spoken in that language. The node says `text` when the session language has no entry. An empty translation is the warning `FLOW_TRANSLATION_EMPTY`.
- The top-level `language` is the flow's base language: the session language until a call changes it. A flow that sets `language` on a call without a base language gets the warning `FLOW_BASE_LANGUAGE_MISSING`.
- The session language is the root variable `session.language`. `llm` nodes that speak (`speak: true`) are asked to reply in it; a node that only saves its answer is not, so put the language in its instructions or message (`{{session.language}}`) when the answer is spoken later. On a voice session the runtime switches speech recognition and the voice with it.
- On a voice session the switch first prepares the target language's speech pools. If they are not ready within 1.2 s, the agent speaks one wait message in the language being left (`waitMessages` of the project, else a built-in text such as "One moment, switching to Spanish."; `waitMessageMode: "off"` turns it off) and switches when the pools are ready. A warm switch plays nothing. The wait is capped at 25 seconds in total; past that the switch fails as below and the caller stays in the old language. Runners that do not report language-switch settings switch without the message and without the cap.
- When the switch fails the call node raises `LANGUAGE_SWITCH_FAILED`, which follows the normal error path above. In a mocks file, a case `{ "name": "...", "languageFails": true }` on a `subflow` or `loop` node makes the switch fail.

The `airline-support` template is a bilingual (English and Spanish) support desk built this way: the main flow asks which language the caller wants and calls a `desk` sub-flow with `"language": "{{lang}}"`, and the desk calls the baggage, rebooking, refund and hand-off sub-flows without a `language` of their own. In a tests file, `expect.languages` lists the languages the run switched to, in order, restores included: `["es", "en"]` for a Spanish call that ended normally, `[]` for a call that never switched.

#### Phone calls in flows

On a phone session (`ctx.call` is set) a flow can read the call and work with the keypad. Nothing here changes a flow that never runs on a phone.

- `{{session.transport}}` is `sip` on a phone session and `webrtc` otherwise. (`{{session.channel}}` is unchanged: `voice` or `chat`, how the caller is answered.)
- Variables: `{{call.from}}`, `{{call.to}}` (numbers), `{{call.callId}}` and `{{call.headers.<name>}}` (only headers the trunk passes through). On a browser session they render empty and a rule sees them as missing.
- `listen` takes `dtmf: { maxDigits, terminator, timeoutMs }`. `maxDigits` is 1 to 32 (default 1), `terminator` is `#` or `*` and is not stored, and `timeoutMs` (500 to 60000, default 5000) is the longest pause between two digits once the first has arrived. The first digit replaces the node's no-input timer. When the entry ends, `{{last.source}}` is `dtmf` and `{{last.digits}}` holds the digits. Speech still ends the node as before; then `{{last.source}}` is `speech` and `{{last.transcript}}` holds the words. These two variables are set only on a `listen` node that has `dtmf`. Digits that arrive while no such `listen` node waits are dropped, When the session started with a phone call, only digits from that caller count and digits from other clients are ignored. On a session a browser started, or with a runner that does not report the client, digits from any client count.
- `recording` with `action` `start`, `pause`, `resume` or `stop` calls the matching recording function. It goes to `next` when the runner applied it and to `onFailed` otherwise (recording disabled, not supported, timeout).
- `send_dtmf` plays `digits` to the phone caller, for example to move through a remote menu. `digits` is a literal or a template such as `{{extension}}#`; after rendering it must be 1 to 32 characters from `0-9`, `*`, `#`, `A-D` and `,` (a 500 ms pause). A literal that breaks this is a validation error (`FLOW_DTMF_DIGITS_INVALID`); a rendered one that breaks it takes `onFailed` without sending anything. `client` optionally names the client id to send to (a template is allowed); by default it is the session's phone client. It goes to `next` when the digits were sent and to `onFailed` for any other result, including a session without a phone leg.
- `dial` calls the number in `to` (a `+E.164` literal or a template) and adds the callee to the session. A literal `to` that is not `+E.164`, or is a `sip:` target, is a validation error (`FLOW_DIAL_TO_INVALID`); a rendered one that breaks this takes `onFailed`. `timeoutMs` (5000 to 60000, default 30000) is how long it may ring. It goes to `next` when the callee answers, to `onBusy` when the line is busy, to `onNoAnswer` when nobody picks up, and to `onFailed` for every other result, including a runner that cannot dial out. `onBusy` and `onNoAnswer` are optional and fall back to `onFailed`. Like `send_dtmf`, it works on voice sessions only.
- `speak` accepts `client` (a client id, a template is allowed) and `audience` (`all` or `target`). By default it speaks to the participant whose input the flow is handling, and `translations` are picked by that participant's speaking language. A `target` speak shows no caption, since a caption reaches everyone.

```json
{
  "id": "ask-pin",
  "type": "listen",
  "dtmf": { "maxDigits": 4, "terminator": "#" },
  "next": "check",
  "onNoInput": "ask-pin"
}
```

In flow tests, `run.dtmf("1234#")` presses keys and `run.sentDtmf` lists the digit strings the flow sent.

#### Complete example

A main flow that asks for an order number, looks the order up in an isolated sub-flow, and hands any unhandled failure to an error-handler sub-flow.

```json
{
  "version": 1,
  "start": "greet",
  "models": {},
  "variables": {
    "orderId": { "type": "string", "default": "" },
    "status": { "type": "string", "default": "" }
  },
  "errorSubflow": "apology",
  "nodes": [
    {
      "id": "greet",
      "type": "speak",
      "text": "Hi, which order should I look up?",
      "next": "ask"
    },
    { "id": "ask", "type": "listen", "next": "setOrder", "onNoInput": "greet" },
    {
      "id": "setOrder",
      "type": "set",
      "assign": { "orderId": "{{last.transcript}}" },
      "next": "lookup"
    },
    {
      "id": "lookup",
      "type": "subflow",
      "flow": "orderStatus",
      "inputs": { "id": "{{orderId}}" },
      "outputs": { "status": "state" },
      "next": "tell"
    },
    {
      "id": "tell",
      "type": "speak",
      "text": "Your order is {{status}}.",
      "next": "bye"
    },
    { "id": "bye", "type": "end", "reason": "done" }
  ],
  "subflows": {
    "orderStatus": {
      "label": "Order status",
      "start": "fetch",
      "inputs": { "id": { "type": "string", "required": true } },
      "variables": { "state": { "type": "string", "default": "unknown" } },
      "outputs": ["state"],
      "nodes": [
        {
          "id": "fetch",
          "type": "http",
          "method": "GET",
          "url": "https://api.example.com/orders/{{id}}",
          "map": { "state": "/status" },
          "next": "back"
        },
        { "id": "back", "type": "exit" }
      ]
    },
    "apology": {
      "label": "Error handler",
      "shareVariables": true,
      "start": "sorry",
      "nodes": [
        {
          "id": "sorry",
          "type": "speak",
          "text": "Sorry, something went wrong on my side.",
          "next": "stop"
        },
        { "id": "stop", "type": "end", "reason": "flow_error_apology" }
      ]
    }
  }
}
```

Work on a flow from the terminal:

```bash
npx @voicethere/agent flow validate [file]
npx @voicethere/agent flow migrate [file] [--write]
npx @voicethere/agent flow mock generate [nodeId] [--seed N]
npx @voicethere/agent flow run [file] [--env file] [--mock [case]] [--record] [--trace out.json] [--step] [--values]
```

`flow validate` prints one line per problem (node, JSON Pointer, code, message) and exits 1 when there is an error. `flow run` reads what you type and prints what the agent says. By default it makes real HTTP, MCP and LLM calls with the keys from the env file you name. With `--mock` it answers those nodes from `voicethere.flow.mocks.json` instead, so no key or network is needed. `--record` saves the real answers as mock cases, with secret values and auth headers removed. Press Ctrl-C to stop a run: the recording and the trace collected so far are written first, then it exits with code 130. In `--step` mode, Ctrl-C exits without saving the trace or recording.

#### Testing a flow

`@voicethere/agent/flow/testing` runs a flow through the same engine the runner uses, on text, so you can test it in your own CI. It needs no VoiceThere key, no LLM key and no network, and a failing test never blocks a publish. The `flow-agent` template ships a working setup: `flow.test.ts`, a `voicethere.flow.tests.json` file and a GitHub Actions workflow.

**Run in CI.** Three commands after `npm ci`, no secret. Run them from the project root (the folder with `package.json`). The paths below are where `voicethere init --template flow-agent` puts the flow files, in `flow-agent/`. The commands read `voicethere.flow.json` and its siblings from the current folder by default, so in a project that keeps them at the root, drop the path options.

```bash
npx @voicethere/agent flow validate flow-agent/voicethere.flow.json
npm test
npx @voicethere/agent flow test --reporter junit --file flow-agent/voicethere.flow.tests.json --flow flow-agent/voicethere.flow.json --mocks flow-agent/voicethere.flow.mocks.json > flow-tests.xml
```

Run them one after another and stop at the first one that fails. The `flow-agent` template already contains the GitHub Actions workflow at `.github/workflows/flow-tests.yml`. On GitLab CI:

```yaml
flow-tests:
  image: node:22
  script:
    - npm ci
    - npx @voicethere/agent flow validate flow-agent/voicethere.flow.json
    - npm test
    - npx @voicethere/agent flow test --reporter junit --file flow-agent/voicethere.flow.tests.json --flow flow-agent/voicethere.flow.json --mocks flow-agent/voicethere.flow.mocks.json > flow-tests.xml
  artifacts:
    when: always
    reports:
      junit: flow-tests.xml
```

`flow test [--file voicethere.flow.tests.json] [--flow file] [--mocks file] [--filter text] [--reporter text|junit]` exits 0 when every scenario passes, 1 when a scenario fails, the flow is invalid or `--filter` matches nothing, and 2 when the tests file cannot be read or does not match its schema (`@voicethere/agent/flow/tests-schema.json`). A usage error, such as an unknown option or a `--reporter` other than `text` or `junit`, also exits 1. `--reporter junit` writes the XML to stdout and everything else to stderr.

**Jest.** A project from `voicethere init --template flow-agent` already has the `test` script and dev dependencies, so `npm test` works. For an older project, or your own setup: the package is an ES module, so Jest must run your tests as ES modules. Install `jest @swc/core @swc/jest`, set `"test": "node --experimental-vm-modules node_modules/jest/bin/jest.js"` and use the template's `jest.config.js` (`extensionsToTreatAsEsm: [".ts"]` and `@swc/jest` with `module: { type: "es6" }`). Vitest needs no such setup.

```ts
import { createFlowTestRun } from "@voicethere/agent/flow/testing";
import { loadFlowFiles, realHttp } from "@voicethere/agent/flow/testing/node";
import "@voicethere/agent/flow/testing/jest"; // matchers; under vitest without globals call registerFlowMatchers(expect)

const { flow, mocks } = loadFlowFiles(); // voicethere.flow.json + voicethere.flow.mocks.json from the folder (default: cwd)

test("an invoice question gets the invoice status", async () => {
  const run = createFlowTestRun(flow, { mocks, cases: { lookup: "found" } });
  await run.start();
  await run.say("I have a question about my invoice");
  expect(run).toHaveVisited(["topic", "lookup", "billingReply"]);
  expect(run).toHaveSaid(/latest invoice is paid/i);
});
```

`createFlowTestRun(flow, options)` validates the flow first and throws `FlowTestError` with `FLOW_INVALID` (or `MOCKS_INVALID`, `CASE_UNKNOWN`). Options: `mocks`, `cases` (node id to case name), `override` (an inline answer for a node, wins over `cases`), `vars`, `channel` (`"chat"` by default), `now`, `maxStepsPerTurn` and `http`. A node with no mock answer fails with `MOCK_MISSING` and the node id. Node ids inside a sub-flow are `<sub-flow>/<node id>`.

The run gives you `start()`, `say(text)`, `dtmf(digits)`, `silence()` and `stop()`, and the state `replies`, `path`, `vars`, `ended`, `errors` and `trace`. `silence()` is a caller who stays quiet: it fires the `listen` node's no-input timer. A `wait` node advances a virtual clock, so a test never sleeps. Calling `say` before `start` throws `NOT_STARTED`, and after the call ended `ALREADY_ENDED`. Each turn returns the replies, path and end state of that turn only; `run.path` covers the whole run.

Matchers: `toHaveVisited(id | ids)` (in order, other nodes may sit between), `toHaveSaid(text | regex)`, `toHaveEndedWith(reason)`, `toHaveHandledError(nodeId, code?)`, `toHaveUnhandledError(code?)` and `toHaveVar(name, value?)`.

**Outside calls, three ways.**

- Mock answers: `http` (`{ status, body }` or `{ error: "HTTP_TIMEOUT" | "HTTP_NETWORK" }`), `mcp`, `tool` (a custom tool, same shape as `mcp`), `llm` and `route` nodes answer from the mocks file or from `override`.
- Your own server: `realHttp({ only: ["lookup"], baseUrl: { "https://api.example.com": base } })` makes the `lookup` node call for real. A request to exactly that origin is sent to `base` (for example an Express app listening on port 0) with its path and query kept. Other `http` nodes keep their mocks. Without `only`, every `http` node calls out.
- nock or msw: `realHttp({ only: ["lookup"] })` uses the global `fetch`, so nock 14 or later and msw can answer the call and check the request.

A real call is bounded in real time by the node's `timeoutMs` (default 5 seconds) and fails with `HTTP_TIMEOUT` when it runs out. Error codes are the engine's: `HTTP_TIMEOUT`, `HTTP_NETWORK`, `HTTP_<status>` (for example `HTTP_404`), and the codes of the `mcp`, `tool`, `llm` and `route` nodes.

supertest sends a request into a server you own and checks the answer, so it tests your API and not your flow. It cannot see what the flow sends out. Use it for your backend, and start the same `app` on a port for the "your own server" way, so one app serves both kinds of test.

## Multiplayer / shared state

Each end-user connection must call **`startSession()`** once — one orchestrator session id per client (one signaling room per client). Do **not** join multiple browsers to the same session credentials.

When the VoiceThere project has **`shared_child_per_session`** enabled, every session on a runner pod shares **one** sandboxed `agent.js` process. Your handlers receive `sessionId` equal to the orchestrator session id (see `onClientJoin` / `onSessionStart`). Use that id with `speak`, `sendToClient`, and `broadcastToClients` to target the right WebRTC client.

The runtime processes parent IPC **in order per `sessionId`** while different sessions run independently — safe for greet-on-join and load with many concurrent connections.

For isolated voice agents (default), leave **`shared_child_per_session`** disabled — each session gets its own child process.

See [`templates/game-sync/agent.ts`](./templates/game-sync/agent.ts) for a data-only authoritative server example (60Hz server-side movement + collisions, 30Hz quantized snapshots, client render-only). Start simpler with [`templates/world-sync`](./templates/world-sync) (JSON) or [`templates/world-sync-binary`](./templates/world-sync-binary) (`ArrayBuffer` poses).

### Game servers + parent/child IPC payload size guidance

For game-server style agents, state updates are sent back and forth between the trusted parent and sandboxed child over IPC (`process.send` / `process.on("message")`) using Node V8 serialization.

Current guidance:

- V8 serialization is fast enough for typical real-time sync payloads up to about **64kB**
- That is roughly **16,000 `float32` values** (4 bytes each)

If you need larger/faster transfers, we can support an alternative transport strategy, for example:

- direct process-to-process streaming over `stdin`/`stdout`
- shared-memory IPC between processes via a dedicated package

If you require this, please open an issue in this repository and we will prioritize implementation accordingly.

## Building your agent bundle

**Recommended:** bundle with the package CLI (same esbuild settings VoiceThere uses in production):

```bash
npm install @voicethere/agent
npx @voicethere/agent build
# or: npx @voicethere/agent build --entry src/agent.ts --outfile dist/agent.js
```

Defaults: entry `agent.ts`, output `dist/agent.js`. Upload the bundle (or point `AGENT_BUNDLE_PATH` at it locally). The CLI inlines npm dependencies (e.g. `ioredis`) into one file and wires `createRequire` for Node built-ins (`events`, `net`, `stream`, …) so the sandbox child does not need `node_modules` on disk.

After building, run **`npx @voicethere/agent verify-start --no-build --bundle dist/agent.js`** to confirm the bundle loads under production `--permission` flags (catches errors like `Dynamic require of "events" is not supported`).

## Sandbox and security model

Customer code runs in a **forked child process**, separate from the trusted agent runner parent (WebRTC, speech stack, TTS). Security is layered:

```text
┌──────────────────────────────────────────────────────────────┐
│  Agent runner parent (trusted) — WebRTC, speech stack, TTS   │
│    fork(loader-entry.js, execArgv: [--permission, …])       │
│         │ IPC (process.send / on('message'))                  │
│         ▼                                                     │
│  Customer child — Node Permission Model + stripped env      │
│    loader-entry.js → import(your agent.js)                   │
└──────────────────────────────────────────────────────────────┘
```

### Layer 1 — Process isolation

| Mechanism                  | What it means for your bundle                                                                                                            |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **Separate process**       | Crash or `process.exit` in your bundle does not take down the parent voice stack                                                         |
| **IPC only for media**     | WebRTC, mic, STT, and TTS go through the parent — use `defineAgent`, `speak`, and speech events                                          |
| **Stripped `process.env`** | Child receives only `NODE_ENV`, internal loader path, and allowlisted keys (`SESSION_ID`, `PROJECT_ID`, `BUILD_ID`) — not parent secrets |
| **Console redirection**    | `console.log` / `warn` / `error` → IPC logs                                                                                              |

### Layer 2 — Node `--permission` (runtime-enforced)

The parent starts the child with Node’s [Permission Model](https://nodejs.org/api/permissions.html) (Node **26+** on VoiceThere runners). Capabilities are **deny-by-default**; only explicitly granted flags apply.

**Granted today** (via `execArgv` on `fork()`):

| Flag                                | Effect                                                                            |
| ----------------------------------- | --------------------------------------------------------------------------------- |
| `--permission`                      | Enables restriction mode                                                          |
| `--allow-fs-read=<loaderDir>`       | Read files under the child loader directory                                       |
| `--allow-fs-read=<bundleParentDir>` | Read files under the **directory containing your `agent.js`** (see below)         |
| `--allow-net`                       | Outbound network (HTTPS/fetch, TCP) for customer LLM and tool APIs (Node **26+**) |
| `--allow-net=<host>`                | Reserved for project Redis host entries when Node supports host-scoped net ACLs   |

**Not granted → blocked at runtime:**

| Missing flag                     | What fails                                                   |
| -------------------------------- | ------------------------------------------------------------ |
| No `--allow-child-process`       | `child_process`, `exec`, `spawn`, `fork`                     |
| No `--allow-fs-write`            | Any file write (`writeFile`, logs to disk, etc.)             |
| No extra `--allow-fs-read` paths | Reading `/etc/passwd`, parent files, etc. outside bundle dir |
| No `--allow-addons`              | Native `.node` addons (`bcrypt`, `sharp`, …)                 |
| No `--allow-worker-threads`      | `worker_threads`                                             |
| No `--allow-wasi`                | WASI modules                                                 |

This is **not** an import allowlist — Node gates **capability classes**, not package names. Using `node:fs` inside the allowed read tree can work; using it on `/etc/passwd` does not.

**Network under `--permission` (Node 26+).** Outbound network is blocked unless boolean `--allow-net` is passed. VoiceThere runners always grant `--allow-net` so sandboxed agents can `fetch` LLM and tool APIs. When `AGENT_REDIS_URL` is set, the runner also emits `--allow-net=<redis-host>` entries (forward-compatible with future host-scoped ACLs). **Private cluster addresses** remain unreachable from the child via platform network isolation — use IPC for voice, not in-cluster HTTP.

**Console lines.** `console.*` inside a session handler, and in timers or promises started there, is stored with that session. Lines from module load, webhooks or other code outside a handler have no session. `agentLog` is unchanged.

**Node warnings.** The child runs with `--no-warnings`, and a preload forwards each Node process warning (deprecations, experimental flags, `MaxListenersExceededWarning`, `process.emitWarning`) to the runner over IPC. Warnings are not written to your agent logs. To see them in your own logs, add `process.on("warning", (w) => console.warn(w.name, w.message))`. `voicethere` local runs print them to your terminal.

### Bundle directory vs single file

`--allow-fs-read` is applied to **`dirname(bundlePath)`**, not only the `.js` file:

```text
/app/agents/my-build/
  agent.js          ← entry (AGENT_BUNDLE_PATH)
  helper.js         ← importable if your bundle references it
  data.json         ← readable via fs if you import/read it
  node_modules/     ← JS-only deps may resolve; native addons still blocked
```

| Artifact in bundle dir                            | Works?                                                       |
| ------------------------------------------------- | ------------------------------------------------------------ |
| Single bundled `agent.js` (recommended)           | Yes                                                          |
| Extra pure `.js` / `.json` siblings               | Usually yes (same allowed tree)                              |
| `node_modules/` with **JavaScript-only** packages | Often yes (Node resolves imports by reading under that tree) |
| **Native** npm packages (`.node` binaries)        | **No** — requires `--allow-addons` (not enabled)             |
| Packages that **spawn subprocesses**              | **No** — no `--allow-child-process`                          |

Prefer **one esbuild bundle** so production behavior matches `npm run verify:local`.

### Layer 3 — Platform policy

| Capability                                      | Behavior                                                                                                                                             |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Outbound network** (`fetch`, `http`, `https`) | **Public internet:** allowed — typical for LLM/tool calls from your agent code. **Internal platform / private network:** blocked on hosted sessions. |
| **`process.exit`**                              | Not blocked — kills your agent leg; parent may play crash TTS                                                                                        |
| **Direct WebRTC / mic / STT / TTS**             | Parent only — use `speak()` and speech event handlers                                                                                                |

### What you should use in agent code

**Supported**

- `@voicethere/agent` (`defineAgent`, `speak`, `agentLog`, `onSpeechEvent`, …)
- Pure TypeScript/JavaScript logic and in-memory state
- **`fetch` / HTTP(S) to public APIs** (LLMs, tools, your backends on the internet)
- Allowlisted env from `onSessionStart` (`SESSION_ID`, `PROJECT_ID`, `BUILD_ID`)
- `SPEECH_EVENT_TYPE` from `@node-webrtc-rust/sdk/voice` at build time (avoid bundling the full SDK runtime into the child when possible)

**Blocked or unsupported**

- Subprocesses, shells, `child_process`
- Arbitrary filesystem access outside your bundle deployment directory
- File writes
- Native Node addons (`.node`)
- `worker_threads` (not allowed)
- Direct WebRTC / mic / STT / TTS (use parent IPC)
- Reachability to internal platform addresses from hosted sessions

**Pre-publish checklist**

1. `npx @voicethere/agent verify` — build your bundle and run static checks
2. Deploy the bundle to VoiceThere (platform upload or CLI when available)

For iterative work: `npx @voicethere/agent build` then `npx @voicethere/agent verify --no-build`.

## Build outputs

| Path            | Purpose                                                        |
| --------------- | -------------------------------------------------------------- |
| `dist/index.js` | Published npm library entry                                    |
| `dist/agent.js` | Example bundle (`examples/agent.ts`) for local runner / verify |

## Scripts

```bash
npm run build           # compile SDK + example bundle (repo dev)
npm run build:lib       # compile SDK only (tsc → dist/)
npm run verify:local    # repo dev: build example + static verify
npm run test            # vitest (Redis Lua tests skip without a server)
npm run test:ci         # typecheck + vitest
npm run test:redis      # Lua + game-sync Redis agent tests (needs Redis)
```

World-sync coverage: JSON / binary / game-sync / redis-sync handler tests always run in memory. Lua allocate/release/slot-patch and the game-sync Redis agent path run against a real Redis when available:

1. `AGENT_TEST_REDIS_URL` or `REDIS_URL` (db defaults to 15 if omitted)
2. `redis://127.0.0.1:6379/15` if a server is already up
3. `redis-server` on PATH (ephemeral port)
4. `docker run redis:7-alpine` (disable with `AGENT_TEST_REDIS_DOCKER=0`)

CI starts a Redis service and sets `AGENT_TEST_REDIS_URL`. Mini-redis is only a PING mock for sandbox allow-net tests — it cannot run `EVAL`.

Customer project:

```bash
npx @voicethere/agent build    # bundle agent.ts → dist/agent.js
npx @voicethere/agent verify   # build + static checks
```

## Local MCP server

`npx @voicethere/agent mcp [dir]` starts an MCP server for the project in `dir` (default: the current directory). It lets an AI coding tool, or the dashboard at `app.voicethere.dev`, read and edit your flow, run its tests, chat with the agent and, with the optional packages below, hold a voice call, all on your machine. The project's files stay on your machine; the server sends them only to the paired dashboard tab, and network calls come from model downloads, the dashboard's key check, speech vendors you configure and your own agent code. Point it only at projects you trust: the server builds and runs the project's agent code.

The project builds without the LLM vendor SDKs (`openai`, `@anthropic-ai/sdk`, `@google/genai`), so you can list tools and run flow tests before installing one. Chatting with the agent needs the SDK of the provider it uses; without it the LLM call fails with `LlmProviderSdkMissingError`, whose message gives the install command, for example `npm install openai@7.43.0` for OpenAI and OpenRouter.

### Connect a coding tool (stdio)

Claude Code:

```bash
claude mcp add voicethere -- npx @voicethere/agent mcp /path/to/project
```

Cursor, in `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "voicethere": {
      "command": "npx",
      "args": ["@voicethere/agent", "mcp", "/path/to/project"]
    }
  }
}
```

Use the absolute path of the project folder. See Cursor's MCP documentation for where the config file lives.

A stdio client starts the server itself and talks to it over the pipe, so it acts with your permissions on the project folder.

### Connect the dashboard (HTTP and pairing)

```bash
npx @voicethere/agent mcp /path/to/project --http
```

The server listens on `127.0.0.1` only (port 4870; `--port 0` picks a free one). The dashboard first sends a grant signed by VoiceThere. The server checks it and only then prints the verified user, organization and project with an 8-digit code in the terminal. You type that code into the dashboard. A session is then bound to the dashboard's Origin and to one project, so a page on another site cannot use it. Further dashboard origins need `--allow-origin <origin>`. Other options: `--models-dir <path>`, `--pairing-output text|json`, `--grant-keys-url <origin>=<url>` and `--grant-public-key <origin>=<file>`; `--help` lists them all.

### Tools

| Area      | Tools                                                                                                                                                         |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Project   | `project_info`, `project_list_files`, `project_read_file`, `project_write_file`, `project_delete_file`, `project_export_workspace`, `project_apply_workspace` |
| Flow      | `flow_load`, `flow_validate`, `flow_save`, `flow_run_tests`, `flow_sim_start`, `flow_sim_say`, `flow_sim_silence`, `flow_sim_stop`, `tools_list_custom`       |
| Text chat | `chat_start`, `chat_send`, `chat_events`, `chat_stop`                                                                                                         |
| Settings  | `settings_get`, `settings_update`, `secrets_list`, `secrets_set`, `secrets_delete`                                                                            |
| Models    | `models_list`, `models_download`, `models_download_status`                                                                                                    |
| Voice     | `voice_config_get`, `voice_session_start`, `voice_session_stop`                                                                                               |

File, flow and settings writes take an `expectedRevision`; a stale one fails with `CONFLICT`, so two editors cannot overwrite each other. Errors come back as `{ "code", "message" }` with codes such as `PATH_DENIED`, `INVALID`, `NOT_FOUND` and `BUILD_FAILED`.

Settings live in `voicethere.project.json`. Secrets are written to `.voicethere/secrets.env` (mode 0600, git-ignored) and their values are never returned by any tool. `tools_list_custom` gets the names of your `defineTool` tools by loading the built agent in a sandboxed child process.

### Local voice

`voice_config_get` reports what a call still needs, `voice_session_start` returns a signaling URL and join token for the dashboard, and `voice_session_stop` ends the call. Voice works under these conditions:

- HTTP mode only. On stdio, `voice_session_start` fails with `VOICE_HTTP_ONLY`.
- The optional packages `@node-webrtc-rust/helpers`, `@node-webrtc-rust/signaling` and `@node-webrtc-rust/voice-catalog`, version 0.23.5 or newer, are installed next to `@voicethere/agent`. Without them: `VOICE_DEPS_MISSING`.
- Speech is configured and ready: local sherpa models for speech-to-text, text-to-speech and language ID (fetch them with `models_download`), or vendor keys stored with `secrets_set`. Anything missing gives `VOICE_NOT_READY` with the list. `azure` and `aws` are not supported locally yet.

Models are downloaded with pinned checksums into `--models-dir`, else `VOICETHERE_MODELS_DIR`, else a per-user cache folder.

Voice signaling opens no port of its own. It runs inside the same process behind the same pairing check, and each session gets its own credential.

### Known limits

- On Windows the bundled `tar` (bsdtar) may lack bzip2 support, so a model download can fail there. Use vendor keys instead.
- `WEBRTC_DEBUG=1` output contains the per-session voice credential. Do not share those logs.
- One agent session runs at a time, either a text chat or a voice call. Starting a voice call ends a running chat; starting a chat during a call fails with `SESSION_ACTIVE`. At most 4 simulator sessions stay live; starting a fifth stops the oldest.

## Release

See [`scripts/RELEASE.md`](./scripts/RELEASE.md) — tag `release/X.Y.Z` triggers npm publish (same workflow pattern as [`node-webrtc-rust`](https://github.com/akirilyuk/node-webrtc-rust)).

## Related

| Repo                                                                          | Purpose                                                       |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------- |
| VoiceThere agent runner (internal session worker)                             | Hosts your `agent.js` bundle in production and local E2E      |
| [`voicethere/cli`](https://github.com/voicethere/cli)                         | CLI for the VoiceThere platform (projects, deploys, sessions) |
| [`akirilyuk/node-webrtc-rust`](https://github.com/akirilyuk/node-webrtc-rust) | WebRTC + voice SDK (`SpeechEvent` types)                      |

## License

MIT — see [LICENSE](./LICENSE).
