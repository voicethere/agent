import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateVoiceCatalogChoice } from "@node-webrtc-rust/voice-catalog";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MARKER_FILE, loadManifest } from "../../src/mcp/models/manager.js";
import type { ProjectSettings } from "../../src/mcp/settings/project-settings.js";
import {
  VOICE_DEPS_MESSAGE,
  VoiceDepsMissingError,
  loadVoiceStack,
  versionAtLeast,
} from "../../src/mcp/voice/load-nwr.js";
import { resolveVoiceConfig } from "../../src/mcp/voice/resolve-voice-config.js";

let dir: string;
const catalog = {
  models: loadManifest().models,
  validate: validateVoiceCatalogChoice,
};
const secrets = (m: Record<string, string> = {}) => ({
  get: (n: string) => m[n],
});

function install(id: string): string {
  const entry = catalog.models.find((m) => m.id === id)!;
  const p = join(dir, entry.bundle);
  mkdirSync(p, { recursive: true });
  writeFileSync(join(p, MARKER_FILE), "{}");
  return p;
}

const sherpa = (
  extra: Partial<NonNullable<ProjectSettings["voice"]>> = {},
): ProjectSettings => ({
  version: 1,
  voice: {
    stt: { provider: "local-sherpa", modelId: "stt-en" },
    tts: { provider: "local-sherpa", modelId: "tts-de" },
    ...extra,
  },
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "vt-voice-cfg-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("resolveVoiceConfig", () => {
  it("maps installed sherpa bundles to modelPath, language and speaker", () => {
    const stt = install("stt-en");
    const tts = install("tts-de");
    const lid = install("whisper-tiny-lid");
    const r = resolveVoiceConfig(
      sherpa({
        languageId: {
          enabled: true,
          modelId: "whisper-tiny-lid",
          allowlist: ["en", "de"],
        },
      }),
      secrets(),
      dir,
      catalog,
    );
    expect(r.missing).toEqual({ models: [], secrets: [] });
    expect(r.config).toEqual({
      stt: { provider: "local-sherpa", modelPath: stt, language: "en" },
      tts: { provider: "local-sherpa", modelPath: tts, voice: "0" },
      languageId: { enabled: true, modelPath: lid, allowlist: ["en", "de"] },
    });
  });

  it("lists a bundle that is not installed in missing.models", () => {
    install("stt-en");
    const r = resolveVoiceConfig(sherpa(), secrets(), dir, catalog);
    expect(r.missing.models).toEqual(["tts-de"]);
  });

  it("rejects an unknown or wrong-kind model id", () => {
    expect(() =>
      resolveVoiceConfig(
        {
          version: 1,
          voice: {
            stt: { provider: "local-sherpa", modelId: "en" },
            tts: { provider: "local-sherpa", modelId: "tts-en" },
          },
        },
        secrets(),
        dir,
        catalog,
      ),
    ).toThrow(expect.objectContaining({ code: "MODEL_UNKNOWN" }));
    expect(() =>
      resolveVoiceConfig(
        {
          version: 1,
          voice: {
            stt: { provider: "local-sherpa", modelId: "tts-en" },
            tts: { provider: "local-sherpa", modelId: "tts-en" },
          },
        },
        secrets(),
        dir,
        catalog,
      ),
    ).toThrow(expect.objectContaining({ code: "MODEL_UNKNOWN" }));
  });

  it("rejects a deepgram model outside the catalog allowlist", () => {
    install("tts-de");
    expect(() =>
      resolveVoiceConfig(
        sherpa({
          stt: {
            provider: "deepgram",
            model: "not-a-model",
            apiKeySecret: "DEEPGRAM_API_KEY",
          },
        }),
        secrets({ DEEPGRAM_API_KEY: "k" }),
        dir,
        catalog,
      ),
    ).toThrow(expect.objectContaining({ code: "INVALID" }));
  });

  it("builds a vendor config with the key from the secrets store, or lists the missing secret", () => {
    install("tts-de");
    const model = "nova-3";
    expect(
      validateVoiceCatalogChoice("deepgram", "sttModel", model),
    ).toBeNull();
    const settings = sherpa({
      stt: {
        provider: "deepgram",
        model,
        language: "en",
        apiKeySecret: "DEEPGRAM_API_KEY",
      },
    });
    const ok = resolveVoiceConfig(
      settings,
      secrets({ DEEPGRAM_API_KEY: "k1" }),
      dir,
      catalog,
    );
    expect(ok.config.stt).toEqual({
      provider: "deepgram",
      model,
      language: "en",
      apiKey: "k1",
    });
    const missing = resolveVoiceConfig(settings, secrets(), dir, catalog);
    expect(missing.missing.secrets).toEqual(["DEEPGRAM_API_KEY"]);
    expect(missing.config.stt).not.toHaveProperty("apiKey");
  });

  it.each(["cluster-sherpa", "mock", "azure", "aws"])(
    "rejects the %s provider",
    (provider) => {
      install("tts-de");
      expect(() =>
        resolveVoiceConfig(
          sherpa({
            stt: {
              provider,
              apiKeySecret: `${provider.toUpperCase().replace("-", "_")}_KEY`,
            },
          }),
          secrets(),
          dir,
          catalog,
        ),
      ).toThrow(expect.objectContaining({ code: "INVALID" }));
    },
  );
});

describe("loadVoiceStack", () => {
  it("loads the installed 0.23.5 stack", async () => {
    const s = await loadVoiceStack(dir);
    expect(s.sdkVersion).toBe("0.23.5");
    expect(typeof s.helpers.SessionPod).toBe("function");
    expect(typeof s.signaling.SignalingServer).toBe("function");
    expect(typeof s.catalog.validateVoiceCatalogChoice).toBe("function");
  });

  it("names every package that fails to load", async () => {
    const err = await loadVoiceStack(dir, async (u) => {
      if (u.includes("signaling")) throw new Error("nope");
      return {};
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(VoiceDepsMissingError);
    expect((err as VoiceDepsMissingError).code).toBe("VOICE_DEPS_MISSING");
    expect((err as VoiceDepsMissingError).missing.packages).toEqual([
      "@node-webrtc-rust/signaling",
    ]);
    expect((err as Error).message).toBe(VOICE_DEPS_MESSAGE);
  });

  it("compares versions against the 0.23.5 floor", () => {
    expect(versionAtLeast("0.23.5", "0.23.5")).toBe(true);
    expect(versionAtLeast("0.24.0", "0.23.5")).toBe(true);
    expect(versionAtLeast("0.23.4", "0.23.5")).toBe(false);
    expect(versionAtLeast("0.23.5-rc.1", "0.23.5")).toBe(false);
  });
});
