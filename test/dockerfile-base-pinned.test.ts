import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

/** A floating `node:<major>-alpine` base moves to the next Alpine release without a change here. */
export function unpinnedNodeAlpineBases(source: string): string[] {
  const bad: string[] = [];
  for (const raw of source.split(/\r?\n/)) {
    const from = /^FROM\s+(\S+)/i.exec(raw.trim());
    if (!from) continue;
    const image = from[1];
    if (!/^node:[^\s]*-alpine/.test(image)) continue;
    if (!/^node:\d+(\.\d+){0,2}-alpine\d+\.\d+$/.test(image)) bad.push(image);
  }
  return bad;
}

const dockerfiles = ["services/mcp-example/Dockerfile"];

describe("Dockerfile node base images are pinned to an Alpine release", () => {
  it("flags a floating node-alpine tag", () => {
    expect(unpinnedNodeAlpineBases("FROM node:22-alpine AS deps")).toEqual([
      "node:22-alpine",
    ]);
    expect(unpinnedNodeAlpineBases("FROM node:22-alpine3.25 AS deps")).toEqual(
      [],
    );
  });

  for (const file of dockerfiles) {
    it(`${file} pins every node-alpine FROM`, () => {
      const source = readFileSync(join(repoRoot, file), "utf8");
      expect(unpinnedNodeAlpineBases(source)).toEqual([]);
    });
  }
});
