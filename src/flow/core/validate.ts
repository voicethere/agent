import { isPrivateHostLiteral } from "./host.js";
import { migrateFlow } from "./migrate.js";
import {
  FLOW_DOC_SHELL_SCHEMA,
  FLOW_LIMITS,
  FLOW_SUBFLOW_NAME_PATTERN,
  FLOW_JSON_SCHEMA,
  FLOW_NODE_SCHEMAS,
  FLOW_MSG_LISTEN_MAX_MS,
  FLOW_SCHEMA_VERSION,
  type JsonSchema,
} from "./schema.js";
import {
  FLOW_DEFAULT_CHANNELS,
  FLOW_DTMF_MAX_DIGITS,
  FLOW_LOOP_MAX,
} from "./types.js";
import type { FlowChannel } from "./types.js";
import {
  FLOW_CHANNEL_LIMITS,
  flowNodeSupportsChannel,
  isLiteralReplyMode,
  isMessagingChannel,
  isoDurationMs,
  nodeSupportsChannel,
  type FlowChannelLimits,
} from "./channel-support.js";
import { DIAL_NUMBER_RE } from "./dial.js";
import { isValidDtmfDigits } from "./dtmf.js";
import { isIsoLanguage } from "./language.js";
import { parseTemplate, templateVars } from "./template.js";
import type {
  FlowDocument,
  FlowIssue,
  FlowLoopNode,
  FlowNode,
  FlowRule,
  FlowRuleGroup,
  FlowSubflow,
  FlowSubflowNode,
  FlowValidationContext,
  FlowValidationResult,
} from "./types.js";

type Rec = Record<string, unknown>;

const isObj = (v: unknown): v is Rec =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const esc = (s: string): string => s.replace(/~/g, "~0").replace(/\//g, "~1");

const BUILTINS = new Set([
  "last.transcript",
  "last.language",
  "last.utteranceId",
  "last.messageType",
  "last.buttonId",
  "last.wasVoice",
  "last.source",
  "last.digits",
  "call.from",
  "call.to",
  "call.callId",
  "session.id",
  "session.channel",
  "session.via",
  "session.transport",
  "session.provider",
  "session.caller_number",
  "session.language",
  "trigger.type",
  "trigger.provider",
  "trigger.automationId",
  "trigger.text",
  "trigger.entry",
  "trigger.payload",
  "trigger.activityId",
  "trigger.objectId",
  "lastError.code",
  "lastError.node",
]);

const DEFS = (FLOW_JSON_SCHEMA as { $defs: Record<string, JsonSchema> }).$defs;

/** Checks a value against the JSON Schema subset used by the flow schema. */
function checkSchema(
  schema: JsonSchema,
  value: unknown,
  path: string,
  report: (path: string, message: string) => void,
): void {
  const ref = schema.$ref;
  if (typeof ref === "string") {
    const def = DEFS[ref.replace("#/$defs/", "")];
    if (def) checkSchema(def, value, path, report);
    return;
  }
  const oneOf = schema.oneOf as JsonSchema[] | undefined;
  if (oneOf) {
    const ok = oneOf.some((s) => {
      let bad = false;
      checkSchema(s, value, path, () => {
        bad = true;
      });
      return !bad;
    });
    if (!ok) report(path, "does not match any allowed shape");
    return;
  }
  if ("const" in schema && value !== schema.const) {
    report(path, `must be ${JSON.stringify(schema.const)}`);
    return;
  }
  const en = schema.enum as unknown[] | undefined;
  if (en && !en.includes(value)) {
    report(
      path,
      `must be one of ${en.map((e) => JSON.stringify(e)).join(", ")}`,
    );
    return;
  }
  const t = schema.type;
  if (t === "string") {
    if (typeof value !== "string") return report(path, "must be a string");
    const max = schema.maxLength as number | undefined;
    if (max !== undefined && value.length > max) {
      return report(path, `must be at most ${max} characters`);
    }
    const pat = schema.pattern as string | undefined;
    if (pat && !new RegExp(pat).test(value)) {
      return report(path, `must match ${pat}`);
    }
  } else if (t === "integer" || t === "number") {
    if (
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      (t === "integer" && !Number.isInteger(value))
    ) {
      return report(
        path,
        `must be ${t === "integer" ? "an integer" : "a number"}`,
      );
    }
    const min = schema.minimum as number | undefined;
    const max = schema.maximum as number | undefined;
    if (min !== undefined && value < min)
      return report(path, `must be >= ${min}`);
    if (max !== undefined && value > max)
      return report(path, `must be <= ${max}`);
  } else if (t === "boolean") {
    if (typeof value !== "boolean") return report(path, "must be a boolean");
  } else if (t === "array") {
    if (!Array.isArray(value)) return report(path, "must be an array");
    const max = schema.maxItems as number | undefined;
    if (max !== undefined && value.length > max) {
      report(path, `must have at most ${max} items`);
    }
    const items = schema.items as JsonSchema | undefined;
    if (items) {
      value.forEach((v, i) => checkSchema(items, v, `${path}/${i}`, report));
    }
  } else if (t === "object") {
    if (!isObj(value)) return report(path, "must be an object");
    const props = (schema.properties ?? {}) as Record<string, JsonSchema>;
    const req = (schema.required ?? []) as string[];
    for (const k of req) {
      if (!(k in value)) report(`${path}/${esc(k)}`, "is required");
    }
    const extra = schema.additionalProperties;
    for (const [k, v] of Object.entries(value)) {
      const p = `${path}/${esc(k)}`;
      if (props[k]) checkSchema(props[k], v, p, report);
      else if (extra === false) report(p, "is not allowed here");
      else if (isObj(extra)) checkSchema(extra, v, p, report);
    }
  }
}

function targetsOf(n: FlowNode, b: string): { path: string; target: string }[] {
  const out: { path: string; target: string }[] = [];
  const add = (key: string, v: unknown): void => {
    if (typeof v === "string") out.push({ path: `${b}/${key}`, target: v });
  };
  switch (n.type) {
    case "speak":
    case "set":
    case "wait":
      add("next", n.next);
      break;
    case "recording":
    case "send_dtmf":
      add("next", n.next);
      add("onFailed", n.onFailed);
      break;
    case "dial":
      add("next", n.next);
      add("onBusy", n.onBusy);
      add("onNoAnswer", n.onNoAnswer);
      add("onFailed", n.onFailed);
      break;
    case "listen":
    case "msg_listen":
      add("next", n.next);
      add("onNoInput", n.onNoInput);
      break;
    case "msg_buttons":
      n.buttons.forEach((x, j) => add(`buttons/${j}/next`, x.next));
      add("onOther", n.onOther);
      add("onNoInput", n.onNoInput);
      add("onError", n.onError);
      break;
    case "msg_list":
      n.sections.forEach((sec, k) =>
        sec.rows.forEach((x, j) => add(`sections/${k}/rows/${j}/next`, x.next)),
      );
      add("onOther", n.onOther);
      add("onNoInput", n.onNoInput);
      add("onError", n.onError);
      break;
    case "channel_entry":
    case "trigger_entry":
      add("next", n.next);
      break;
    case "msg_send_text":
    case "msg_private_reply":
    case "msg_ignore_comments":
    case "tg_call_button":
    case "msg_send_voice":
    case "msg_reply":
    case "msg_media":
    case "wa_template":
    case "wa_call_permission":
    case "http":
    case "mcp":
    case "tool":
    case "llm":
    case "subflow":
    case "loop":
      add("next", n.next);
      add("onError", n.onError);
      break;
    case "condition":
      add("then", n.then);
      add("else", n.else);
      break;
    case "decision":
      n.branches.forEach((b, j) => add(`branches/${j}/next`, b.next));
      add("default", n.default);
      break;
    case "route":
      n.paths.forEach((p, j) => add(`paths/${j}/next`, p.next));
      add("onNone", n.onNone);
      add("onError", n.onError);
      break;
    case "end":
    case "exit":
      break;
  }
  return out;
}

function deepStrings(
  v: unknown,
  path: string,
  cb: (path: string, s: string) => void,
): void {
  if (typeof v === "string") cb(path, v);
  else if (Array.isArray(v))
    v.forEach((x, i) => deepStrings(x, `${path}/${i}`, cb));
  else if (isObj(v)) {
    for (const [k, x] of Object.entries(v))
      deepStrings(x, `${path}/${esc(k)}`, cb);
  }
}

function templatesOf(
  n: FlowNode,
  b: string,
  cb: (path: string, s: string) => void,
): void {
  switch (n.type) {
    case "speak":
      cb(`${b}/text`, n.text);
      for (const [k, v] of Object.entries(n.translations ?? {}))
        cb(`${b}/translations/${esc(k)}`, v);
      if (n.client !== undefined) cb(`${b}/client`, n.client);
      break;
    case "msg_send_text":
    case "msg_private_reply":
      cb(`${b}/text`, n.text);
      break;
    case "tg_call_button":
      cb(`${b}/text`, n.text);
      cb(`${b}/buttonLabel`, n.buttonLabel);
      break;
    case "msg_send_voice":
      cb(`${b}/text`, n.text);
      if (n.voice !== undefined) cb(`${b}/voice`, n.voice);
      break;
    case "msg_reply":
      cb(`${b}/text`, n.text);
      cb(`${b}/mode`, n.mode);
      break;
    case "msg_buttons":
      cb(`${b}/body`, n.body);
      n.buttons.forEach((x, j) => cb(`${b}/buttons/${j}/title`, x.title));
      break;
    case "msg_list":
      cb(`${b}/body`, n.body);
      cb(`${b}/buttonText`, n.buttonText);
      n.sections.forEach((sec, k) => {
        if (sec.title !== undefined) cb(`${b}/sections/${k}/title`, sec.title);
        sec.rows.forEach((x, j) => {
          const rp = `${b}/sections/${k}/rows/${j}`;
          cb(`${rp}/title`, x.title);
          if (x.description !== undefined)
            cb(`${rp}/description`, x.description);
        });
      });
      break;
    case "msg_media":
      cb(`${b}/url`, n.url);
      if (n.caption !== undefined) cb(`${b}/caption`, n.caption);
      break;
    case "wa_call_permission":
      if (n.body !== undefined) cb(`${b}/body`, n.body);
      break;
    case "wa_template":
      cb(`${b}/name`, n.name);
      cb(`${b}/language`, n.language);
      deepStrings(n.parameters, `${b}/parameters`, cb);
      break;
    case "route":
      cb(`${b}/input`, n.input ?? "{{last.transcript}}");
      break;
    case "dial":
      cb(`${b}/to`, n.to);
      break;
    case "send_dtmf":
      cb(`${b}/digits`, n.digits);
      if (n.client !== undefined) cb(`${b}/client`, n.client);
      break;
    case "set":
      for (const [k, v] of Object.entries(n.assign)) {
        if (typeof v === "string") cb(`${b}/assign/${esc(k)}`, v);
      }
      break;
    case "http":
      cb(`${b}/url`, n.url);
      for (const [k, v] of Object.entries(n.headers ?? {})) {
        if (typeof v === "string") cb(`${b}/headers/${esc(k)}`, v);
      }
      deepStrings(n.body, `${b}/body`, cb);
      break;
    case "mcp":
    case "tool":
      deepStrings(n.args, `${b}/args`, cb);
      break;
    case "llm":
      cb(`${b}/instructions`, n.instructions);
      if (n.message !== undefined) cb(`${b}/message`, n.message);
      if (n.filler) cb(`${b}/filler/text`, n.filler.text);
      break;
    case "end":
      if (n.text !== undefined) cb(`${b}/text`, n.text);
      for (const [k, v] of Object.entries(n.translations ?? {}))
        cb(`${b}/translations/${esc(k)}`, v);
      break;
    case "subflow":
    case "loop":
      if (n.language !== undefined) cb(`${b}/language`, n.language);
      for (const [k, v] of Object.entries(n.inputs ?? {})) {
        if (typeof v === "string") cb(`${b}/inputs/${esc(k)}`, v);
      }
      break;
    default:
      break;
  }
}

interface MsgIssue {
  /** JSON Pointer suffix below the node. */
  suffix: string;
  message: string;
}

const isLit = (s: string): boolean => !s.includes("{{");
const utf8Bytes = (s: string): number => new TextEncoder().encode(s).length;

/** Channel-independent shape problems of the messaging nodes (empty values, duplicate ids, bad literal mode). */
function msgShapeIssues(n: FlowNode): MsgIssue[] {
  const out: MsgIssue[] = [];
  const empty = (suffix: string, v: string | undefined, what: string): void => {
    if (v !== undefined && v.trim() === "")
      out.push({ suffix, message: `${what} must not be empty` });
  };
  const noTemplate = (suffix: string, v: string): void => {
    if (!isLit(v))
      out.push({
        suffix,
        message:
          "button/row ids are sent as written; templates are not allowed",
      });
  };
  switch (n.type) {
    case "msg_send_voice":
      empty("/text", n.text, "Text");
      break;
    case "msg_reply":
      empty("/text", n.text, "Text");
      if (
        isLiteralReplyMode(n.mode) &&
        !["match", "text", "voice"].includes(n.mode.trim().toLowerCase())
      ) {
        out.push({
          suffix: "/mode",
          message: 'Mode must be "match", "text" or "voice", or a {{variable}}',
        });
      }
      break;
    case "msg_buttons": {
      empty("/body", n.body, "Body");
      if (n.buttons.length < 1)
        out.push({ suffix: "/buttons", message: "Add at least one button" });
      const seen = new Set<string>();
      n.buttons.forEach((b, j) => {
        empty(`/buttons/${j}/id`, b.id, "Button id");
        noTemplate(`/buttons/${j}/id`, b.id);
        empty(`/buttons/${j}/title`, b.title, "Button title");
        if (seen.has(b.id))
          out.push({
            suffix: `/buttons/${j}/id`,
            message: "Button ids must be unique",
          });
        seen.add(b.id);
      });
      break;
    }
    case "msg_list": {
      empty("/body", n.body, "Body");
      empty("/buttonText", n.buttonText, "Button text");
      if (n.sections.length < 1)
        out.push({ suffix: "/sections", message: "Add at least one section" });
      const seen = new Set<string>();
      n.sections.forEach((sec, k) => {
        if (sec.rows.length < 1)
          out.push({
            suffix: `/sections/${k}/rows`,
            message: "A section needs at least one row",
          });
        sec.rows.forEach((r, j) => {
          const rp = `/sections/${k}/rows/${j}`;
          empty(`${rp}/id`, r.id, "Row id");
          noTemplate(`${rp}/id`, r.id);
          empty(`${rp}/title`, r.title, "Row title");
          if (seen.has(r.id))
            out.push({ suffix: `${rp}/id`, message: "Row ids must be unique" });
          seen.add(r.id);
        });
      });
      break;
    }
    case "msg_media":
      empty("/url", n.url, "URL");
      break;
    case "wa_call_permission":
      if (n.body !== undefined) empty("/body", n.body, "Body");
      break;
    case "wa_template":
      empty("/name", n.name, "Template name");
      empty("/language", n.language, "Template language");
      break;
    default:
      break;
  }
  return out;
}

/** Count and length limits of the messaging nodes on one channel. Templated text is not measured. */
function msgLimitIssues(n: FlowNode, lim: FlowChannelLimits): MsgIssue[] {
  const out: MsgIssue[] = [];
  const max = (
    suffix: string,
    v: string | undefined,
    limit: number,
    what: string,
    unit = "characters",
  ): void => {
    if (v === undefined || !isLit(v)) return;
    const size = unit === "bytes" ? utf8Bytes(v) : v.length;
    if (size > limit)
      out.push({ suffix, message: `${what} must be at most ${limit} ${unit}` });
  };
  if (n.type === "msg_buttons") {
    max("/body", n.body, lim.buttonBody, "Body");
    if (n.buttons.length > lim.maxButtons)
      out.push({
        suffix: "/buttons",
        message: `At most ${lim.maxButtons} buttons`,
      });
    n.buttons.forEach((b, j) => {
      max(
        `/buttons/${j}/id`,
        b.id,
        lim.buttonId,
        "Button id",
        lim.buttonIdUnit,
      );
      max(`/buttons/${j}/title`, b.title, lim.buttonTitle, "Button title");
    });
  } else if (n.type === "msg_private_reply") {
    max("/text", n.text, lim.privateReplyBytes, "Text", "bytes");
  } else if (n.type === "wa_call_permission") {
    max("/body", n.body, lim.buttonBody, "Body");
  } else if (n.type === "msg_list") {
    max("/body", n.body, lim.listBody, "Body");
    max("/buttonText", n.buttonText, lim.listButtonText, "Button text");
    let rows = 0;
    n.sections.forEach((sec, k) => {
      max(
        `/sections/${k}/title`,
        sec.title,
        lim.listSectionTitle,
        "Section title",
      );
      sec.rows.forEach((r, j) => {
        rows += 1;
        const rp = `/sections/${k}/rows/${j}`;
        max(`${rp}/id`, r.id, lim.listRowId, "Row id");
        max(`${rp}/title`, r.title, lim.listRowTitle, "Row title");
        max(
          `${rp}/description`,
          r.description,
          lim.listRowDescription,
          "Row description",
        );
      });
    });
    if (rows > lim.listRows)
      out.push({
        suffix: "/sections",
        message: `A list holds at most ${lim.listRows} rows`,
      });
  }
  return out;
}

/** Returns the issue code for a URL, or null when it is acceptable. */
function urlProblem(url: string): { code: string; message: string } | null {
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)/.exec(url);
  if (!m || m[1]!.toLowerCase() !== "https") {
    return {
      code: "FLOW_URL_NOT_HTTPS",
      message: "URL must start with https://",
    };
  }
  const authority = m[2]!;
  if (authority.includes("{{")) {
    return {
      code: "FLOW_URL_TEMPLATED_HOST",
      message: "The host and port of a URL cannot contain {{variables}}",
    };
  }
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return {
      code: "FLOW_URL_NOT_HTTPS",
      message: "URL is not a valid https URL",
    };
  }
  if (isPrivateHostLiteral(host)) {
    return {
      code: "FLOW_URL_PRIVATE_HOST",
      message: `Host "${host}" is private or local`,
    };
  }
  return null;
}

/** Strongly connected components (Tarjan). */
function sccs(adj: number[][]): number[][] {
  const n = adj.length;
  const index = new Array<number>(n).fill(-1);
  const low = new Array<number>(n).fill(0);
  const on = new Array<boolean>(n).fill(false);
  const stack: number[] = [];
  const out: number[][] = [];
  let counter = 0;
  const visit = (v: number): void => {
    index[v] = low[v] = counter++;
    stack.push(v);
    on[v] = true;
    for (const w of adj[v]!) {
      if (index[w] === -1) {
        visit(w);
        low[v] = Math.min(low[v]!, low[w]!);
      } else if (on[w]) low[v] = Math.min(low[v]!, index[w]!);
    }
    if (low[v] === index[v]) {
      const comp: number[] = [];
      let w: number;
      do {
        w = stack.pop()!;
        on[w] = false;
        comp.push(w);
      } while (w !== v);
      out.push(comp);
    }
  };
  for (let v = 0; v < n; v++) if (index[v] === -1) visit(v);
  return out;
}

export function validateFlow(
  rawInput: unknown,
  ctx?: FlowValidationContext,
): FlowValidationResult {
  // Older documents (v1) load through the migration; `flow` is the migrated one.
  const input = migrateFlow(rawInput).doc;
  const errors: FlowIssue[] = [];
  const warnings: FlowIssue[] = [];
  const rawNodes: unknown[] =
    isObj(input) && Array.isArray(input.nodes) ? input.nodes : [];
  const rawSubs: Rec =
    isObj(input) && isObj(input.subflows) ? input.subflows : {};
  const nodeIdAt = (path: string): string | undefined => {
    const sm = /^\/subflows\/([^/]+)\/nodes\/(\d+)(\/|$)/.exec(path);
    if (sm) {
      const sub = rawSubs[sm[1]!.replace(/~1/g, "/").replace(/~0/g, "~")];
      const sn = isObj(sub) && Array.isArray(sub.nodes) ? sub.nodes : [];
      const node = sn[Number(sm[2])];
      return isObj(node) && typeof node.id === "string"
        ? `${sm[1]}/${node.id}`
        : undefined;
    }
    const m = /^\/nodes\/(\d+)(\/|$)/.exec(path);
    if (!m) return undefined;
    const n = rawNodes[Number(m[1])];
    return isObj(n) && typeof n.id === "string" ? n.id : undefined;
  };
  const issue = (
    list: FlowIssue[],
    code: string,
    message: string,
    path: string,
    nodeId?: string,
  ): void => {
    const id = nodeId ?? nodeIdAt(path);
    list.push(
      id === undefined
        ? { code, message, path }
        : { code, message, path, nodeId: id },
    );
  };
  const err = (
    code: string,
    message: string,
    path: string,
    nodeId?: string,
  ): void => issue(errors, code, message, path, nodeId);
  const finish = (): FlowValidationResult => ({
    ok: errors.length === 0,
    ...(errors.length === 0 ? { flow: input as FlowDocument } : {}),
    errors,
    warnings,
  });

  if (!isObj(input)) {
    err("FLOW_SCHEMA", "Flow must be a JSON object", "");
    return finish();
  }
  const version = input.version;
  if (
    version === undefined ||
    (typeof version === "number" &&
      Number.isInteger(version) &&
      version > FLOW_SCHEMA_VERSION)
  ) {
    err(
      "FLOW_VERSION_UNSUPPORTED",
      version === undefined
        ? "Flow has no version"
        : `Flow version ${String(version)} is newer than this runtime supports (${FLOW_SCHEMA_VERSION})`,
      "/version",
    );
    return finish();
  }

  const shape = (path: string, message: string): void =>
    err("FLOW_SCHEMA", message, path);
  checkSchema(FLOW_DOC_SHELL_SCHEMA, input, "", shape);
  const checkNode = (n: unknown, p: string): void => {
    if (!isObj(n)) return shape(p, "must be an object");
    const schema =
      typeof n.type === "string" ? FLOW_NODE_SCHEMAS[n.type] : undefined;
    if (!schema) return shape(`${p}/type`, "must be a known node type");
    checkSchema(schema, n, p, shape);
  };
  rawNodes.forEach((n, i) => checkNode(n, `/nodes/${i}`));
  for (const [name, sub] of Object.entries(rawSubs)) {
    const sp = `/subflows/${esc(name)}`;
    if (!new RegExp(FLOW_SUBFLOW_NAME_PATTERN).test(name)) {
      shape(sp, `name must match ${FLOW_SUBFLOW_NAME_PATTERN}`);
    }
    if (!isObj(sub) || !Array.isArray(sub.nodes)) continue;
    sub.nodes.forEach((n, i) => checkNode(n, `${sp}/nodes/${i}`));
  }
  if (errors.length > 0) return finish();

  const flow = input as unknown as FlowDocument;
  const subs: Record<string, FlowSubflow> = flow.subflows ?? {};
  const subNames = Object.keys(subs);

  interface Scope {
    name?: string;
    base: string;
    nodes: FlowNode[];
    start: string;
    onError?: string;
    sub?: FlowSubflow;
  }
  const scopes: Scope[] = [
    { base: "", nodes: flow.nodes, start: flow.start, onError: flow.onError },
    ...subNames.map((name) => ({
      name,
      base: `/subflows/${esc(name)}`,
      nodes: subs[name]!.nodes,
      start: subs[name]!.start,
      ...(subs[name]!.onError !== undefined
        ? { onError: subs[name]!.onError }
        : {}),
      sub: subs[name]!,
    })),
  ];
  const isIsolated = (sc: Scope): boolean =>
    sc.sub !== undefined && sc.sub.shareVariables !== true;
  const qidOf = (sc: Scope, id: string): string =>
    sc.name === undefined ? id : `${sc.name}/${id}`;

  // variables a scope can see
  const writesOf = (ns: FlowNode[], into: Set<string>): void => {
    for (const n of ns) {
      if (n.type === "set") for (const k of Object.keys(n.assign)) into.add(k);
      if (n.type === "http") {
        for (const k of Object.keys(n.map ?? {})) into.add(k);
        into.add(`${n.id}.status`);
      }
      if (n.type === "mcp") {
        for (const k of Object.keys(n.map ?? {})) into.add(k);
        into.add(`${n.id}.result`);
      }
      if (n.type === "tool") {
        for (const k of Object.keys(n.map ?? {})) into.add(k);
        if (n.saveAs) into.add(n.saveAs);
        if (!n.saveAs && Object.keys(n.map ?? {}).length === 0)
          into.add(`${n.id}.result`);
      }
      if (n.type === "llm" && n.saveAs) into.add(n.saveAs);
      if (n.type === "msg_listen" && n.saveAs) into.add(n.saveAs);
    }
  };
  const rootWritten = new Set<string>(Object.keys(flow.variables ?? {}));
  writesOf(flow.nodes, rootWritten);
  for (const name of subNames) {
    if (!isIsolated({ base: "", nodes: [], start: "", sub: subs[name]! })) {
      writesOf(subs[name]!.nodes, rootWritten);
    }
  }
  const writtenOf = (sc: Scope): Set<string> => {
    if (!isIsolated(sc)) return rootWritten;
    const w = new Set<string>([
      ...Object.keys(sc.sub!.inputs ?? {}),
      ...Object.keys(sc.sub!.variables ?? {}),
    ]);
    writesOf(sc.nodes, w);
    return w;
  };
  /** Declared variable type in a scope, or undefined when not declared. */
  const declType = (sc: Scope, name: string): string | undefined => {
    if (isIsolated(sc)) {
      return (
        sc.sub!.inputs?.[name]?.type ??
        sc.sub!.variables?.[name]?.type ??
        undefined
      );
    }
    return flow.variables?.[name]?.type;
  };

  interface Entry {
    n: FlowNode;
    sc: Scope;
    path: string;
    qid: string;
  }
  /** One thing a channel walk found at a node. */
  type WalkFinding =
    | { kind: "unsupported"; n: FlowNode; own?: Entry; at?: Entry }
    | {
        kind: "limit";
        n: FlowNode;
        own: Entry;
        suffix: string;
        message: string;
      }
    | { kind: "speak"; n: FlowNode; own?: Entry; at?: Entry };
  const entries: Entry[] = [];
  const calls: { from: Scope; to: string; loop: boolean }[] = [];
  const loopRefs: { sc: Scope; path: string; qid: string }[] = [];
  const errorCapable = new Set([
    "msg_send_text",
    "msg_private_reply",
    "msg_ignore_comments",
    "tg_call_button",
    "msg_send_voice",
    "msg_reply",
    "msg_buttons",
    "msg_list",
    "msg_media",
    "wa_template",
    "wa_call_permission",
    "route",
    "http",
    "mcp",
    "tool",
    "llm",
    "subflow",
    "loop",
  ]);

  const checkRules = (
    g: FlowRule | FlowRuleGroup,
    path: string,
    nodeId: string,
  ): void => {
    if ("var" in g) {
      if (g.op !== "matches") return;
      const vp = `${path}/value`;
      if (typeof g.value !== "string") {
        err("FLOW_INVALID_REGEX", "Regex value must be a string.", vp, nodeId);
      } else if (g.value.length > FLOW_LIMITS.maxRegexChars) {
        err(
          "FLOW_INVALID_REGEX",
          `Regex is longer than ${FLOW_LIMITS.maxRegexChars} characters.`,
          vp,
          nodeId,
        );
      } else {
        try {
          new RegExp(g.value, "u");
        } catch (e) {
          err(
            "FLOW_INVALID_REGEX",
            `Invalid regex: ${e instanceof Error ? e.message : String(e)}`,
            vp,
            nodeId,
          );
        }
      }
      return;
    }
    const key = "all" in g ? "all" : "any";
    const list = "all" in g ? g.all : g.any;
    list.forEach((r, k) => checkRules(r, `${path}/${key}/${k}`, nodeId));
  };

  const checkCall = (e: Entry, n: FlowSubflowNode | FlowLoopNode): void => {
    const { sc, path, qid } = e;
    calls.push({ from: sc, to: n.flow, loop: n.type === "loop" });
    if (n.type === "loop") {
      const t = n.times;
      let ok = false;
      if (typeof t === "number") {
        ok = Number.isInteger(t) && t >= 1 && t <= FLOW_LOOP_MAX;
      } else {
        const parts = parseTemplate(t);
        const only = parts.length === 1 ? parts[0]! : undefined;
        ok = only?.kind === "var" && declType(sc, only.name) === "number";
      }
      if (!ok) {
        err(
          "FLOW_LOOP_TIMES",
          `Loop count must be a whole number from 1 to ${FLOW_LOOP_MAX}, or one {{variable}} that is a declared number`,
          `${path}/times`,
          qid,
        );
      }
    }
    if (typeof n.language === "string") {
      const parts = parseTemplate(n.language.trim());
      const hasVar = parts.some((x) => x.kind === "var");
      const ok = hasVar ? parts.length === 1 : isIsoLanguage(n.language.trim());
      if (!ok) {
        err(
          "FLOW_LANGUAGE_INVALID",
          `Language must be an ISO 639-1 code such as "es", or one {{variable}}`,
          `${path}/language`,
          qid,
        );
      }
    }
    const callee = subs[n.flow];
    if (!callee) {
      err(
        "FLOW_SUBFLOW_UNKNOWN",
        `Sub-flow "${n.flow}" does not exist`,
        `${path}/flow`,
        qid,
      );
      return;
    }
    if (callee.shareVariables === true) {
      if (isIsolated(sc)) {
        err(
          "FLOW_SUBFLOW_SHARED_CALLER",
          `Shared sub-flow "${n.flow}" can only be called from the main flow or another shared sub-flow`,
          `${path}/flow`,
          qid,
        );
      }
      for (const key of ["inputs", "outputs"] as const) {
        if (n[key] !== undefined) {
          err(
            "FLOW_SUBFLOW_SHARED_FIELDS",
            `Shared sub-flow "${n.flow}" uses the caller's variables; remove ${key} from this call`,
            `${path}/${key}`,
            qid,
          );
        }
      }
      return;
    }
    const declared = callee.inputs ?? {};
    for (const k of Object.keys(n.inputs ?? {})) {
      if (!(k in declared)) {
        err(
          "FLOW_SUBFLOW_INPUT_UNKNOWN",
          `Sub-flow "${n.flow}" has no input "${k}"`,
          `${path}/inputs/${esc(k)}`,
          qid,
        );
      }
    }
    for (const [k, v] of Object.entries(declared)) {
      if (v.required === true && v.default === undefined) {
        if (!(k in (n.inputs ?? {}))) {
          err(
            "FLOW_SUBFLOW_INPUT_MISSING",
            `Sub-flow "${n.flow}" needs input "${k}"`,
            `${path}/inputs`,
            qid,
          );
        }
      }
    }
    for (const [callerVar, out] of Object.entries(n.outputs ?? {})) {
      const op = `${path}/outputs/${esc(callerVar)}`;
      if (!(callee.outputs ?? []).includes(out)) {
        err(
          "FLOW_SUBFLOW_OUTPUT_UNKNOWN",
          `Sub-flow "${n.flow}" has no output "${out}"`,
          op,
          qid,
        );
      } else if (declType(sc, callerVar) === undefined) {
        err(
          "FLOW_SUBFLOW_OUTPUT_UNKNOWN",
          `Variable "${callerVar}" is not declared in the calling flow`,
          op,
          qid,
        );
      }
    }
  };

  const graphs = new Map<
    string,
    {
      adj: number[][];
      byId: Map<string, number>;
      nodes: FlowNode[];
      sc: Scope;
    }
  >();
  const checkScope = (sc: Scope): void => {
    const { base, nodes } = sc;
    const qid = (id: string): string => qidOf(sc, id);
    const byId = new Map<string, number>();
    nodes.forEach((n, i) => {
      if (byId.has(n.id)) {
        err(
          "FLOW_DUPLICATE_ID",
          `Duplicate node id "${n.id}"`,
          `${base}/nodes/${i}/id`,
          qid(n.id),
        );
      } else byId.set(n.id, i);
      entries.push({ n, sc, path: `${base}/nodes/${i}`, qid: qid(n.id) });
    });
    if (!byId.has(sc.start)) {
      err(
        "FLOW_START_MISSING",
        `Start node "${sc.start}" does not exist`,
        `${base}/start`,
      );
    }

    // per-language text
    nodes.forEach((n, i) => {
      if (n.type !== "speak" && n.type !== "end") return;
      for (const [k, v] of Object.entries(n.translations ?? {})) {
        const tp = `${base}/nodes/${i}/translations/${esc(k)}`;
        if (!isIsoLanguage(k)) {
          err(
            "FLOW_LANGUAGE_INVALID",
            `Translation key "${k}" is not an ISO 639-1 code such as "es"`,
            tp,
            qid(n.id),
          );
        } else if (typeof v === "string" && v.trim() === "") {
          issue(
            warnings,
            "FLOW_TRANSLATION_EMPTY",
            `Translation "${k}" is empty; the node says nothing in that language`,
            tp,
            qid(n.id),
          );
        }
      }
    });

    // targets and graph
    const adj: number[][] = nodes.map(() => []);
    nodes.forEach((n, i) => {
      for (const t of targetsOf(n, `${base}/nodes/${i}`)) {
        const to = byId.get(t.target);
        if (to === undefined) {
          err(
            "FLOW_UNKNOWN_TARGET",
            `Node "${t.target}" does not exist`,
            t.path,
            qid(n.id),
          );
        } else adj[i]!.push(to);
      }
    });
    // scope-wide error handler: unknown id, missing target, reachability
    const scopeOnError = sc.onError;
    const scopeOnErrorIdx =
      typeof scopeOnError === "string" ? byId.get(scopeOnError) : undefined;
    if (typeof scopeOnError === "string" && scopeOnErrorIdx === undefined) {
      err(
        "FLOW_UNKNOWN_TARGET",
        `Node "${scopeOnError}" does not exist`,
        `${base}/onError`,
      );
    }
    nodes.forEach((n, i) => {
      if (!errorCapable.has(n.type)) return;
      const own = (n as { onError?: string }).onError;
      if (own !== undefined) return;
      const mainCall = n.type === "subflow" || n.type === "loop";
      if (sc.name === undefined && !mainCall) {
        if (scopeOnError === undefined && flow.errorSubflow === undefined) {
          err(
            "FLOW_MISSING_ERROR_TARGET",
            "Set an error target on this node or a flow-wide error handler.",
            `${base}/nodes/${i}/onError`,
            n.id,
          );
        }
      } else if (
        sc.name === undefined &&
        scopeOnError === undefined &&
        flow.errorSubflow === undefined
      ) {
        issue(
          warnings,
          "FLOW_ERROR_UNHANDLED",
          "An error in this call has no handler and ends the session.",
          `${base}/nodes/${i}/onError`,
          n.id,
        );
      }
      if (scopeOnErrorIdx !== undefined) adj[i]!.push(scopeOnErrorIdx);
    });
    // regex rules
    nodes.forEach((n, i) => {
      const np = `${base}/nodes/${i}`;
      if (n.type === "condition") checkRules(n.rules, `${np}/rules`, qid(n.id));
      if (n.type === "loop" && n.until)
        checkRules(n.until, `${np}/until`, qid(n.id));
      if (n.type === "decision") {
        const seenIds = new Set<string>();
        n.branches.forEach((b, j) => {
          checkRules(b.rules, `${np}/branches/${j}/rules`, qid(n.id));
          if (seenIds.has(b.id)) {
            err(
              "FLOW_DUPLICATE_BRANCH_ID",
              `Branch id "${b.id}" is used twice in this decision`,
              `${np}/branches/${j}/id`,
              qid(n.id),
            );
          }
          if (b.id === "default") {
            err(
              "FLOW_RESERVED_BRANCH_ID",
              'Branch id "default" is reserved for the default path.',
              `${np}/branches/${j}/id`,
              qid(n.id),
            );
          }
          seenIds.add(b.id);
        });
      }
    });
    graphs.set(sc.name ?? "", { adj, byId, nodes, sc });
    const startIdx = byId.get(sc.start);
    if (startIdx !== undefined) {
      const seen = new Array<boolean>(nodes.length).fill(false);
      const queue = [startIdx];
      seen[startIdx] = true;
      // Channel and trigger entries are roots of the main flow.
      nodes.forEach((n, i) => {
        if (
          (n.type === "channel_entry" || n.type === "trigger_entry") &&
          sc.name === undefined &&
          !seen[i]
        ) {
          seen[i] = true;
          queue.push(i);
        }
      });
      while (queue.length > 0) {
        for (const w of adj[queue.shift()!]!) {
          if (!seen[w]) {
            seen[w] = true;
            queue.push(w);
          }
        }
      }
      nodes.forEach((n, i) => {
        if (!seen[i]) {
          err(
            "FLOW_UNREACHABLE",
            `Node "${n.id}" cannot be reached from start`,
            `${base}/nodes/${i}`,
            qid(n.id),
          );
        }
      });
    }
    for (const comp of sccs(adj)) {
      const cyclic = comp.length > 1 || adj[comp[0]!]!.includes(comp[0]!);
      if (!cyclic) continue;
      if (
        comp.some(
          (i) =>
            nodes[i]!.type === "listen" ||
            nodes[i]!.type === "msg_listen" ||
            nodes[i]!.type === "msg_buttons" ||
            nodes[i]!.type === "msg_list" ||
            nodes[i]!.type === "wait",
        )
      )
        continue;
      const first = Math.min(...comp);
      err(
        "FLOW_BUSY_LOOP",
        `Nodes ${comp.map((i) => `"${nodes[i]!.id}"`).join(", ")} loop without a listen or wait node`,
        `${base}/nodes/${first}`,
        qid(nodes[first]!.id),
      );
    }

    // send_dtmf: a literal digit string is checked at save time; a templated one at run time
    nodes.forEach((n, i) => {
      if (n.type !== "send_dtmf" || typeof n.digits !== "string") return;
      if (n.digits.includes("{{") || isValidDtmfDigits(n.digits)) return;
      err(
        "FLOW_DTMF_DIGITS_INVALID",
        `Digits must be 1 to ${FLOW_DTMF_MAX_DIGITS} characters from 0-9, *, #, A-D and "," (500 ms pause)`,
        `${base}/nodes/${i}/digits`,
        qid(n.id),
      );
    });

    // dial: a literal target is checked at save time; a templated one at run time
    nodes.forEach((n, i) => {
      if (n.type !== "dial" || typeof n.to !== "string") return;
      if (n.to.includes("{{") || DIAL_NUMBER_RE.test(n.to)) return;
      err(
        "FLOW_DIAL_TO_INVALID",
        "The number to dial must be in +E.164 form, such as +15550123; a sip: target is not supported",
        `${base}/nodes/${i}/to`,
        qid(n.id),
      );
    });

    // routes
    nodes.forEach((n, i) => {
      if (n.type !== "route") return;
      const np = `${base}/nodes/${i}`;
      if (n.paths.length === 0) {
        err(
          "FLOW_ROUTE_NO_PATHS",
          "Route needs at least one path",
          `${np}/paths`,
          qid(n.id),
        );
      }
      const ids = new Set<string>();
      n.paths.forEach((p, j) => {
        const pp = `${np}/paths/${j}`;
        if (p.examples.length === 0) {
          err(
            "FLOW_ROUTE_NO_EXAMPLES",
            `Path "${p.id}" needs at least one example`,
            `${pp}/examples`,
            qid(n.id),
          );
        }
        if (p.id === "none" || ids.has(p.id)) {
          err(
            "FLOW_DUPLICATE_PATH",
            p.id === "none"
              ? 'Path id "none" is reserved'
              : `Duplicate path id "${p.id}"`,
            `${pp}/id`,
            qid(n.id),
          );
        }
        ids.add(p.id);
      });
    });

    // variables
    const written = writtenOf(sc);
    const known = (name: string): boolean => {
      if (BUILTINS.has(name) || written.has(name)) return true;
      // Fields of the trigger's payload; an absent field renders empty.
      if (name.startsWith("trigger.payload.")) return true;
      const dot = name.indexOf(".");
      if (dot > 0) {
        const head = name.slice(0, dot);
        const tail = name.slice(dot + 1);
        if (head === "route")
          return nodes.some((n) => n.type === "route" && n.id === tail);
        if (head === "error") return byId.has(tail);
        // Phone call headers the trunk passes through; unknown names render empty.
        if (head === "call" && tail.startsWith("headers.")) return true;
      }
      const parts = name.split(".");
      for (let k = parts.length - 1; k >= 1; k--) {
        if (written.has(parts.slice(0, k).join("."))) return true;
      }
      return false;
    };
    const checkVar = (
      v: string,
      path: string,
      nodeId: string,
      strict: boolean,
    ): void => {
      if (v === "loop.index" || v === "loop.count") {
        if (sc.name === undefined) {
          err(
            "FLOW_LOOP_VAR_OUTSIDE_LOOP",
            `"${v}" only exists inside a sub-flow run by a loop node`,
            path,
            nodeId,
          );
        } else loopRefs.push({ sc, path, qid: nodeId });
        return;
      }
      if (strict && !known(v)) {
        err(
          "FLOW_UNKNOWN_VARIABLE",
          `Variable "${v}" is not defined`,
          path,
          nodeId,
        );
      }
    };
    const ruleVars = (
      g: FlowRule | FlowRuleGroup,
      path: string,
      cb: (v: string, path: string) => void,
    ): void => {
      if ("var" in g) return cb(g.var, `${path}/var`);
      const key = "all" in g ? "all" : "any";
      const list = "all" in g ? g.all : g.any;
      list.forEach((r, k) => ruleVars(r, `${path}/${key}/${k}`, cb));
    };
    nodes.forEach((n, i) => {
      const np = `${base}/nodes/${i}`;
      templatesOf(n, np, (path, s) => {
        for (const v of templateVars(parseTemplate(s))) {
          checkVar(v, path, qid(n.id), true);
        }
      });
      // Main-flow condition/decision rules stay unchecked (old flows); sub-flow
      // rules and loop `until` are scope-checked.
      const strictRules = sc.name !== undefined;
      if (n.type === "condition") {
        ruleVars(n.rules, `${np}/rules`, (v, p) =>
          checkVar(v, p, qid(n.id), strictRules),
        );
      }
      if (n.type === "decision") {
        n.branches.forEach((b, j) =>
          ruleVars(b.rules, `${np}/branches/${j}/rules`, (v, p) =>
            checkVar(v, p, qid(n.id), strictRules),
          ),
        );
      }
      if (n.type === "loop" && n.until) {
        ruleVars(n.until, `${np}/until`, (v, p) =>
          checkVar(v, p, qid(n.id), true),
        );
      }
    });
  };
  for (const sc of scopes) checkScope(sc);

  /** Channel entries, served channels and node support per channel. */
  const entryNodes = entries.filter(
    (e) => e.sc.name === undefined && e.n.type === "channel_entry",
  );
  const triggerEntryNodes = entries.filter(
    (e) => e.sc.name === undefined && e.n.type === "trigger_entry",
  );
  /** Trigger entries: unique names, a main-flow home and a messaging channel to run on. */
  const checkTriggerEntries = (servedChannels: Set<FlowChannel>): void => {
    const names = new Map<string, string>();
    for (const e of entries) {
      if (e.n.type !== "trigger_entry") continue;
      const n = e.n;
      if (e.sc.name !== undefined) {
        err(
          "FLOW_SCHEMA",
          "A trigger entry belongs in the main flow, not in a sub-flow",
          e.path,
          e.qid,
        );
      }
      const first = names.get(n.name);
      if (first !== undefined) {
        err(
          "FLOW_TRIGGER_ENTRY_DUPLICATE",
          `Trigger entry "${n.name}" is already used by "${first}"`,
          `${e.path}/name`,
          e.qid,
        );
      } else names.set(n.name, e.qid);
      if (n.subflow !== undefined) {
        const callee = subs[n.subflow];
        if (!callee) {
          err(
            "FLOW_SUBFLOW_UNKNOWN",
            `Sub-flow "${n.subflow}" does not exist`,
            `${e.path}/subflow`,
            e.qid,
          );
        } else if (callee.nodes.some((x) => x.type === "exit")) {
          issue(
            warnings,
            "FLOW_ENTRY_SUBFLOW_EXIT",
            `Sub-flow "${n.subflow}" has a Return node; on this entry it ends the conversation`,
            `${e.path}/subflow`,
            e.qid,
          );
        }
      }
      if (![...servedChannels].some((c) => c !== "voice")) {
        issue(
          warnings,
          "FLOW_TRIGGER_ENTRY_UNREACHABLE",
          "The flow serves no chat, WhatsApp, Telegram, Instagram or Facebook channel, so a trigger never reaches this entry",
          e.path,
          e.qid,
        );
      }
    }
  };
  const checkChannels = (): void => {
    const startChannels: readonly FlowChannel[] =
      flow.channels ?? FLOW_DEFAULT_CHANNELS;
    const servedBy = new Map<FlowChannel, string>();
    startChannels.forEach((c, i) => {
      if (servedBy.has(c)) {
        err(
          "FLOW_CHANNEL_DUPLICATE",
          `Channel "${c}" is listed twice`,
          `/channels/${i}`,
        );
      } else servedBy.set(c, "start");
    });
    const roots: { channel: FlowChannel; e?: Entry }[] = startChannels.map(
      (c) => ({ channel: c }),
    );
    for (const e of entryNodes) {
      const n = e.n as Extract<FlowNode, { type: "channel_entry" }>;
      if (servedBy.has(n.channel)) {
        err(
          "FLOW_CHANNEL_DUPLICATE",
          servedBy.get(n.channel) === "start"
            ? `Channel "${n.channel}" is already served by the start node`
            : `Channel "${n.channel}" already has an entry`,
          `${e.path}/channel`,
          e.qid,
        );
        continue;
      }
      servedBy.set(n.channel, e.qid);
      roots.push({ channel: n.channel, e });
      if (n.subflow !== undefined) {
        const callee = subs[n.subflow];
        if (!callee) {
          err(
            "FLOW_SUBFLOW_UNKNOWN",
            `Sub-flow "${n.subflow}" does not exist`,
            `${e.path}/subflow`,
            e.qid,
          );
        } else if (callee.nodes.some((x) => x.type === "exit")) {
          issue(
            warnings,
            "FLOW_ENTRY_SUBFLOW_EXIT",
            `Sub-flow "${n.subflow}" has a Return node; on this entry it ends the conversation`,
            `${e.path}/subflow`,
            e.qid,
          );
        }
      }
    }
    if (servedBy.size === 0) {
      issue(
        warnings,
        "FLOW_CHANNEL_UNSERVED",
        "The flow serves no channel; every session is refused",
        "/channels",
      );
    }
    checkTriggerEntries(new Set(servedBy.keys()));
    // Node support per channel, through entries, sub-flows and loops.
    const reported = new Set<string>();
    const reportRoot = (channel: FlowChannel, f: WalkFinding): void => {
      if (f.kind === "unsupported") {
        const { n, own, at } = f;
        const target = at ?? own;
        const rk = `${channel}\u0000${target?.qid ?? ""}`;
        if (target && !reported.has(rk)) {
          reported.add(rk);
          err(
            "FLOW_NODE_UNSUPPORTED_ON_CHANNEL",
            at
              ? `This call reaches a "${n.type}" node, which does not run on ${channel}`
              : `A "${n.type}" node does not run on ${channel}`,
            at ? at.path : (own?.path ?? ""),
            target.qid,
          );
        }
      } else if (f.kind === "limit") {
        const { own, suffix, message } = f;
        const lk = `limit\u0000${own.qid}\u0000${suffix}\u0000${message}`;
        if (reported.has(lk)) return;
        reported.add(lk);
        err(
          "FLOW_SCHEMA",
          `${message} on ${channel}`,
          `${own.path}${suffix}`,
          own.qid,
        );
      } else {
        const { own, at } = f;
        // The reply is stored as text; "speak" has no voice to use here.
        const target = at ?? own;
        const rk = `speak\u0000${target?.qid ?? ""}`;
        if (target && !reported.has(rk)) {
          reported.add(rk);
          issue(
            warnings,
            "FLOW_LLM_SPEAK_UNSERVED_ON_CHANNEL",
            at
              ? `This call reaches an "llm" node with speak on, which has no voice on ${channel}`
              : `An "llm" node with speak on has no voice on ${channel}`,
            at ? at.path : (own?.path ?? ""),
            target.qid,
          );
        }
      }
    };
    /**
     * Walks the graph for one channel from `from` in scope `scopeName`
     * (`at` is the entry whose call the walk starts in), through sub-flows
     * and loops, and hands every finding to `report`.
     */
    const walkRoot = (
      channel: FlowChannel,
      scopeName: string,
      from: number[],
      at: Entry | undefined,
      report: (f: WalkFinding) => void,
    ): void => {
      const seen = new Set<string>();
      const walk = (
        scope: string,
        start: number[],
        callAt: Entry | undefined,
      ): void => {
        const g = graphs.get(scope);
        if (!g) return;
        const queue = [...start];
        while (queue.length > 0) {
          const i = queue.shift()!;
          const key = `${callAt?.qid ?? ""}\u0000${scope}\u0000${i}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const n = g.nodes[i]!;
          const own = entries.find((x) => x.sc === g.sc && x.n === n);
          if (!flowNodeSupportsChannel(n, channel)) {
            report({ kind: "unsupported", n, own, at: callAt });
          }
          const lim = FLOW_CHANNEL_LIMITS[channel];
          if (own && lim && flowNodeSupportsChannel(n, channel)) {
            for (const li of msgLimitIssues(n, lim)) {
              report({
                kind: "limit",
                n,
                own,
                suffix: li.suffix,
                message: li.message,
              });
            }
          }
          if (
            isMessagingChannel(channel) &&
            n.type === "llm" &&
            n.speak === true
          ) {
            report({ kind: "speak", n, own, at: callAt });
          }
          if (n.type === "subflow" || n.type === "loop") {
            const cg = graphs.get(n.flow);
            const cs = cg?.byId.get(cg.sc.start);
            if (cg && cs !== undefined) walk(n.flow, [cs], callAt ?? own);
          }
          queue.push(...g.adj[i]!);
        }
      };
      walk(scopeName, from, at);
    };
    for (const r of roots) {
      const report = (f: WalkFinding): void => reportRoot(r.channel, f);
      const main = graphs.get("");
      if (!main) continue;
      if (!r.e) {
        const s0 = main.byId.get(flow.start);
        if (s0 !== undefined) walkRoot(r.channel, "", [s0], undefined, report);
        continue;
      }
      const n = r.e.n as Extract<FlowNode, { type: "channel_entry" }>;
      if (n.subflow !== undefined) {
        const cg = graphs.get(n.subflow);
        const cs = cg?.byId.get(cg.sc.start);
        if (cg && cs !== undefined) {
          walkRoot(r.channel, n.subflow, [cs], r.e, report);
        }
      } else {
        const i = main.byId.get(n.id);
        if (i !== undefined) walkRoot(r.channel, "", [i], undefined, report);
      }
    }
    // Behind a trigger entry: the automation that starts it is unknown, so a
    // finding is an error only when no served channel could run the node.
    const triggerChannels = [...servedBy.keys()].filter((c) =>
      nodeSupportsChannel("trigger_entry", c),
    );
    const main = graphs.get("");
    if (triggerChannels.length === 0 || !main) return;
    const list = (cs: readonly FlowChannel[]): string => cs.join(", ");
    for (const e of triggerEntryNodes) {
      const n = e.n as Extract<FlowNode, { type: "trigger_entry" }>;
      let scope = "";
      let from: number | undefined = main.byId.get(n.id);
      let at: Entry | undefined;
      if (n.subflow !== undefined) {
        const cg = graphs.get(n.subflow);
        scope = n.subflow;
        from = cg?.byId.get(cg.sc.start);
        at = e;
      }
      if (from === undefined) continue;
      const unsupported = new Map<
        string,
        { f: Extract<WalkFinding, { kind: "unsupported" }>; on: FlowChannel[] }
      >();
      const limits = new Map<
        string,
        {
          f: Extract<WalkFinding, { kind: "limit" }>;
          on: { channel: FlowChannel; message: string }[];
        }
      >();
      const speaks = new Map<
        string,
        { f: Extract<WalkFinding, { kind: "speak" }>; on: FlowChannel[] }
      >();
      for (const c of triggerChannels) {
        walkRoot(c, scope, [from], at, (f) => {
          if (f.kind === "unsupported") {
            const target = f.at ?? f.own;
            if (!target) return;
            const k = `${target.qid}\u0000${f.own?.qid ?? ""}`;
            const hit = unsupported.get(k) ?? { f, on: [] };
            if (!hit.on.includes(c)) hit.on.push(c);
            unsupported.set(k, hit);
          } else if (f.kind === "limit") {
            const k = `${f.own.qid}\u0000${f.suffix}`;
            const hit = limits.get(k) ?? { f, on: [] };
            if (!hit.on.some((x) => x.channel === c)) {
              hit.on.push({ channel: c, message: f.message });
            }
            limits.set(k, hit);
          } else {
            const target = f.at ?? f.own;
            if (!target) return;
            const hit = speaks.get(target.qid) ?? { f, on: [] };
            if (!hit.on.includes(c)) hit.on.push(c);
            speaks.set(target.qid, hit);
          }
        });
      }
      // An error on a call wins over a warning on the same call.
      const warned = new Set<string>();
      const bySeverity = [...unsupported.values()].sort(
        (x, y) => y.on.length - x.on.length,
      );
      for (const { f, on } of bySeverity) {
        const target = (f.at ?? f.own)!;
        const qid = target.qid;
        // Already an error from a channel root: not reported twice.
        if (
          [...servedBy.keys()].some((c) => reported.has(`${c}\u0000${qid}`))
        ) {
          continue;
        }
        const where = f.at
          ? `${f.at === e ? "Through its sub-flow" : "Through this call"}, a "${f.n.type}" node behind trigger entry "${n.name}"`
          : `A "${f.n.type}" node behind trigger entry "${n.name}"`;
        const message = `${where} does not run on ${list(on)}`;
        if (on.length === triggerChannels.length) {
          for (const c of triggerChannels) reported.add(`${c}\u0000${qid}`);
          err(
            "FLOW_NODE_UNSUPPORTED_ON_CHANNEL",
            message,
            f.at ? f.at.path : (f.own?.path ?? ""),
            qid,
          );
        } else if (!warned.has(`${qid}\u0000${message}`)) {
          warned.add(`${qid}\u0000${message}`);
          issue(
            warnings,
            "FLOW_TRIGGER_NODE_CHANNEL",
            message,
            f.at ? f.at.path : (f.own?.path ?? ""),
            qid,
          );
        }
      }
      // A node is an error when the channels it fails on, over unsupported
      // plus all its limits, cover every channel that can receive the trigger;
      // with one working channel its limit findings stay warnings.
      const limitsByNode = new Map<
        string,
        typeof limits extends Map<string, infer V> ? V[] : never
      >();
      for (const hit of limits.values()) {
        const list0 = limitsByNode.get(hit.f.own.qid) ?? [];
        list0.push(hit);
        limitsByNode.set(hit.f.own.qid, list0);
      }
      for (const hits of limitsByNode.values()) {
        const node = hits[0]!.f;
        const failing = new Set<FlowChannel>();
        for (const u of unsupported.values()) {
          if (u.f.own === node.own) for (const c of u.on) failing.add(c);
        }
        for (const h of hits) for (const x of h.on) failing.add(x.channel);
        const covered = triggerChannels.every((c) => failing.has(c));
        for (const { f, on } of hits) {
          const keys = on.map(
            (x) => `limit\u0000${f.own.qid}\u0000${f.suffix}\u0000${x.message}`,
          );
          // Already an error from a channel root or an earlier entry.
          if (keys.some((k) => reported.has(k))) continue;
          const what = on.map((x) => `${x.message} on ${x.channel}`).join("; ");
          if (covered) {
            for (const k of keys) reported.add(k);
            err(
              "FLOW_SCHEMA",
              `${what} (behind trigger entry "${n.name}")`,
              `${f.own.path}${f.suffix}`,
              f.own.qid,
            );
          } else {
            issue(
              warnings,
              "FLOW_TRIGGER_NODE_CHANNEL",
              `${what} (behind trigger entry "${n.name}")`,
              `${f.own.path}${f.suffix}`,
              f.own.qid,
            );
          }
        }
      }
      for (const [qid, { f, on }] of speaks) {
        const rk = `speak\u0000${qid}`;
        if (reported.has(rk)) continue;
        reported.add(rk);
        issue(
          warnings,
          "FLOW_LLM_SPEAK_UNSERVED_ON_CHANNEL",
          f.at
            ? `${f.at === e ? "Its sub-flow reaches" : "This call reaches"} an "llm" node with speak on, which has no voice on ${list(on)}`
            : `An "llm" node with speak on has no voice on ${list(on)}`,
          f.at ? f.at.path : (f.own?.path ?? ""),
          qid,
        );
      }
    }
  };

  // base language
  if (flow.language !== undefined && !isIsoLanguage(flow.language)) {
    err(
      "FLOW_LANGUAGE_INVALID",
      `Flow language must be an ISO 639-1 code such as "en"`,
      "/language",
    );
  } else if (
    flow.language === undefined &&
    entries.some(
      (e) =>
        (e.n.type === "subflow" || e.n.type === "loop") &&
        e.n.language !== undefined,
    )
  ) {
    issue(
      warnings,
      "FLOW_BASE_LANGUAGE_MISSING",
      `A call node sets a language but the flow has no "language"; the caller's language is unknown when the call returns`,
      "/language",
    );
  }

  // reserved names
  for (const k of Object.keys(flow.variables ?? {})) {
    if (k === "lastError") {
      err(
        "FLOW_VARIABLE_RESERVED",
        '"lastError" is reserved for the error-handler built-ins',
        `/variables/${esc(k)}`,
      );
    }
  }
  // `trigger.*` is set by a trigger turn and read-only for the flow.
  const readOnly = (name: string): boolean => name.startsWith("trigger.");
  const reserveTrigger = (path: string, qid?: string): void => {
    err("FLOW_VARIABLE_RESERVED", '"trigger.*" is read-only', path, qid);
  };
  for (const k of Object.keys(flow.variables ?? {})) {
    if (readOnly(k)) reserveTrigger(`/variables/${esc(k)}`);
  }
  for (const e of entries) {
    const n = e.n;
    const keys = (rec: Record<string, unknown> | undefined, seg: string) => {
      for (const k of Object.keys(rec ?? {})) {
        if (readOnly(k)) reserveTrigger(`${e.path}/${seg}/${esc(k)}`, e.qid);
      }
    };
    if (n.type === "set") keys(n.assign, "assign");
    if (n.type === "http" || n.type === "mcp" || n.type === "tool")
      keys(n.map, "map");
    if (n.type === "subflow" || n.type === "loop") keys(n.outputs, "outputs");
    if (
      (n.type === "tool" || n.type === "llm" || n.type === "msg_listen") &&
      n.saveAs !== undefined &&
      readOnly(n.saveAs)
    ) {
      reserveTrigger(`${e.path}/saveAs`, e.qid);
    }
    // http / mcp / tool write `<id>.status` / `<id>.result`.
    if (
      (n.type === "http" || n.type === "mcp" || n.type === "tool") &&
      n.id === "trigger"
    ) {
      reserveTrigger(`${e.path}/id`, e.qid);
    }
  }
  for (const sc of scopes) {
    if (sc.sub === undefined) continue;
    for (const key of ["inputs", "variables"] as const) {
      for (const k of Object.keys(sc.sub[key] ?? {})) {
        if (readOnly(k)) reserveTrigger(`${sc.base}/${key}/${esc(k)}`);
      }
    }
    (sc.sub.outputs ?? []).forEach((o, i) => {
      if (readOnly(o)) reserveTrigger(`${sc.base}/outputs/${i}`);
    });
    for (const key of ["inputs", "variables"] as const) {
      if ("lastError" in (sc.sub[key] ?? {})) {
        err(
          "FLOW_VARIABLE_RESERVED",
          '"lastError" is reserved for the error-handler built-ins',
          `${sc.base}/${key}/lastError`,
        );
      }
    }
    if (isIsolated(sc)) {
      const own = new Set([
        ...Object.keys(sc.sub.inputs ?? {}),
        ...Object.keys(sc.sub.variables ?? {}),
      ]);
      (sc.sub.outputs ?? []).forEach((o, i) => {
        if (!own.has(o)) {
          err(
            "FLOW_SUBFLOW_OUTPUT_UNKNOWN",
            `Output "${o}" is not an input or variable of sub-flow "${sc.name}"`,
            `${sc.base}/outputs/${i}`,
          );
        }
      });
    }
  }

  // sub-flows: shape, calls, graph
  for (const sc of scopes) {
    if (sc.sub === undefined) continue;
    if (sc.sub.shareVariables === true) {
      for (const key of ["inputs", "variables", "outputs"] as const) {
        if (sc.sub[key] !== undefined) {
          err(
            "FLOW_SUBFLOW_SHARED_FIELDS",
            `Shared sub-flow "${sc.name}" uses the caller's variables; remove ${key}`,
            `${sc.base}/${key}`,
          );
        }
      }
    }
  }
  for (const e of entries) {
    if (e.n.type === "exit" && e.sc.name === undefined) {
      err(
        "FLOW_EXIT_IN_MAIN",
        "Exit returns to a caller; the main flow has none. Use End call.",
        e.path,
        e.qid,
      );
    }
    if (e.n.type === "subflow" || e.n.type === "loop") checkCall(e, e.n);
    if (e.n.type === "channel_entry" && e.sc.name !== undefined) {
      err(
        "FLOW_SCHEMA",
        "A channel entry belongs in the main flow, not in a sub-flow",
        e.path,
        e.qid,
      );
    }
    if (e.n.type === "tg_call_button") {
      // Telegram sendMessage text is 1-4096 characters; the 64-character button
      // caption is our own cap (the Bot API documents no limit).
      if (e.n.text.trim() === "") {
        err("FLOW_SCHEMA", "Text must not be empty", `${e.path}/text`, e.qid);
      }
      if (e.n.buttonLabel.trim() === "") {
        err(
          "FLOW_SCHEMA",
          "Button label must not be empty",
          `${e.path}/buttonLabel`,
          e.qid,
        );
      }
    }
    for (const si of msgShapeIssues(e.n)) {
      err("FLOW_SCHEMA", si.message, `${e.path}${si.suffix}`, e.qid);
    }
    if (
      (e.n.type === "msg_listen" ||
        e.n.type === "msg_buttons" ||
        e.n.type === "msg_list") &&
      e.n.timeout !== undefined
    ) {
      const ms = isoDurationMs(e.n.timeout);
      if (ms === null || ms <= 0 || ms > FLOW_MSG_LISTEN_MAX_MS) {
        err(
          "FLOW_SCHEMA",
          "Timeout must be an ISO 8601 duration such as PT30M, at most 7 days",
          `${e.path}/timeout`,
          e.qid,
        );
      }
    }
  }
  checkChannels();
  const ix = new Map(subNames.map((n, i) => [n, i]));
  const callAdj: number[][] = subNames.map(() => []);
  for (const c of calls) {
    if (c.from.name === undefined) continue;
    const to = ix.get(c.to);
    if (to !== undefined) callAdj[ix.get(c.from.name)!]!.push(to);
  }
  for (const comp of sccs(callAdj)) {
    if (comp.length === 1 && !callAdj[comp[0]!]!.includes(comp[0]!)) continue;
    const name = subNames[Math.min(...comp)]!;
    err(
      "FLOW_SUBFLOW_CYCLE",
      `Sub-flows ${comp.map((i) => `"${subNames[i]}"`).join(", ")} call each other in a cycle. Use a loop node to repeat.`,
      `/subflows/${esc(name)}`,
    );
  }
  const errSub =
    flow.errorSubflow !== undefined ? subs[flow.errorSubflow] : undefined;
  if (flow.errorSubflow !== undefined) {
    if (!errSub) {
      err(
        "FLOW_SUBFLOW_UNKNOWN",
        `Sub-flow "${flow.errorSubflow}" does not exist`,
        "/errorSubflow",
      );
    } else {
      for (const e of entries) {
        if (e.sc.name === flow.errorSubflow && e.n.type === "exit") {
          err(
            "FLOW_ERROR_SUBFLOW_EXIT",
            "The error-handler sub-flow must finish with End call, not Return",
            e.path,
            e.qid,
          );
        }
      }
      for (const [k, v] of Object.entries(errSub.inputs ?? {})) {
        if (v.required === true && v.default === undefined) {
          err(
            "FLOW_ERROR_SUBFLOW_INPUTS",
            `The error-handler sub-flow cannot have a required input without a default ("${k}")`,
            "/errorSubflow",
          );
        }
      }
    }
  }
  // loop.* in a sub-flow that no loop node calls
  const loopCalled = new Set(calls.filter((c) => c.loop).map((c) => c.to));
  for (const r of loopRefs) {
    if (!loopCalled.has(r.sc.name!)) {
      issue(
        warnings,
        "FLOW_LOOP_VAR_OUTSIDE_LOOP",
        `No loop node runs sub-flow "${r.sc.name}", so loop.index and loop.count are empty here`,
        r.path,
        r.qid,
      );
    }
  }
  // unused sub-flows
  const used = new Set<string>();
  const queue: string[] = [];
  const use = (n: string): void => {
    if (n in subs && !used.has(n)) {
      used.add(n);
      queue.push(n);
    }
  };
  for (const c of calls) if (c.from.name === undefined) use(c.to);
  for (const e of [...entryNodes, ...triggerEntryNodes]) {
    const sf = (e.n as { subflow?: string }).subflow;
    if (sf !== undefined) use(sf);
  }
  if (flow.errorSubflow !== undefined) use(flow.errorSubflow);
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const c of calls) if (c.from.name === cur) use(c.to);
  }
  for (const name of subNames) {
    if (!used.has(name)) {
      issue(
        warnings,
        "FLOW_SUBFLOW_UNUSED",
        `Sub-flow "${name}" is never called`,
        `/subflows/${esc(name)}`,
      );
    }
  }

  // Main flow and shared sub-flows write the same root keys (error.<id>,
  // <id>.status, <id>.result, route.<id>), so those node ids must not clash.
  const rootIds = new Map<string, string>();
  for (const e of entries) {
    if (e.sc.sub !== undefined && e.sc.sub.shareVariables !== true) continue;
    if (!["http", "mcp", "tool", "route", "llm"].includes(e.n.type)) continue;
    const first = rootIds.get(e.n.id);
    if (first === undefined) rootIds.set(e.n.id, e.qid);
    else
      err(
        "FLOW_SUBFLOW_ID_CLASH",
        `Node id "${e.n.id}" is also used by "${first}", and both write the same variables; rename one`,
        `${e.path}/id`,
        e.qid,
      );
  }

  // URLs
  for (const e of entries) {
    if (e.n.type !== "http") continue;
    const p = urlProblem(e.n.url);
    if (p) err(p.code, p.message, `${e.path}/url`, e.qid);
  }
  (flow.tools?.toolSources ?? []).forEach((s, i) => {
    if (s.kind !== "mcp") return;
    // "custom" is the owner name of the project's own tools: the `tool` node,
    // mocks and recordings tell the two apart by it.
    if (s.name === "custom") {
      err(
        "FLOW_MCP_SOURCE_RESERVED",
        'MCP source name "custom" is reserved for custom tools',
        `/tools/toolSources/${i}/name`,
      );
    }
    const p = urlProblem(s.url);
    if (p) err(p.code, p.message, `/tools/toolSources/${i}/url`);
  });

  // secrets
  const declared = new Map<string, string>();
  const refs: { name: string; path: string }[] = [];
  (flow.secrets ?? []).forEach((s, i) => {
    declared.set(s, declared.get(s) ?? `/secrets/${i}`);
    refs.push({ name: s, path: `/secrets/${i}` });
  });
  for (const [k, m] of Object.entries(flow.models)) {
    if ("apiKeySecret" in m) {
      const path = `/models/${esc(k)}/apiKeySecret`;
      declared.set(m.apiKeySecret, declared.get(m.apiKeySecret) ?? path);
      refs.push({ name: m.apiKeySecret, path });
    }
  }
  (flow.tools?.toolSources ?? []).forEach((s, i) => {
    if (s.kind === "mcp" && s.auth?.type === "bearer") {
      const path = `/tools/toolSources/${i}/auth/secret`;
      declared.set(s.auth.secret, declared.get(s.auth.secret) ?? path);
      refs.push({ name: s.auth.secret, path });
    }
  });
  for (const e of entries) {
    if (e.n.type !== "http") continue;
    for (const [h, v] of Object.entries(e.n.headers ?? {})) {
      if (typeof v === "string") continue;
      const path = `${e.path}/headers/${esc(h)}/secret`;
      if (!declared.has(v.secret)) {
        err(
          "FLOW_SECRET_UNDECLARED",
          `Secret "${v.secret}" is not listed in secrets`,
          path,
          e.qid,
        );
      }
      refs.push({ name: v.secret, path });
    }
  }
  for (const r of refs) {
    if (!r.name.startsWith("AGENT_")) {
      err(
        "FLOW_SECRET_PREFIX",
        `Secret "${r.name}" must start with AGENT_`,
        r.path,
      );
    }
  }
  if (ctx?.projectSecrets) {
    const have = new Set(ctx.projectSecrets);
    for (const [name, path] of declared) {
      if (!have.has(name)) {
        err(
          "FLOW_SECRET_MISSING",
          `Secret "${name}" does not exist in this project`,
          path,
        );
      }
    }
  }

  // models
  for (const [k, m] of Object.entries(flow.models)) {
    if ("use" in m) {
      const target = flow.models[m.use];
      if (!target || "use" in target) {
        err(
          "FLOW_MODEL_UNKNOWN",
          `Model "${m.use}" is not defined or is itself an alias`,
          `/models/${esc(k)}/use`,
        );
      }
    }
  }
  for (const { n, path, qid } of entries) {
    if (n.type !== "route" && n.type !== "llm") continue;
    const name = n.model ?? (n.type === "route" ? "classifier" : "default");
    // A route without its own model falls back to the flow's default model.
    const resolves =
      name in flow.models ||
      (n.type === "route" && n.model === undefined && "default" in flow.models);
    if (!resolves) {
      err(
        "FLOW_MODEL_UNKNOWN",
        `Model "${name}" is not defined in models`,
        `${path}/model`,
        qid,
      );
    }
  }

  // MCP sources and tools
  const mcpNames = new Set<string>();
  for (const s of flow.tools?.toolSources ?? [])
    if (s.kind === "mcp") mcpNames.add(s.name);
  const toolNames = ctx?.toolNames ? new Set(ctx.toolNames) : undefined;
  for (const { n, path, qid } of entries) {
    if (n.type === "mcp") {
      if (n.source === "service") {
        if (ctx?.hasService === false) {
          err(
            "FLOW_SERVICE_MISSING",
            "This project has no service tool source",
            `${path}/source`,
            qid,
          );
        }
      } else if (!mcpNames.has(n.source)) {
        err(
          "FLOW_MCP_SOURCE_UNKNOWN",
          `MCP source "${n.source}" is not defined in tools.toolSources`,
          `${path}/source`,
          qid,
        );
      }
      if (toolNames && !toolNames.has(n.tool)) {
        issue(
          warnings,
          "FLOW_TOOL_UNKNOWN",
          `Tool "${n.tool}" was not found`,
          `${path}/tool`,
          qid,
        );
      }
    }
    if (n.type === "tool") {
      Object.entries(n.map ?? {}).forEach(([k, ptr]) => {
        if (ptr !== "" && !ptr.startsWith("/")) {
          err(
            "FLOW_MAP_POINTER",
            `Map "${k}": "${ptr}" is not a JSON Pointer (use "" or a path starting with "/")`,
            `${path}/map/${esc(k)}`,
            qid,
          );
        }
      });
      if (toolNames && !toolNames.has(n.tool)) {
        err(
          "FLOW_TOOL_NODE_UNKNOWN",
          `Custom tool "${n.tool}" was not found`,
          `${path}/tool`,
          qid,
        );
      }
    }
    if (n.type === "llm" && toolNames && Array.isArray(n.tools)) {
      n.tools.forEach((t, j) => {
        if (!toolNames.has(t)) {
          issue(
            warnings,
            "FLOW_TOOL_UNKNOWN",
            `Tool "${t}" was not found`,
            `${path}/tools/${j}`,
            qid,
          );
        }
      });
    }
  }

  return finish();
}
