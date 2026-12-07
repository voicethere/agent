import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const pkg = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
) as {
  devDependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
};

const family = ["sdk", "helpers", "signaling", "voice-catalog"].map(
  (n) => `@node-webrtc-rust/${n}`,
);
const optionalPeers = family.slice(1);

describe("nwr family dependencies", () => {
  it("pins all four devDependencies to one version", () => {
    const versions = family.map((n) => pkg.devDependencies[n]);
    expect(versions.every((v) => typeof v === "string")).toBe(true);
    expect(new Set(versions).size).toBe(1);
  });

  it("declares helpers, signaling and voice-catalog as optional peers", () => {
    for (const n of optionalPeers) {
      expect(pkg.peerDependencies[n]).toBe(">=0.23.5");
      expect(pkg.peerDependenciesMeta?.[n]?.optional).toBe(true);
    }
  });

  it("keeps sdk as a required peer", () => {
    expect(pkg.peerDependencies["@node-webrtc-rust/sdk"]).toBe(">=0.9.0");
    expect(
      pkg.peerDependenciesMeta?.["@node-webrtc-rust/sdk"]?.optional,
    ).toBeUndefined();
  });
});
