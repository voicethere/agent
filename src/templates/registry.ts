export type TemplateKind = "product" | "e2e";

export type TemplateCategory =
  "voice" | "data" | "voice-data" | "integration" | "debug";

export interface AgentTemplateDefinition {
  id: string;
  /** Path relative to `templates/` (e.g. `echo/agent.ts`, `redis-sync/agent.ts`). */
  entry: string;
  kind: TemplateKind;
  /** When true, a prebuilt bundle is published at `dist/templates/<id>/agent.js`. */
  seedOnCreate: boolean;
  /** Short label for template pickers. */
  title: string;
  /** One sentence for template pickers; `description` stays the long text. */
  summary: string;
  /** Picker grouping. */
  category: TemplateCategory;
  description: string;
  /** All source files for this template (TypeScript, JSON, Markdown) (project-relative paths). */
  sourceFiles: string[];
  /** Extra npm dependencies for customer template workspaces (caret semver specs). */
  npmDependencies?: Record<string, string>;
  /** Dev-only npm dependencies for the customer workspace (exact pins). Not installed in the runtime image. */
  devDependencies?: Record<string, string>;
  /**
   * When true, `loadTemplateSources` keeps each file's folder relative to the
   * template (`test/fake-invoices-api.ts`) instead of flattening to the
   * basename. A registry path outside the template folder
   * (`.github/workflows/flow-tests.yml`) is returned as is, relative to the
   * project root. Off for the older templates, whose paths stay flat.
   */
  keepSourcePaths?: boolean;
  /**
   * Package path (an entry of `sourceFiles`) to project path, for a file whose
   * place in the package differs from its place in a project. All templates
   * share one `templates/` folder, so a second template's
   * `.github/workflows/flow-tests.yml` sits under its own folder in the package
   * but belongs at the project root. Every loader applies it.
   */
  projectPaths?: Record<string, string>;
  /** npm scripts added to the customer package.json. A fixed script with the same name wins. */
  scripts?: Record<string, string>;
}

export const AGENT_TEMPLATES: readonly AgentTemplateDefinition[] = [
  {
    id: "echo",
    entry: "echo/agent.ts",
    kind: "product",
    seedOnCreate: true,
    title: "Echo (voice + chat)",
    summary: "Echo debug agent with voice finals and DataChannel chat.",
    category: "debug",
    description:
      "Full echo debug agent — voice finals and DataChannel chat with TTS playback.",
    sourceFiles: ["echo/agent.ts"],
  },
  {
    id: "echo-dc",
    entry: "echo-dc/agent.ts",
    kind: "product",
    seedOnCreate: true,
    title: "Echo debug (DC events only)",
    summary: "Data-channel-only echo agent without TTS.",
    category: "debug",
    description:
      "Data-channel-only echo — relays speech events and chat without TTS.",
    sourceFiles: ["echo-dc/agent.ts"],
  },
  {
    id: "language-switch",
    entry: "language-switch/agent.ts",
    kind: "product",
    seedOnCreate: true,
    title: "Language switch",
    summary:
      "Detects the caller's language and switches speech recognition and voice mid-call, with a holding message and an unavailable notice.",
    category: "voice",
    description:
      "Switches STT and TTS independently from onUserLanguage, and can change one vendor mid-conversation. With project auto-switch on, the runner switches and replays the utterance, and the agent answers the recognized text in the new language. With auto-switch off, detection does not change either side until this agent calls setVoiceLanguage.",
    sourceFiles: ["language-switch/agent.ts"],
  },
  {
    id: "speaker-gate",
    entry: "speaker-gate/agent.ts",
    kind: "product",
    seedOnCreate: true,
    title: "Speaker gate",
    summary:
      "Listens to the enrolled caller only, or labels every speaker, and switches between the two mid-call.",
    category: "voice",
    description:
      "Shows the three speaker gate modes. In auto mode only the enrolled caller reaches the agent and a bystander is logged as ignored. In manual mode every final carries a speaker verdict (caller, other, unknown) and the agent answers the caller, saying one short line when it hears someone else. A chat command (speaker-gate:auto, manual, disabled, reset) or a spoken phrase switches the mode with setSpeakerGate.",
    sourceFiles: ["speaker-gate/agent.ts"],
  },
  {
    id: "voice-starter",
    entry: "voice-starter/agent.ts",
    kind: "product",
    seedOnCreate: true,
    title: "Voice starter",
    summary: "Starter agent covering every speech event.",
    category: "voice",
    description:
      "Voice starter covering every speech event — customize onUserSpeechFinal for your LLM.",
    sourceFiles: ["voice-starter/agent.ts"],
  },
  {
    id: "world-sync",
    entry: "world-sync/agent.ts",
    kind: "product",
    seedOnCreate: true,
    title: "World sync (JSON)",
    summary:
      "Data-only pose broadcast over onDataChannelMessage. One agent, no Redis.",
    category: "data",
    description:
      "Single-agent JSON world sync — onDataChannelMessage pose updates, in-memory, no Redis.",
    sourceFiles: ["world-sync/agent.ts"],
  },
  {
    id: "world-sync-binary",
    entry: "world-sync-binary/agent.ts",
    kind: "product",
    seedOnCreate: true,
    title: "World sync (binary)",
    summary:
      "Data-only ArrayBuffer poses with onDataChannelBinary. One agent, no Redis.",
    category: "data",
    description:
      "Single-agent binary world sync — onDataChannelBinary + sendBinaryToClient ArrayBuffer poses, no Redis.",
    sourceFiles: [
      "world-sync-binary/agent.ts",
      "world-sync-binary/protocol.ts",
    ],
  },
  {
    id: "game-sync",
    entry: "game-sync/agent.ts",
    kind: "product",
    seedOnCreate: true,
    title: "Game sync (multi-object DC)",
    summary: "Authoritative multi-object sync sample for real-time games.",
    category: "data",
    description:
      "Authoritative multi-object sync: 60 Hz sim, 30 Hz quantized int16 binary frames (live objects only); uses Redis when AGENT_REDIS_URL is set.",
    sourceFiles: [
      "game-sync/agent.ts",
      "game-sync/protocol.ts",
      "game-sync/world-layout.ts",
      "game-sync/sim.ts",
      "game-sync/redis.ts",
      "game-sync/quantize.ts",
    ],
    npmDependencies: { ioredis: "^5.11.1" },
  },
  {
    id: "voice-showcase",
    entry: "voice-showcase/agent.ts",
    kind: "product",
    seedOnCreate: true,
    title: "Voice showcase",
    summary:
      "Conversational demo: greeting, name, menu (weather, count, recipes, fun facts).",
    category: "voice",
    description:
      "Conversational voice showcase — greeting, name, menu (weather, count, recipe, fun fact).",
    sourceFiles: [
      "voice-showcase/agent.ts",
      "voice-showcase/conversation.ts",
      "voice-showcase/delivery.ts",
      "voice-showcase/weather.ts",
      "voice-showcase/recipes.ts",
      "voice-showcase/fun-facts.ts",
    ],
  },
  {
    id: "recording-consent",
    entry: "recording-consent/agent.ts",
    kind: "product",
    seedOnCreate: true,
    title: "Recording consent",
    summary:
      "Asks recording consent on connect, pauses for name and birthdate, resumes only if allowed.",
    category: "voice",
    description:
      "Recording consent flow — ask consent, pause capture for PII, resume when allowed.",
    sourceFiles: [
      "recording-consent/agent.ts",
      "recording-consent/conversation.ts",
    ],
  },
  {
    id: "positional-tts",
    entry: "positional-tts/agent.ts",
    kind: "product",
    seedOnCreate: true,
    title: "Orbiting TTS",
    summary:
      "Voice+Data demo: a TTS speaker circles each listener with per-client poses.",
    category: "voice-data",
    description:
      "Voice+Data demo — TTS speaker orbits each listener with per-client setTtsPose.",
    sourceFiles: ["positional-tts/agent.ts", "positional-tts/orbit.ts"],
  },
  {
    id: "spatial-showcase",
    entry: "spatial-showcase/agent.ts",
    kind: "product",
    seedOnCreate: true,
    title: "Spatial audio showcase",
    summary:
      "Voice+Data demo: orbiting sine tone and TTS, positional soundboard, and a proximity room via DataChannel join.",
    category: "voice-data",
    description:
      "Spatial audio showcase — orbiting sine + TTS, positional clip soundboard, proximity room via DataChannel commands.",
    sourceFiles: [
      "spatial-showcase/agent.ts",
      "spatial-showcase/protocol.ts",
      "spatial-showcase/sounds.ts",
      "spatial-showcase/room.ts",
      "spatial-showcase/orbit.ts",
      "spatial-showcase/orbit-session.ts",
      "spatial-showcase/sine.ts",
    ],
  },
  {
    id: "webhooks",
    entry: "webhooks/agent.ts",
    kind: "product",
    seedOnCreate: true,
    title: "Inbound webhooks",
    summary:
      "Verifies inbound webhooks with HMAC, then fans out over DataChannel and speech.",
    category: "integration",
    description:
      "Inbound webhook handler — HMAC verify on raw body, then DataChannel + speak fan-out.",
    sourceFiles: ["webhooks/agent.ts"],
  },
  {
    id: "webhooks-redis",
    entry: "webhooks-redis/agent.ts",
    kind: "product",
    seedOnCreate: true,
    title: "Inbound webhooks (Redis)",
    summary:
      "Webhook handler with a Redis shared counter and DataChannel fan-out.",
    category: "integration",
    description:
      "Webhook handler with Redis atomic shared counter plus DataChannel fan-out.",
    sourceFiles: ["webhooks-redis/agent.ts"],
    npmDependencies: { ioredis: "^5.11.1" },
  },
  {
    id: "llm-agent",
    entry: "llm-agent/agent.ts",
    kind: "product",
    seedOnCreate: true,
    title: "LLM agent",
    summary:
      "Voice and chat agent powered by an LLM, with tools and MCP servers.",
    category: "voice-data",
    description:
      "Answers voice finals and chat messages with an LLM from OpenAI, Anthropic, Gemini or OpenRouter, streamed sentence by sentence into TTS. Settings live in voicethere.llm.json and the system prompt in prompt.md; tools, MCP servers and hooks extend it.",
    sourceFiles: [
      "llm-agent/agent.ts",
      "llm-agent/voicethere.llm.json",
      "llm-agent/prompt.md",
      "llm-agent/tools.ts",
      "llm-agent/hooks.ts",
      "llm-agent/md.d.ts",
      "llm-agent/knowledge/about.md",
    ],
    npmDependencies: {
      openai: "^7.43.0",
      "@anthropic-ai/sdk": "^1.3.0",
      "@google/genai": "^2.31.0",
      "@modelcontextprotocol/sdk": "^1.32.2",
      ioredis: "^5.11.1",
    },
  },
  {
    id: "realtime-agent",
    entry: "realtime-agent/agent.ts",
    kind: "product",
    seedOnCreate: false,
    title: "Realtime voice agent",
    summary: "Speech-to-speech agent with tools, on a vendor realtime model.",
    category: "voice",
    description:
      "The runner runs a vendor realtime voice model that hears and speaks directly. The agent supplies the instructions and tools and runs the tool calls the model makes. One example tool, get_time.",
    sourceFiles: ["realtime-agent/agent.ts"],
  },
  {
    id: "llm-language-switch",
    entry: "llm-language-switch/agent.ts",
    kind: "product",
    seedOnCreate: true,
    title: "Language switch (LLM)",
    summary:
      "Travel-help assistant that follows a mid-call language switch: the runner swaps speech, the LLM answers in the new language.",
    category: "voice-data",
    description:
      "An LLM assistant that stays in the call when the caller changes language. The runner detects the new language and swaps speech-to-text and the voice; the agent tells the LLM which language the caller speaks now and reports it to the client. Needs the project secret AGENT_OPENROUTER_API_KEY and project auto-switch with VoiceThere speech on both sides.",
    sourceFiles: [
      "llm-language-switch/agent.ts",
      "llm-language-switch/language.ts",
      "llm-language-switch/voicethere.llm.json",
      "llm-language-switch/prompt.md",
      "llm-language-switch/md.d.ts",
      "llm-language-switch/README.md",
    ],
    npmDependencies: {
      openai: "^7.43.0",
      "@anthropic-ai/sdk": "^1.3.0",
      "@google/genai": "^2.31.0",
      "@modelcontextprotocol/sdk": "^1.32.2",
      ioredis: "^5.11.1",
    },
  },
  {
    id: "llm-language-tutor",
    entry: "llm-language-tutor/agent.ts",
    kind: "product",
    seedOnCreate: true,
    title: "Language tutor (LLM + knowledge)",
    summary:
      "English practice partner that looks up phrases and idioms in a lessons knowledge base.",
    category: "voice-data",
    description:
      "An LLM tutor that corrects one mistake per turn and answers questions about phrases and idioms from knowledge/lessons.md through search_knowledge. Needs Project Redis and the AGENT_OPENROUTER_API_KEY secret.",
    sourceFiles: [
      "llm-language-tutor/agent.ts",
      "llm-language-tutor/voicethere.llm.json",
      "llm-language-tutor/prompt.md",
      "llm-language-tutor/md.d.ts",
      "llm-language-tutor/README.md",
      "llm-language-tutor/knowledge/lessons.md",
    ],
    npmDependencies: {
      openai: "^7.43.0",
      "@anthropic-ai/sdk": "^1.3.0",
      "@google/genai": "^2.31.0",
      "@modelcontextprotocol/sdk": "^1.32.2",
      ioredis: "^5.11.1",
    },
  },
  {
    id: "llm-store-support",
    entry: "llm-store-support/agent.ts",
    kind: "product",
    seedOnCreate: true,
    title: "Store support (LLM + knowledge + MCP)",
    summary:
      "Phone support for a sample outdoor store: answers from Markdown knowledge and looks up prices with an MCP tool.",
    category: "voice-data",
    description:
      "An LLM support assistant for the fictional Kestrel Outdoor store. It answers shipping, returns, warranty, sizing and store questions from knowledge/*.md through search_knowledge and calls get_product_price on a project service (the mcp-example-service image) for every price. Needs Project Redis, the AGENT_OPENROUTER_API_KEY secret and the example service.",
    sourceFiles: [
      "llm-store-support/agent.ts",
      "llm-store-support/voicethere.llm.json",
      "llm-store-support/prompt.md",
      "llm-store-support/md.d.ts",
      "llm-store-support/README.md",
      "llm-store-support/knowledge/shipping.md",
      "llm-store-support/knowledge/returns.md",
      "llm-store-support/knowledge/warranty.md",
      "llm-store-support/knowledge/sizing.md",
      "llm-store-support/knowledge/store.md",
      "llm-store-support/knowledge/products.md",
    ],
    npmDependencies: {
      openai: "^7.43.0",
      "@anthropic-ai/sdk": "^1.3.0",
      "@google/genai": "^2.31.0",
      "@modelcontextprotocol/sdk": "^1.32.2",
      ioredis: "^5.11.1",
    },
  },
  {
    id: "llm-board",
    entry: "llm-board/agent.ts",
    kind: "product",
    seedOnCreate: true,
    title: "Collaborative board + AI",
    summary:
      "Shared sticky-note board over the data channel with an LLM facilitator that reads and edits notes.",
    category: "voice-data",
    description:
      "Clients add, move and remove notes with data channel messages; an LLM facilitator reads the board with list_notes and adds or changes notes with add_note and update_note. Boards are scoped to rooms: a session has a private board until it sends `board.join` with a room id (`a-z`, `0-9`, `-`, 6 to 40 characters). Sessions in the same room share one board, which is deleted when the last of them ends.",
    sourceFiles: [
      "llm-board/agent.ts",
      "llm-board/board.ts",
      "llm-board/tool-specs.ts",
      "llm-board/voicethere.llm.json",
      "llm-board/prompt.md",
      "llm-board/md.d.ts",
      "llm-board/README.md",
    ],
    npmDependencies: {
      openai: "^7.43.0",
      "@anthropic-ai/sdk": "^1.3.0",
      "@google/genai": "^2.31.0",
      "@modelcontextprotocol/sdk": "^1.32.2",
      ioredis: "^5.11.1",
    },
  },
  {
    id: "llm-mcp-service",
    entry: "llm-mcp-service/agent.ts",
    kind: "product",
    seedOnCreate: true,
    title: "LLM agent + MCP tool service",
    summary:
      "LLM agent that calls tools served by a project service over MCP, plus an example server image.",
    category: "voice-data",
    description:
      "Same LLM agent as llm-agent, wired to the project service as its tool source (toolSources kind service, path /mcp). The README names the public example MCP server image to run as the service and shows how to add an external MCP server.",
    sourceFiles: [
      "llm-mcp-service/agent.ts",
      "llm-mcp-service/voicethere.llm.json",
      "llm-mcp-service/prompt.md",
      "llm-mcp-service/tools.ts",
      "llm-mcp-service/hooks.ts",
      "llm-mcp-service/md.d.ts",
      "llm-mcp-service/knowledge/about.md",
    ],
    npmDependencies: {
      openai: "^7.43.0",
      "@anthropic-ai/sdk": "^1.3.0",
      "@google/genai": "^2.31.0",
      "@modelcontextprotocol/sdk": "^1.32.2",
      ioredis: "^5.11.1",
    },
  },
  {
    id: "flow-agent",
    entry: "flow-agent/agent.ts",
    kind: "product",
    seedOnCreate: true,
    title: "Conversation flow",
    summary:
      "Scripted voice and chat conversation built from nodes in the Flow tab.",
    category: "voice-data",
    description:
      "Runs a conversation described in voicethere.flow.json: speak, listen, route by example sentences, call an API or an MCP tool, ask an LLM, branch on variables, end. The dashboard Flow tab edits the file; the flow also runs locally with the flow CLI commands.",
    sourceFiles: [
      "flow-agent/agent.ts",
      "flow-agent/voicethere.flow.json",
      "flow-agent/voicethere.flow.mocks.json",
      "flow-agent/tools.ts",
      "flow-agent/voicethere.flow.tests.json",
      "flow-agent/flow.test.ts",
      "flow-agent/test/fake-invoices-api.ts",
      "flow-agent/jest.config.js",
      ".github/workflows/flow-tests.yml",
    ],
    npmDependencies: {
      openai: "^7.43.0",
      "@anthropic-ai/sdk": "^1.3.0",
      "@google/genai": "^2.31.0",
      "@modelcontextprotocol/sdk": "^1.32.2",
      ioredis: "^5.11.1",
    },
    keepSourcePaths: true,
    devDependencies: {
      "@swc/core": "1.16.22",
      "@swc/jest": "0.2.39",
      express: "5.3.0",
      jest: "30.5.2",
      nock: "14.0.10",
      supertest: "7.3.2",
    },
    scripts: {
      test: "node --experimental-vm-modules node_modules/jest/bin/jest.js --config flow-agent/jest.config.js",
    },
  },
  {
    id: "airline-support",
    entry: "airline-support/agent.ts",
    kind: "product",
    seedOnCreate: true,
    title: "Airline support hotline",
    summary:
      "Bilingual (English/Spanish) airline support desk built from reusable sub-flows.",
    category: "voice-data",
    description:
      "A conversation flow that asks the caller for English or Spanish, then runs a support desk sub-flow in that language. The desk calls sub-flows for baggage, rebooking, refunds and a hand-off, and answers other questions with an LLM. Local tools over an in-memory sample stand in for your reservation system.",
    sourceFiles: [
      "airline-support/agent.ts",
      "airline-support/voicethere.flow.json",
      "airline-support/voicethere.flow.mocks.json",
      "airline-support/tools.ts",
      "airline-support/voicethere.flow.tests.json",
      "airline-support/flow.test.ts",
      "airline-support/jest.config.js",
      // Its own workflow: the shared one points at flow-agent/.
      "airline-support/.github/workflows/flow-tests.yml",
    ],
    npmDependencies: {
      openai: "^7.43.0",
      "@anthropic-ai/sdk": "^1.3.0",
      "@google/genai": "^2.31.0",
      "@modelcontextprotocol/sdk": "^1.32.2",
      ioredis: "^5.11.1",
    },
    keepSourcePaths: true,
    projectPaths: {
      "airline-support/.github/workflows/flow-tests.yml":
        ".github/workflows/flow-tests.yml",
    },
    devDependencies: {
      "@swc/core": "1.16.22",
      "@swc/jest": "0.2.39",
      jest: "30.5.2",
    },
    scripts: {
      test: "node --experimental-vm-modules node_modules/jest/bin/jest.js --config airline-support/jest.config.js",
    },
  },
  {
    id: "whatsapp-voice-or-text",
    entry: "whatsapp-voice-or-text/agent.ts",
    kind: "product",
    seedOnCreate: true,
    title: "WhatsApp voice or text",
    summary:
      "WhatsApp flow that asks whether to reply with voice messages or text, then answers with an LLM.",
    category: "voice-data",
    description:
      "A WhatsApp-only conversation flow. It greets the user, offers Voice and Text buttons, stores the choice in preferred_reply and answers questions with an LLM, sending each answer as a voice message or as text. If a voice reply cannot be sent it falls back to text.",
    sourceFiles: [
      "whatsapp-voice-or-text/agent.ts",
      "whatsapp-voice-or-text/voicethere.flow.json",
    ],
    npmDependencies: {
      openai: "^7.43.0",
      "@anthropic-ai/sdk": "^1.3.0",
      "@google/genai": "^2.31.0",
      "@modelcontextprotocol/sdk": "^1.32.2",
      ioredis: "^5.11.1",
    },
  },
  {
    id: "telegram-voice-or-text",
    entry: "telegram-voice-or-text/agent.ts",
    kind: "product",
    seedOnCreate: true,
    title: "Telegram voice or text",
    summary:
      "Telegram flow that offers a voice call, asks whether to reply with voice messages or text, then answers with an LLM.",
    category: "voice-data",
    description:
      "A Telegram-only conversation flow. It greets the user, offers a Call button for a voice call, offers Voice and Text buttons, stores the choice in preferred_reply and answers questions with an LLM, sending each answer as a voice message or as text. If a voice reply cannot be sent it falls back to text.",
    sourceFiles: [
      "telegram-voice-or-text/agent.ts",
      "telegram-voice-or-text/voicethere.flow.json",
    ],
    npmDependencies: {
      openai: "^7.43.0",
      "@anthropic-ai/sdk": "^1.3.0",
      "@google/genai": "^2.31.0",
      "@modelcontextprotocol/sdk": "^1.32.2",
      ioredis: "^5.11.1",
    },
  },
  {
    id: "llm-docs-rag",
    entry: "llm-docs-rag/agent.ts",
    kind: "product",
    seedOnCreate: true,
    title: "LLM agent + docs search",
    summary:
      "LLM agent that answers from your docs through a project service with hybrid vector and full-text search.",
    category: "voice-data",
    description:
      "Same LLM agent as llm-agent, wired to a docs search service as its tool source (toolSources kind service, path /mcp, tools search_docs and get_doc). The README shows how to build your docs into the public docs-rag-mcp base image and set it as the project service. The prompt searches before it states a fact and cites the page URL.",
    sourceFiles: [
      "llm-docs-rag/agent.ts",
      "llm-docs-rag/voicethere.llm.json",
      "llm-docs-rag/prompt.md",
      "llm-docs-rag/tools.ts",
      "llm-docs-rag/hooks.ts",
      "llm-docs-rag/md.d.ts",
    ],
    npmDependencies: {
      openai: "^7.43.0",
      "@anthropic-ai/sdk": "^1.3.0",
      "@google/genai": "^2.31.0",
      "@modelcontextprotocol/sdk": "^1.32.2",
      ioredis: "^5.11.1",
    },
  },
  {
    id: "llm-support-sticky-user",
    entry: "llm-support-sticky-user/agent.ts",
    kind: "product",
    seedOnCreate: true,
    title: "LLM support agent with user memory",
    summary:
      "Support agent that knows verified users: loads their open tickets and earlier conversations, and offers ticket tools only after login.",
    category: "voice-data",
    description:
      "Same LLM agent as llm-agent, plus end-user identity. Ticket tools (requiresVerifiedUser) appear only for a verified user and take the user from the session, never from the model. Open tickets and earlier conversations load into context at start or on login. Uses an in-memory mock CRM until AGENT_CRM_API_URL is set.",
    sourceFiles: [
      "llm-support-sticky-user/agent.ts",
      "llm-support-sticky-user/voicethere.llm.json",
      "llm-support-sticky-user/prompt.md",
      "llm-support-sticky-user/tools.ts",
      "llm-support-sticky-user/hooks.ts",
      "llm-support-sticky-user/md.d.ts",
      "llm-support-sticky-user/mock-crm.ts",
    ],
    npmDependencies: {
      openai: "^7.43.0",
      "@anthropic-ai/sdk": "^1.3.0",
      "@google/genai": "^2.31.0",
      "@modelcontextprotocol/sdk": "^1.32.2",
      ioredis: "^5.11.1",
    },
  },
  {
    id: "echo-smoke",
    entry: "echo-smoke/agent.ts",
    kind: "e2e",
    seedOnCreate: false,
    title: "Echo smoke",
    summary:
      "Minimal echo agent for e2e voice-smoke, agent-smoke, and cli-smoke uploads.",
    category: "debug",
    description:
      "Minimal echo agent for e2e voice-smoke, agent-smoke, and cli-smoke uploads.",
    sourceFiles: ["echo-smoke/agent.ts"],
  },
  {
    id: "crash",
    entry: "crash/agent.ts",
    kind: "e2e",
    seedOnCreate: false,
    title: "Crash test",
    summary:
      "Crash / echo agent for session-errors-smoke and agent-crash-policy smokes.",
    category: "debug",
    description:
      "Crash / echo agent for session-errors-smoke and agent-crash-policy smokes.",
    sourceFiles: ["crash/agent.ts"],
  },
  {
    id: "game-sync-smoke",
    entry: "game-sync-smoke/agent.ts",
    kind: "e2e",
    seedOnCreate: false,
    title: "Game sync smoke",
    summary:
      "Minimal data-channel agent for deploy-smoke, shared-child, and idle smokes.",
    category: "debug",
    description:
      "Minimal data-channel agent for deploy-smoke, shared-child, and idle smokes.",
    sourceFiles: ["game-sync-smoke/agent.ts"],
  },
  {
    id: "redis-sync",
    entry: "redis-sync/agent.ts",
    kind: "e2e",
    seedOnCreate: false,
    title: "Redis sync",
    summary: "Redis-backed world buffer sync for redis-sync-smoke.",
    category: "debug",
    description:
      "Redis-backed world sync for redis-sync-smoke — 12-byte position frames in, quantized delta and keyframe frames out, project Redis SETRANGE.",
    sourceFiles: [
      "redis-sync/agent.ts",
      "redis-sync/world-layout.ts",
      "redis-sync/quantize.ts",
    ],
    npmDependencies: { ioredis: "^5.11.1" },
  },
  {
    id: "mix-smoke",
    entry: "mix-smoke/agent.ts",
    kind: "e2e",
    seedOnCreate: false,
    title: "Mix smoke",
    summary:
      "Positional mix DC commands for voice-data-mix-smoke (Voice+Data, shared child).",
    category: "debug",
    description:
      "Positional mix DC commands for voice-data-mix-smoke (Voice+Data, shared child).",
    sourceFiles: ["mix-smoke/agent.ts"],
  },
] as const;

export type AgentTemplateId = (typeof AGENT_TEMPLATES)[number]["id"];

const TEMPLATE_BY_ID = new Map<string, AgentTemplateDefinition>(
  AGENT_TEMPLATES.map((template) => [template.id, template]),
);

export function isAgentTemplateId(id: string): id is AgentTemplateId {
  return TEMPLATE_BY_ID.has(id);
}

export function getTemplateById(id: string): AgentTemplateDefinition {
  const template = TEMPLATE_BY_ID.get(id);
  if (!template) {
    throw new Error(`Unknown agent template id: ${id}`);
  }
  return template;
}

export function listSeedOnCreateTemplates(): AgentTemplateDefinition[] {
  return AGENT_TEMPLATES.filter((template) => template.seedOnCreate);
}
