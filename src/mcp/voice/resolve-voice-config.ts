import { existsSync } from "node:fs";
import { join } from "node:path";
import type {
  SttConfig,
  TtsConfig,
  VoiceAgentConfig,
} from "@node-webrtc-rust/sdk/voice";
import { McpToolError } from "../errors.js";
import type { ManifestEntry } from "../models/download.js";
import { MARKER_FILE } from "../models/manager.js";
import type { ProjectSettings } from "../settings/project-settings.js";

/** The voice-catalog check, `validateVoiceCatalogChoice` from @node-webrtc-rust/voice-catalog. */
export type CatalogValidate = (
  vendorId: string,
  kind: "sttModel" | "ttsModel" | "ttsVoice",
  value: string,
  model?: string,
) => { message: string } | null;

export interface VoiceCatalogInput {
  /** The pinned model manifest (ids `stt-<lang>`, `tts-<lang>`, `whisper-tiny-lid`). */
  models: readonly Pick<
    ManifestEntry,
    "id" | "kind" | "bundle" | "language" | "speakerId"
  >[];
  validate: CatalogValidate;
}

export interface VoiceMissing {
  models: string[];
  secrets: string[];
}

export interface SecretsLookup {
  get(name: string): string | undefined;
}

/** Never accepted locally: `cluster-sherpa` is internal, `mock` is for tests. */
const NEVER_LOCAL = new Set(["cluster-sherpa", "mock"]);
/** SttConfig/TtsConfig have no region or key-pair fields these vendors need. */
const NOT_LOCAL_YET = new Set(["azure", "aws"]);

type Side =
  | NonNullable<ProjectSettings["voice"]>["stt"]
  | NonNullable<ProjectSettings["voice"]>["tts"];

function checkProvider(provider: string, kind: "stt" | "tts"): void {
  if (NEVER_LOCAL.has(provider)) {
    throw new McpToolError(
      "INVALID",
      `The ${kind} provider ${provider} cannot be used locally.`,
    );
  }
  if (NOT_LOCAL_YET.has(provider)) {
    throw new McpToolError(
      "INVALID",
      `The ${kind} provider ${provider} is not supported locally yet.`,
    );
  }
}

/**
 * Settings → nwr `VoiceAgentConfig`. Fields are only those on `SttConfig`/`TtsConfig`/
 * `LanguageIdConfig`. Missing models and secrets are listed, not thrown.
 */
export function resolveVoiceConfig(
  settings: ProjectSettings,
  secrets: SecretsLookup,
  modelsDir: string,
  catalog: VoiceCatalogInput,
): { config: VoiceAgentConfig; missing: VoiceMissing } {
  const voice = settings.voice;
  if (!voice) {
    throw new McpToolError(
      "INVALID",
      "voicethere.project.json has no voice settings.",
    );
  }
  const missing: VoiceMissing = { models: [], secrets: [] };

  const model = (id: string, kind: "stt" | "tts" | "lid") => {
    const entry = catalog.models.find((m) => m.id === id);
    if (!entry || entry.kind !== kind) {
      throw new McpToolError(
        "MODEL_UNKNOWN",
        `Unknown ${kind} model id ${id}.`,
      );
    }
    const modelPath = join(modelsDir, entry.bundle);
    if (!existsSync(join(modelPath, MARKER_FILE))) missing.models.push(id);
    return { entry, modelPath };
  };

  const apiKey = (
    side: Side & { apiKeySecret: string },
  ): string | undefined => {
    const v = secrets.get(side.apiKeySecret);
    if (v === undefined || v === "") missing.secrets.push(side.apiKeySecret);
    return v || undefined;
  };

  const validate = (
    provider: string,
    kind: "sttModel" | "ttsModel" | "ttsVoice",
    value: string,
    forModel?: string,
  ): void => {
    const err = catalog.validate(provider, kind, value, forModel);
    if (err !== null) throw new McpToolError("INVALID", err.message);
  };

  let stt: SttConfig;
  if (voice.stt.provider === "local-sherpa" && "modelId" in voice.stt) {
    const { entry, modelPath } = model(voice.stt.modelId, "stt");
    stt = { provider: "local-sherpa", modelPath, language: entry.language };
  } else if ("apiKeySecret" in voice.stt) {
    const s = voice.stt;
    checkProvider(s.provider, "stt");
    if (s.model !== undefined) validate(s.provider, "sttModel", s.model);
    const key = apiKey(s);
    stt = {
      provider: s.provider as SttConfig["provider"],
      ...(s.model !== undefined ? { model: s.model } : {}),
      ...(s.language !== undefined ? { language: s.language } : {}),
      ...(key !== undefined ? { apiKey: key } : {}),
    };
  } else {
    throw new McpToolError("INVALID", "Invalid STT settings.");
  }

  let tts: TtsConfig;
  if (voice.tts.provider === "local-sherpa" && "modelId" in voice.tts) {
    const { entry, modelPath } = model(voice.tts.modelId, "tts");
    tts = {
      provider: "local-sherpa",
      modelPath,
      voice: String(entry.speakerId ?? 0),
    };
  } else if ("apiKeySecret" in voice.tts) {
    const t = voice.tts;
    checkProvider(t.provider, "tts");
    if (t.model !== undefined) validate(t.provider, "ttsModel", t.model);
    if (t.voice !== undefined)
      validate(t.provider, "ttsVoice", t.voice, t.model);
    const key = apiKey(t);
    tts = {
      provider: t.provider as TtsConfig["provider"],
      ...(t.model !== undefined ? { model: t.model } : {}),
      ...(t.voice !== undefined ? { voice: t.voice } : {}),
      ...(key !== undefined ? { apiKey: key } : {}),
    };
  } else {
    throw new McpToolError("INVALID", "Invalid TTS settings.");
  }

  const config: VoiceAgentConfig = { stt, tts };
  if (voice.languageId?.enabled) {
    const { modelPath } = model(voice.languageId.modelId, "lid");
    const lid: NonNullable<VoiceAgentConfig["languageId"]> = {
      enabled: true,
      modelPath,
      ...(voice.languageId.allowlist
        ? { allowlist: voice.languageId.allowlist }
        : {}),
    };
    config.languageId = lid;
  }
  return { config, missing };
}
