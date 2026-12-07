import { z } from "zod";

/**
 * Mirrors the cloud dashboard's env key rule (ENV_KEY_PATTERN, MAX_ENV_KEY_LENGTH,
 * MAX_ENV_VALUE_LENGTH, MAX_ENV_ENTRIES in its `src/lib/projects/env-keys.ts`).
 * Keep in lockstep with schema/voicethere.project.schema.json.
 */
export const ENV_KEY_RE = /^AGENT_[A-Z0-9_]+$/;
export const MAX_ENV_KEY_LENGTH = 128;
export const MAX_ENV_VALUE_LENGTH = 8192;
export const MAX_ENV_ENTRIES = 64;
export const RESERVED_ENV_KEYS = [
  "AGENT_BUNDLE_PATH",
  "AGENT_CRASH_TTS_MESSAGE",
];

const secretName = z.string().regex(/^[A-Z][A-Z0-9_]{1,63}$/);
const text = z.string().min(1).max(200);

const sttSchema = z.union([
  z.strictObject({ provider: z.literal("local-sherpa"), modelId: text }),
  z.strictObject({
    provider: text,
    model: text.optional(),
    language: text.optional(),
    apiKeySecret: secretName,
  }),
]);

const ttsSchema = z.union([
  z.strictObject({ provider: z.literal("local-sherpa"), modelId: text }),
  z.strictObject({
    provider: text,
    model: text.optional(),
    voice: text.optional(),
    apiKeySecret: secretName,
  }),
]);

export const projectSettingsSchema = z.strictObject({
  $schema: z.string().optional(),
  version: z.literal(1),
  entryPath: z.string().min(1).max(512).optional(),
  voice: z
    .strictObject({
      stt: sttSchema,
      tts: ttsSchema,
      languageId: z
        .strictObject({
          enabled: z.boolean(),
          modelId: text,
          allowlist: z
            .array(z.string().regex(/^[a-z]{2}$/))
            .max(20)
            .optional(),
        })
        .optional(),
    })
    .optional(),
  env: z
    .record(
      z
        .string()
        .max(MAX_ENV_KEY_LENGTH)
        .regex(ENV_KEY_RE)
        .refine((k) => !RESERVED_ENV_KEYS.includes(k), {
          message: "Reserved env key",
        }),
      z.string().trim().min(1).max(MAX_ENV_VALUE_LENGTH),
    )
    .refine((r) => Object.keys(r).length <= MAX_ENV_ENTRIES, {
      message: `At most ${MAX_ENV_ENTRIES} env entries`,
    })
    .optional(),
});

export type ProjectSettings = z.infer<typeof projectSettingsSchema>;

export interface SettingsIssue {
  code: string;
  message: string;
  path?: string;
}

/** `apiKeySecret` must start with the provider id, upper-cased, `-` as `_` (rule T4). */
export function expectedSecretPrefix(provider: string): string {
  return `${provider.toUpperCase().replaceAll("-", "_")}_`;
}

export function validateSettings(
  doc: unknown,
):
  | { ok: true; settings: ProjectSettings }
  | { ok: false; issues: SettingsIssue[] } {
  const parsed = projectSettingsSchema.safeParse(doc);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((i) => ({
        code: "SCHEMA",
        message: i.message,
        path: i.path.join("."),
      })),
    };
  }
  const issues: SettingsIssue[] = [];
  const voice = parsed.data.voice;
  for (const kind of ["stt", "tts"] as const) {
    const side = voice?.[kind];
    if (side && "apiKeySecret" in side) {
      if (!side.apiKeySecret.startsWith(expectedSecretPrefix(side.provider))) {
        issues.push({
          code: "SECRET_PREFIX",
          message: `apiKeySecret must start with ${expectedSecretPrefix(side.provider)}`,
          path: `voice.${kind}.apiKeySecret`,
        });
      }
    }
  }
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, settings: parsed.data };
}

/** Names of the secrets the settings reference through `apiKeySecret`. */
export function referencedSecrets(settings: ProjectSettings): string[] {
  const out = new Set<string>();
  for (const kind of ["stt", "tts"] as const) {
    const side = settings.voice?.[kind];
    if (side && "apiKeySecret" in side) out.add(side.apiKeySecret);
  }
  return [...out].sort();
}
