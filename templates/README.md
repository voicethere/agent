# Agent templates

`@voicethere/agent` is the single source of truth for starter templates. Each template lives in its own folder under `templates/<id>/` with a `README.md` and an `agent.ts` entry.

Import the registry from `@voicethere/agent/templates`:

```typescript
import {
  listTemplates,
  getTemplate,
  resolveTemplateEntryPath,
  loadTemplateSources,
  loadTemplateBundle,
  hasSeedBundle,
} from "@voicethere/agent/templates";
```

## Product vs e2e

| Kind        | Dashboard create                                                                                                                                                                                                                       | Prebuilt seed bundle                 | Typical consumer                  |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | --------------------------------- |
| **product** | Yes (`echo`, `echo-dc`, `voice-starter`, `language-switch`, `speaker-gate`, `world-sync`, `world-sync-binary`, `game-sync`, `voice-showcase`, `recording-consent`, `positional-tts`, `spatial-showcase`, `webhooks`, `webhooks-redis`) | Yes — `dist/templates/<id>/agent.js` | Platform project create           |
| **e2e**     | No                                                                                                                                                                                                                                     | No — build from sources at test time | VoiceThere end-to-end smoke tests |

Product templates always set `seedOnCreate: true`. CI fails if a product template is missing its prebuilt bundle after `npm run build`.

## Sources vs prebuilt

- **Sources** live under `templates/<id>/` in the published package (editable TypeScript plus a README).
- **Prebuilt** bundles are derived artifacts at `dist/templates/<id>/agent.js` for product templates only.
- `loadTemplateSources(id)` returns `{ path, content }[]` — the canonical tree for a future web editor.
- `loadTemplateBundle(id)` returns prebuilt bytes for platform seed/deploy (runner-ready `agent.js`).

Build a template locally:

```bash
npx @voicethere/agent build --entry templates/echo/agent.ts --outfile dist/agent.js
```

Prebuild all product seed bundles (also runs in `npm run build`):

```bash
npm run build:templates
```

## World sync (data-only)

Three product templates cover positional / world sync, from JSON to Redis:

| Id                  | Channel                                                            | State                               |
| ------------------- | ------------------------------------------------------------------ | ----------------------------------- |
| `world-sync`        | `onDataChannelMessage` (JSON)                                      | One agent, in-memory, no Redis      |
| `world-sync-binary` | `onDataChannelBinary` + `broadCastBinaryToClients` (`ArrayBuffer`) | One agent, in-memory, no Redis      |
| `game-sync`         | JSON control + quantized binary world frames (30 Hz)               | Redis when `AGENT_REDIS_URL` is set |

See each folder README for the wire format.

## Product templates

Each folder has its own README. Summary:

| Id                        | Folder                     | Summary                                                                                                                      |
| ------------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `echo`                    | `echo/`                    | Voice + chat echo                                                                                                            |
| `echo-dc`                 | `echo-dc/`                 | Data-channel echo, no TTS                                                                                                    |
| `voice-starter`           | `voice-starter/`           | Every speech event                                                                                                           |
| `language-switch`         | `language-switch/`         | Manual `setVoiceLanguage`, or runner auto-switch with a localized echo of the recognized text                                |
| `speaker-gate`            | `speaker-gate/`            | Caller speaker gate: `auto` listens to the enrolled caller only, `manual` labels every speaker; switch with `setSpeakerGate` |
| `world-sync`              | `world-sync/`              | JSON pose broadcast, one snapshot per 30 Hz tick when dirty                                                                  |
| `world-sync-binary`       | `world-sync-binary/`       | Binary pose `ArrayBuffer`, one snapshot per 30 Hz tick when dirty                                                            |
| `game-sync`               | `game-sync/`               | Authoritative 60 Hz sim, quantized binary snapshots at 30 Hz, Redis when set                                                 |
| `voice-showcase`          | `voice-showcase/`          | Conversational landing demo                                                                                                  |
| `recording-consent`       | `recording-consent/`       | Recording consent flow                                                                                                       |
| `positional-tts`          | `positional-tts/`          | Orbiting TTS                                                                                                                 |
| `spatial-showcase`        | `spatial-showcase/`        | Orbit / soundboard / proximity                                                                                               |
| `webhooks`                | `webhooks/`                | Inbound HMAC webhooks                                                                                                        |
| `webhooks-redis`          | `webhooks-redis/`          | Webhooks plus Redis counter                                                                                                  |
| `llm-agent`               | `llm-agent/`               | LLM voice and chat agent, tools, MCP, optional knowledge (RAG)                                                               |
| `realtime-agent`          | `realtime-agent/`          | Speech-to-speech agent: a vendor realtime voice model plus your tools (`createRealtimeAgent`)                                |
| `llm-language-switch`     | `llm-language-switch/`     | `llm-agent` that follows a mid-call language switch (runner auto-switch, VoiceThere speech both sides)                       |
| `llm-language-tutor`      | `llm-language-tutor/`      | English practice partner: `llm-agent` plus a lessons knowledge base (Redis)                                                  |
| `llm-store-support`       | `llm-store-support/`       | Support assistant for a sample store: Markdown knowledge (Redis) plus an MCP price tool on a project service                 |
| `llm-board`               | `llm-board/`               | Shared sticky-note board over the data channel with an LLM facilitator (no Redis)                                            |
| `llm-mcp-service`         | `llm-mcp-service/`         | `llm-agent` plus a project service that serves MCP tools                                                                     |
| `llm-docs-rag`            | `llm-docs-rag/`            | `llm-agent` answering from your docs via the `docs-rag-mcp` image                                                            |
| `llm-support-sticky-user` | `llm-support-sticky-user/` | `llm-agent` for support: verified users get their tickets and earlier conversations                                          |

## E2e templates

These were the end-to-end test fixtures; the tests resolve entries from the package, build them into ephemeral workdirs, and upload `dist/agent.js`.

| Id                | Source                                    | Purpose                                                                       |
| ----------------- | ----------------------------------------- | ----------------------------------------------------------------------------- |
| `echo-smoke`      | `echo-smoke/agent.ts`                     | voice-smoke, agent-smoke, cli-smoke                                           |
| `crash`           | `crash/agent.ts`                          | session-errors-smoke, crash-policy smokes                                     |
| `game-sync-smoke` | `game-sync-smoke/agent.ts`                | deploy-smoke, shared-child, idle smokes                                       |
| `redis-sync`      | `redis-sync/agent.ts` + `world-layout.ts` | redis-sync-smoke (quantized keyframe/delta frames at 20 Hz, Redis world blob) |
| `mix-smoke`       | `mix-smoke/agent.ts`                      | voice-data-mix-smoke                                                          |

**Note:** Product `echo` is not the same as e2e `echo-smoke` — keep both ids.

## Verify sandbox (no WebRTC)

```bash
npx @voicethere/agent verify
```
