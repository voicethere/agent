import { readdirSync, readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  FLOW_SCHEMA_VERSION,
  migrateFlow,
  validateFlow,
} from "../../src/flow/core/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const templatesDir = join(here, "..", "..", "templates");

const flowFiles = readdirSync(templatesDir)
  .map((id) => join(templatesDir, id, "voicethere.flow.json"))
  .filter((p) => existsSync(p));

describe("shipped template flow documents", () => {
  it("finds the shipped flow templates", () => {
    expect(flowFiles.length).toBeGreaterThanOrEqual(2);
  });

  for (const file of flowFiles) {
    const name = file.slice(templatesDir.length + 1);
    it(`${name} is at the current flow schema and passes the validator`, () => {
      const doc = JSON.parse(readFileSync(file, "utf8")) as {
        version: unknown;
      };
      expect(doc.version).toBe(FLOW_SCHEMA_VERSION);
      const r = migrateFlow(doc);
      expect(r.migrated).toBe(false);
      expect(r.doc).toBe(doc);
      const v = validateFlow(doc);
      expect(v.errors).toEqual([]);
    });
  }
});
