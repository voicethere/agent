import { FLOW_CHANNELS } from "./types.js";

export const FLOW_SCHEMA_VERSION = 2;

/** Longest `msg_listen` timeout. */
export const FLOW_MSG_LISTEN_MAX_MS = 7 * 24 * 60 * 60 * 1000;

export const FLOW_LIMITS = {
  maxNodes: 500,
  maxPathsPerRoute: 20,
  maxExamplesPerPath: 50,
  maxExampleChars: 200,
  maxTextChars: 4000,
  maxWaitMs: 60_000,
  maxHttpTimeoutMs: 15_000,
  maxRegexChars: 500,
  maxBranchesPerDecision: 16,
} as const;

export const FLOW_NODE_ID_PATTERN = "^[A-Za-z][A-Za-z0-9_-]{0,63}$";

/** The JSON Schema subset used here (validated by `validate.ts`). */
export type JsonSchema = Record<string, unknown>;

const ID: JsonSchema = { type: "string", pattern: FLOW_NODE_ID_PATTERN };
/** A node reference: unknown ids are reported as FLOW_UNKNOWN_TARGET, not shape errors. */
const TARGET: JsonSchema = { type: "string" };
const TEXT: JsonSchema = {
  type: "string",
  maxLength: FLOW_LIMITS.maxTextChars,
};
const STR: JsonSchema = { type: "string" };
const STR_ARRAY: JsonSchema = { type: "array", items: STR };
const STR_MAP: JsonSchema = { type: "object", additionalProperties: STR };
const TRANSLATIONS: JsonSchema = {
  type: "object",
  additionalProperties: TEXT,
};
const INT_MIN1: JsonSchema = { type: "integer", minimum: 1 };
const INT_MIN0: JsonSchema = { type: "integer", minimum: 0 };

const SCALAR_MAP: JsonSchema = {
  type: "object",
  additionalProperties: {
    oneOf: [TEXT, { type: "number" }, { type: "boolean" }],
  },
};
const VARIABLE: JsonSchema = {
  type: "object",
  properties: {
    type: { enum: ["string", "number", "boolean", "object"] },
    default: {},
  },
  required: ["type"],
  additionalProperties: false,
};

export const FLOW_SUBFLOW_NAME_PATTERN = "^[A-Za-z][A-Za-z0-9_-]{0,63}$";

function node(
  type: string,
  required: string[],
  props: Record<string, JsonSchema>,
): JsonSchema {
  return {
    type: "object",
    properties: {
      id: ID,
      type: { const: type },
      label: STR,
      ...props,
    },
    required: ["id", "type", ...required],
    additionalProperties: false,
  };
}

const RULE_OPS = [
  "eq",
  "ne",
  "gt",
  "gte",
  "lt",
  "lte",
  "contains",
  "exists",
  "matches",
];

const DEFS: Record<string, JsonSchema> = {
  rule: {
    type: "object",
    properties: {
      var: STR,
      op: { enum: RULE_OPS },
      value: {},
      flags: { enum: ["i"] },
    },
    required: ["var", "op"],
    additionalProperties: false,
  },
  ruleGroup: {
    oneOf: [
      {
        type: "object",
        properties: {
          all: {
            type: "array",
            items: {
              oneOf: [{ $ref: "#/$defs/rule" }, { $ref: "#/$defs/ruleGroup" }],
            },
          },
        },
        required: ["all"],
        additionalProperties: false,
      },
      {
        type: "object",
        properties: {
          any: {
            type: "array",
            items: {
              oneOf: [{ $ref: "#/$defs/rule" }, { $ref: "#/$defs/ruleGroup" }],
            },
          },
        },
        required: ["any"],
        additionalProperties: false,
      },
    ],
  },
};

const TRIGGER_ENTRY_NAME: JsonSchema = {
  type: "string",
  pattern: "^[a-z0-9][a-z0-9_-]{0,63}$",
};

const CHANNEL: JsonSchema = {
  enum: [...FLOW_CHANNELS],
};

export const FLOW_NODE_SCHEMAS: Record<string, JsonSchema> = {
  channel_entry: {
    oneOf: [
      node("channel_entry", ["channel", "next"], {
        channel: CHANNEL,
        next: TARGET,
      }),
      node("channel_entry", ["channel", "subflow"], {
        channel: CHANNEL,
        subflow: STR,
      }),
    ],
  },
  trigger_entry: {
    oneOf: [
      node("trigger_entry", ["name", "next"], {
        name: TRIGGER_ENTRY_NAME,
        next: TARGET,
      }),
      node("trigger_entry", ["name", "subflow"], {
        name: TRIGGER_ENTRY_NAME,
        subflow: STR,
      }),
    ],
  },
  msg_send_text: node("msg_send_text", ["text", "next"], {
    text: TEXT,
    next: TARGET,
    onError: TARGET,
  }),
  msg_private_reply: node("msg_private_reply", ["text", "next"], {
    text: TEXT,
    next: TARGET,
    onError: TARGET,
  }),
  msg_ignore_comments: node("msg_ignore_comments", ["next"], {
    scope: { enum: ["post", "account"] },
    days: { type: "integer", minimum: 1, maximum: 365 },
    next: TARGET,
    onError: TARGET,
  }),
  tg_call_button: node("tg_call_button", ["text", "buttonLabel", "next"], {
    // sendMessage text limit (core.telegram.org/bots/api#sendmessage).
    text: { type: "string", maxLength: 4096 },
    // Our own cap: the Bot API documents no button text limit.
    buttonLabel: { type: "string", maxLength: 64 },
    next: TARGET,
    onError: TARGET,
  }),
  msg_listen: node("msg_listen", ["next"], {
    saveAs: STR,
    timeout: STR,
    next: TARGET,
    onNoInput: TARGET,
  }),
  msg_send_voice: node("msg_send_voice", ["text", "next"], {
    text: TEXT,
    voice: STR,
    next: TARGET,
    onError: TARGET,
  }),
  msg_reply: node("msg_reply", ["text", "mode", "next"], {
    text: TEXT,
    // match | text | voice, or a {{template}} that resolves to one of them.
    mode: STR,
    next: TARGET,
    onError: TARGET,
  }),
  msg_buttons: node("msg_buttons", ["body", "buttons", "onOther"], {
    body: TEXT,
    buttons: {
      type: "array",
      items: {
        type: "object",
        properties: { id: STR, title: STR, next: TARGET },
        required: ["id", "title", "next"],
        additionalProperties: false,
      },
    },
    onOther: TARGET,
    timeout: STR,
    onNoInput: TARGET,
    onError: TARGET,
  }),
  msg_list: node("msg_list", ["body", "buttonText", "sections", "onOther"], {
    body: TEXT,
    buttonText: STR,
    sections: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: STR,
          rows: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: STR,
                title: STR,
                description: STR,
                next: TARGET,
              },
              required: ["id", "title", "next"],
              additionalProperties: false,
            },
          },
        },
        required: ["rows"],
        additionalProperties: false,
      },
    },
    onOther: TARGET,
    timeout: STR,
    onNoInput: TARGET,
    onError: TARGET,
  }),
  msg_media: node("msg_media", ["url", "mediaType", "next"], {
    url: STR,
    mediaType: { enum: ["image", "document"] },
    caption: TEXT,
    next: TARGET,
    onError: TARGET,
  }),
  wa_template: node("wa_template", ["name", "language", "next"], {
    name: STR,
    language: STR,
    parameters: {
      oneOf: [STR_ARRAY, STR_MAP],
    },
    next: TARGET,
    onError: TARGET,
  }),
  wa_call_permission: node("wa_call_permission", ["next"], {
    body: TEXT,
    next: TARGET,
    onError: TARGET,
  }),
  speak: node("speak", ["text", "next"], {
    text: TEXT,
    translations: TRANSLATIONS,
    interruptible: { type: "boolean" },
    client: STR,
    audience: { enum: ["all", "target"] },
    next: TARGET,
  }),
  listen: node("listen", ["next", "onNoInput"], {
    timeoutMs: INT_MIN1,
    dtmf: {
      type: "object",
      properties: {
        maxDigits: { type: "integer", minimum: 1, maximum: 32 },
        terminator: { enum: ["#", "*"] },
        timeoutMs: { type: "integer", minimum: 500, maximum: 60000 },
      },
      additionalProperties: false,
    },
    next: TARGET,
    onNoInput: TARGET,
  }),
  wait: node("wait", ["ms", "next"], {
    ms: { type: "integer", minimum: 0, maximum: FLOW_LIMITS.maxWaitMs },
    next: TARGET,
  }),
  route: node("route", ["paths", "onNone"], {
    input: TEXT,
    paths: {
      type: "array",
      maxItems: FLOW_LIMITS.maxPathsPerRoute,
      items: {
        type: "object",
        properties: {
          id: ID,
          examples: {
            type: "array",
            maxItems: FLOW_LIMITS.maxExamplesPerPath,
            items: { type: "string", maxLength: FLOW_LIMITS.maxExampleChars },
          },
          keywords: STR_ARRAY,
          next: TARGET,
        },
        required: ["id", "examples", "next"],
        additionalProperties: false,
      },
    },
    onNone: TARGET,
    onError: TARGET,
    timeoutMs: INT_MIN1,
    model: STR,
    historyTurns: INT_MIN0,
  }),
  condition: node("condition", ["rules", "then", "else"], {
    rules: { $ref: "#/$defs/ruleGroup" },
    then: TARGET,
    else: TARGET,
  }),
  decision: node("decision", ["branches", "default"], {
    branches: {
      type: "array",
      minItems: 1,
      maxItems: FLOW_LIMITS.maxBranchesPerDecision,
      items: {
        type: "object",
        properties: {
          id: ID,
          label: STR,
          rules: { $ref: "#/$defs/ruleGroup" },
          next: TARGET,
        },
        required: ["id", "rules", "next"],
        additionalProperties: false,
      },
    },
    default: TARGET,
  }),
  set: node("set", ["assign", "next"], {
    assign: {
      type: "object",
      additionalProperties: {
        oneOf: [TEXT, { type: "number" }, { type: "boolean" }],
      },
    },
    next: TARGET,
  }),
  http: node("http", ["method", "url", "next"], {
    method: { enum: ["GET", "POST", "PUT", "PATCH", "DELETE"] },
    url: TEXT,
    headers: {
      type: "object",
      additionalProperties: {
        oneOf: [
          STR,
          {
            type: "object",
            properties: { secret: STR, prefix: STR },
            required: ["secret"],
            additionalProperties: false,
          },
        ],
      },
    },
    body: {},
    map: STR_MAP,
    timeoutMs: {
      type: "integer",
      minimum: 1,
      maximum: FLOW_LIMITS.maxHttpTimeoutMs,
    },
    next: TARGET,
    onError: TARGET,
  }),
  mcp: node("mcp", ["source", "tool", "next"], {
    source: STR,
    tool: STR,
    args: {},
    map: STR_MAP,
    timeoutMs: INT_MIN1,
    next: TARGET,
    onError: TARGET,
  }),
  tool: node("tool", ["tool", "next"], {
    tool: STR,
    args: {
      type: "object",
      additionalProperties: {
        oneOf: [TEXT, { type: "number" }, { type: "boolean" }],
      },
    },
    map: STR_MAP,
    saveAs: STR,
    timeoutMs: INT_MIN1,
    next: TARGET,
    onError: TARGET,
  }),
  llm: node("llm", ["instructions", "send", "next"], {
    instructions: TEXT,
    send: { enum: ["conversation", "message"] },
    message: TEXT,
    historyTurns: INT_MIN0,
    model: STR,
    speak: { type: "boolean" },
    saveAs: STR,
    tools: { oneOf: [{ enum: ["none", "all"] }, STR_ARRAY] },
    maxRounds: INT_MIN1,
    filler: {
      type: "object",
      properties: { text: TEXT, afterMs: INT_MIN0 },
      required: ["text", "afterMs"],
      additionalProperties: false,
    },
    next: TARGET,
    onError: TARGET,
  }),
  recording: node("recording", ["action", "next", "onFailed"], {
    action: { enum: ["start", "pause", "resume", "stop"] },
    next: TARGET,
    onFailed: TARGET,
  }),
  send_dtmf: node("send_dtmf", ["digits", "next", "onFailed"], {
    digits: STR,
    client: STR,
    next: TARGET,
    onFailed: TARGET,
  }),
  dial: node("dial", ["to", "next", "onFailed"], {
    to: STR,
    timeoutMs: { type: "integer", minimum: 5000, maximum: 60000 },
    next: TARGET,
    onBusy: TARGET,
    onNoAnswer: TARGET,
    onFailed: TARGET,
  }),
  subflow: node("subflow", ["flow", "next"], {
    flow: STR,
    language: STR,
    inputs: SCALAR_MAP,
    outputs: STR_MAP,
    next: TARGET,
    onError: TARGET,
  }),
  loop: node("loop", ["flow", "times", "next"], {
    flow: STR,
    // Range and variable checks are FLOW_LOOP_TIMES, not shape errors.
    times: { oneOf: [{ type: "number" }, STR] },
    language: STR,
    until: { $ref: "#/$defs/ruleGroup" },
    inputs: SCALAR_MAP,
    outputs: STR_MAP,
    next: TARGET,
    onError: TARGET,
  }),
  exit: node("exit", [], {}),
  end: node("end", ["reason"], {
    reason: STR,
    text: TEXT,
    translations: TRANSLATIONS,
  }),
};

const MODEL: JsonSchema = {
  type: "object",
  properties: {
    provider: { enum: ["openai", "anthropic", "gemini", "openrouter"] },
    model: STR,
    apiKeySecret: STR,
    baseUrl: STR,
  },
  required: ["provider", "model", "apiKeySecret"],
  additionalProperties: false,
};

const TOOL_SOURCE: JsonSchema = {
  oneOf: [
    {
      type: "object",
      properties: {
        kind: { const: "service" },
        path: STR,
        allow: STR_ARRAY,
        deny: STR_ARRAY,
      },
      required: ["kind"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: {
        kind: { const: "mcp" },
        name: STR,
        url: STR,
        auth: {
          oneOf: [
            {
              type: "object",
              properties: { type: { const: "none" } },
              required: ["type"],
              additionalProperties: false,
            },
            {
              type: "object",
              properties: { type: { const: "bearer" }, secret: STR },
              required: ["type", "secret"],
              additionalProperties: false,
            },
            {
              type: "object",
              properties: { type: { const: "headers" }, headers: STR_MAP },
              required: ["type", "headers"],
              additionalProperties: false,
            },
          ],
        },
        allow: STR_ARRAY,
        deny: STR_ARRAY,
      },
      required: ["kind", "name", "url"],
      additionalProperties: false,
    },
  ],
};

function docSchema(nodeItems: JsonSchema): JsonSchema {
  return {
    type: "object",
    properties: {
      $schema: STR,
      version: { const: FLOW_SCHEMA_VERSION },
      start: STR,
      channels: { type: "array", items: CHANNEL },
      models: {
        type: "object",
        additionalProperties: {
          oneOf: [
            MODEL,
            {
              type: "object",
              properties: { use: STR },
              required: ["use"],
              additionalProperties: false,
            },
          ],
        },
      },
      secrets: STR_ARRAY,
      variables: { type: "object", additionalProperties: VARIABLE },
      tools: {
        type: "object",
        properties: { toolSources: { type: "array", items: TOOL_SOURCE } },
        additionalProperties: false,
      },
      nodes: {
        type: "array",
        maxItems: FLOW_LIMITS.maxNodes,
        items: nodeItems,
      },
      onError: TARGET,
      subflows: {
        type: "object",
        propertyNames: { pattern: FLOW_SUBFLOW_NAME_PATTERN },
        additionalProperties: {
          type: "object",
          properties: {
            label: STR,
            description: STR,
            start: STR,
            nodes: {
              type: "array",
              maxItems: FLOW_LIMITS.maxNodes,
              items: nodeItems,
            },
            shareVariables: { type: "boolean" },
            inputs: {
              type: "object",
              additionalProperties: {
                type: "object",
                properties: {
                  type: { enum: ["string", "number", "boolean", "object"] },
                  default: {},
                  required: { type: "boolean" },
                },
                required: ["type"],
                additionalProperties: false,
              },
            },
            variables: { type: "object", additionalProperties: VARIABLE },
            outputs: STR_ARRAY,
            onError: TARGET,
          },
          required: ["start", "nodes"],
          additionalProperties: false,
        },
      },
      errorSubflow: STR,
      language: STR,
      ui: { type: "object" },
    },
    required: ["version", "start", "models", "nodes"],
    additionalProperties: false,
    $defs: DEFS,
  };
}

/** Document shell; node bodies are checked per `type` against FLOW_NODE_SCHEMAS. */
export const FLOW_DOC_SHELL_SCHEMA: JsonSchema = docSchema({
  type: "object",
});

/** Exported JSON Schema (draft 2020-12) for editors and the CLI. */
export const FLOW_JSON_SCHEMA: JsonSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "VoiceThere conversation flow",
  ...docSchema({ oneOf: Object.values(FLOW_NODE_SCHEMAS) }),
};
