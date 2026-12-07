import {
  mkdirSync,
  readdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { McpToolError } from "../../src/mcp/errors.js";
import { isCanonicalPathDenied } from "../../src/mcp/path-policy.js";
import { createWorkspace } from "../../src/mcp/workspace.js";

let root: string;
let outside: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vt-ws-"));
  outside = mkdtempSync(join(tmpdir(), "vt-out-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    if (err instanceof McpToolError) return err.code;
    throw err;
  }
  return "none";
}

describe("workspace", () => {
  it("round-trips a write and a read", () => {
    const ws = createWorkspace(root);
    const rev = ws.write("src/a.txt", "hello", ws.revision());
    const read = ws.read("src/a.txt");
    expect(read.content).toBe("hello");
    expect(read.revision).toBe(rev);
  });

  it("denies traversal, secrets, dotenv and local files", () => {
    const ws = createWorkspace(root);
    const rev = ws.revision();
    for (const p of [
      "../a",
      "a/../../b",
      "/etc/passwd",
      ".voicethere/secrets.env",
      ".git/config",
      ".env",
      ".env.production",
      "x.local.json",
      "node_modules/x/index.js",
    ]) {
      expect(
        codeOf(() => ws.read(p)),
        p,
      ).toBe("PATH_DENIED");
      expect(
        codeOf(() => ws.write(p, "x", rev)),
        p,
      ).toBe("PATH_DENIED");
    }
  });

  it("denies a symlink that points outside the project", () => {
    writeFileSync(join(outside, "secret.txt"), "top secret");
    symlinkSync(join(outside, "secret.txt"), join(root, "link.txt"));
    symlinkSync(outside, join(root, "linkdir"));
    const ws = createWorkspace(root);
    expect(codeOf(() => ws.read("link.txt"))).toBe("PATH_DENIED");
    expect(codeOf(() => ws.read("linkdir/secret.txt"))).toBe("PATH_DENIED");
    expect(codeOf(() => ws.write("linkdir/new.txt", "x", ws.revision()))).toBe(
      "PATH_DENIED",
    );
    expect(ws.list().map((f) => f.path)).toEqual([]);
  });

  it("rejects a file of 1 MiB + 1 byte", () => {
    const ws = createWorkspace(root);
    const big = "a".repeat(1024 * 1024 + 1);
    expect(codeOf(() => ws.write("big.txt", big, ws.revision()))).toBe(
      "FILE_TOO_LARGE",
    );
    const ok = "a".repeat(1024 * 1024);
    expect(codeOf(() => ws.write("ok.txt", ok, ws.revision()))).toBe("none");
  });

  it("rejects 2001 files", () => {
    for (let i = 0; i < 2001; i += 1) {
      writeFileSync(join(root, `f${i}.txt`), "x");
    }
    const ws = createWorkspace(root);
    expect(codeOf(() => ws.list())).toBe("WORKSPACE_TOO_LARGE");
  });

  it("bumps the revision on an external edit", () => {
    const ws = createWorkspace(root);
    const rev = ws.write("a.txt", "one", ws.revision());
    expect(ws.read("a.txt").revision).toBe(rev);
    writeFileSync(join(root, "a.txt"), "two!");
    expect(ws.read("a.txt").revision).toBe(rev + 1);
  });

  it("answers CONFLICT for a stale revision and leaves the file unchanged", () => {
    const ws = createWorkspace(root);
    const rev = ws.write("a.txt", "one", ws.revision());
    writeFileSync(join(root, "a.txt"), "edited elsewhere");
    expect(codeOf(() => ws.write("a.txt", "mine", rev))).toBe("CONFLICT");
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("edited elsewhere");
    expect(codeOf(() => ws.remove("a.txt", rev))).toBe("CONFLICT");
    expect(ws.list().map((f) => f.path)).toEqual(["a.txt"]);
  });

  it("leaves no temp files behind, even after a conflict, and hides dist/", () => {
    mkdirSync(join(root, "dist"));
    writeFileSync(join(root, "dist", "x.js"), "x");
    const ws = createWorkspace(root);
    const tmpLeft = (): string[] =>
      readdirSync(root, { recursive: true })
        .map(String)
        .filter((p) => p.split(/[\\/]/).some((s) => s.startsWith(".vt-tmp-")));
    const rev = ws.write("sub/a.txt", "a", ws.revision());
    expect(ws.list().map((f) => f.path)).toEqual(["sub/a.txt"]);
    expect(tmpLeft()).toEqual([]);
    writeFileSync(join(root, "sub", "a.txt"), "external edit");
    expect(codeOf(() => ws.write("sub/a.txt", "x", rev))).toBe("CONFLICT");
    expect(tmpLeft()).toEqual([]);
  });

  it("denies deny-listed segments in any letter case", () => {
    const canary = "canary-value-123";
    mkdirSync(join(root, ".voicethere"));
    writeFileSync(join(root, ".voicethere", "secrets.env"), `K=${canary}`);
    const ws = createWorkspace(root);
    const rev = ws.revision();
    const paths = [
      ".VOICETHERE/secrets.env",
      ".Env",
      ".ENV.production",
      ".GIT/config",
      "Node_Modules/x/index.js",
      "X.LOCAL.json",
      "DIST/x.js",
    ];
    const messages: string[] = [];
    const code = (fn: () => unknown): string => {
      try {
        fn();
      } catch (err) {
        messages.push(String((err as Error).message));
        return (err as McpToolError).code;
      }
      return "none";
    };
    for (const p of paths) {
      expect(
        code(() => ws.read(p)),
        p,
      ).toBe("PATH_DENIED");
      expect(
        code(() => ws.write(p, "x", rev)),
        p,
      ).toBe("PATH_DENIED");
      expect(
        code(() => ws.remove(p, rev)),
        p,
      ).toBe("PATH_DENIED");
    }
    const base = { expectedRevision: rev, entryPath: "a.txt", files: [] };
    expect(
      code(() =>
        ws.apply({
          ...base,
          files: [{ path: "a.txt", content: "x" }],
          deletePaths: [".Env"],
        }),
      ),
    ).toBe("PATH_DENIED");
    expect(
      code(() =>
        ws.apply({
          ...base,
          entryPath: ".GIT/config",
          files: [{ path: "a.txt", content: "x" }],
          deletePaths: [],
        }),
      ),
    ).toBe("PATH_DENIED");
    expect(ws.list()).toEqual([]);
    expect(messages.join("\n")).not.toContain(canary);
  });

  it("denies deny-listed segments under Unicode case folding", () => {
    mkdirSync(join(root, "node_modules"));
    mkdirSync(join(root, "dist"));
    writeFileSync(join(root, "node_modules", "x.js"), "dep");
    writeFileSync(join(root, "dist", "x.js"), "built");
    const ws = createWorkspace(root);
    const rev = ws.revision();
    for (const p of [
      "node_moduleſ/x.js",
      "diſt/x.js",
      "diﬆ/x.js",
      "diﬅ/x.js",
      ".ﬆ/../.env",
    ]) {
      expect(
        codeOf(() => ws.read(p)),
        p,
      ).toBe("PATH_DENIED");
      expect(
        codeOf(() => ws.write(p, "x", rev)),
        p,
      ).toBe("PATH_DENIED");
      expect(
        codeOf(() => ws.remove(p, rev)),
        p,
      ).toBe("PATH_DENIED");
    }
    expect(readFileSync(join(root, "node_modules", "x.js"), "utf8")).toBe(
      "dep",
    );
    expect(readFileSync(join(root, "dist", "x.js"), "utf8")).toBe("built");
  });

  it("denies by the on-disk spelling, independent of the lexical check", () => {
    const canon = "/proj";
    expect(isCanonicalPathDenied(canon, "/proj/node_modules/x.js")).toBe(true);
    expect(isCanonicalPathDenied(canon, "/proj/DIST/x.js")).toBe(true);
    expect(isCanonicalPathDenied(canon, "/proj/.voicethere/secrets.env")).toBe(
      true,
    );
    expect(isCanonicalPathDenied(canon, "/proj/src/a.ts")).toBe(false);
    expect(isCanonicalPathDenied(canon, "/proj")).toBe(false);
    expect(isCanonicalPathDenied(canon, "/other/a.ts")).toBe(true);
  });

  it("apply with a missing deletePath is NOT_FOUND and changes nothing", () => {
    writeFileSync(join(root, "a.txt"), "keep");
    const ws = createWorkspace(root);
    expect(
      codeOf(() =>
        ws.apply({
          expectedRevision: ws.revision(),
          entryPath: "n.txt",
          files: [{ path: "n.txt", content: "new" }],
          deletePaths: ["a.txt", "missing.txt"],
        }),
      ),
    ).toBe("NOT_FOUND");
    expect(ws.list().map((f) => f.path)).toEqual(["a.txt"]);
  });

  it("apply with a directory in deletePaths changes nothing", () => {
    writeFileSync(join(root, "a.txt"), "keep");
    mkdirSync(join(root, "somedir"));
    writeFileSync(join(root, "somedir", "f.txt"), "x");
    const ws = createWorkspace(root);
    expect(
      codeOf(() =>
        ws.apply({
          expectedRevision: ws.revision(),
          entryPath: "n.txt",
          files: [{ path: "n.txt", content: "new" }],
          deletePaths: ["a.txt", "somedir"],
        }),
      ),
    ).toBe("INVALID");
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("keep");
    expect(ws.list().map((f) => f.path)).toEqual(["a.txt", "somedir/f.txt"]);
  });

  it("computes the revision once for an export of 300 files", () => {
    for (let i = 0; i < 300; i += 1)
      writeFileSync(join(root, `f${i}.txt`), "x");
    const ws = createWorkspace(root);
    const before = ws.stats.revisionComputations;
    expect(ws.exportAll().files).toHaveLength(300);
    expect(ws.stats.revisionComputations - before).toBe(1);
  });

  it("apply validates every path before the first write and records the link", () => {
    const ws = createWorkspace(root);
    const rev = ws.revision();
    expect(
      codeOf(() =>
        ws.apply({
          expectedRevision: rev,
          entryPath: "agent.ts",
          files: [
            { path: "agent.ts", content: "x" },
            { path: "../evil", content: "x" },
          ],
          deletePaths: [],
        }),
      ),
    ).toBe("PATH_DENIED");
    expect(ws.list()).toEqual([]);
    const projectId = "11111111-1111-4111-8111-111111111111";
    const next = ws.apply({
      expectedRevision: rev,
      entryPath: "agent.ts",
      files: [{ path: "agent.ts", content: "x" }],
      deletePaths: [],
      link: { projectId, cloudRevision: 3 },
    });
    expect(next).toBe(rev + 1);
    expect(ws.readLink()).toEqual({ projectId, cloudRevision: 3 });
    expect(ws.list().map((f) => f.path)).toEqual(["agent.ts"]);
  });
});
