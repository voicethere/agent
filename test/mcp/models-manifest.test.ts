import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadManifest } from "../../src/mcp/models/manager.js";

interface Catalog {
  releaseBase: string;
  models: Array<{ id: string; bundle: string; speakerId?: string }>;
}
const read = (name: string): Catalog =>
  JSON.parse(
    readFileSync(new URL(`../../scripts/${name}`, import.meta.url), "utf8"),
  ) as Catalog;

describe("model manifest", () => {
  const manifest = loadManifest();

  it("pins every entry with a checksum, a size and an allowlisted https host", () => {
    expect(manifest.version).toBe(1);
    expect(manifest.allowedHosts.length).toBeGreaterThan(0);
    const ids = new Set<string>();
    for (const m of manifest.models) {
      expect(m.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(m.sha256).not.toMatch(/^0+$/);
      expect(m.sizeBytes).toBeGreaterThan(1);
      const u = new URL(m.url);
      expect(u.protocol).toBe("https:");
      expect(manifest.allowedHosts).toContain(u.hostname);
      expect(ids.has(m.id)).toBe(false);
      ids.add(m.id);
    }
  });

  it("only allows GitHub hosts", () => {
    for (const h of manifest.allowedHosts) {
      expect(h === "github.com" || h.endsWith(".githubusercontent.com")).toBe(
        true,
      );
    }
  });

  it("STT and TTS entries match the shipped sherpa catalogs", () => {
    for (const [kind, file] of [
      ["stt", "sherpa-stt-catalog.json"],
      ["tts", "sherpa-tts-catalog.json"],
    ] as const) {
      const cat = read(file);
      const entries = manifest.models.filter((m) => m.kind === kind);
      expect(entries.map((m) => m.id).sort()).toEqual(
        ["de", "en", "es", "fr"].map((l) => `${kind}-${l}`),
      );
      for (const m of entries) {
        expect(m.id).toBe(`${kind}-${m.catalogId}`);
        const c = cat.models.find((x) => x.id === m.catalogId);
        expect(c).toBeDefined();
        expect(m.bundle).toBe(c?.bundle);
        expect(m.url).toBe(`${cat.releaseBase}/${c?.bundle}.tar.bz2`);
        expect(m.speakerId).toBe(c?.speakerId);
      }
    }
  });

  it("has the whisper tiny language-id model", () => {
    const lid = manifest.models.filter((m) => m.kind === "lid");
    expect(lid.map((m) => m.id)).toEqual(["whisper-tiny-lid"]);
    expect(lid[0]?.bundle).toBe("sherpa-onnx-whisper-tiny");
  });
});
