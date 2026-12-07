import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  mkdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { downloadVerified } from "../../src/mcp/models/download.js";
import type { ManifestEntry } from "../../src/mcp/models/download.js";
import { extractBundle } from "../../src/mcp/models/extract.js";
import { checkListing } from "../../src/mcp/models/extract.js";
import { createModelManager } from "../../src/mcp/models/manager.js";
import type { Manifest } from "../../src/mcp/models/manager.js";
import type { McpContext } from "../../src/mcp/context.js";
import { createVoiceThereMcpServer } from "../../src/mcp/server.js";
import { createWorkspace } from "../../src/mcp/workspace.js";

const BUNDLE = "test-bundle";
let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "vt-models-"));
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

/** One ustar entry. type: "0" file, "5" dir, "1" hardlink, "2" symlink, "3" char device. */
function tarEntry(name: string, type: string, content = "", link = ""): Buffer {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100, "utf8");
  h.write(type === "5" ? "0000755\0" : "0000644\0", 100);
  h.write("0000000\0", 108);
  h.write("0000000\0", 116);
  h.write(`${content.length.toString(8).padStart(11, "0")}\0`, 124);
  h.write("00000000000\0", 136);
  h.write("        ", 148);
  h.write(type, 156);
  h.write(link, 157, 100, "utf8");
  h.write("ustar\0" + "00", 257);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  const body = Buffer.alloc(Math.ceil(content.length / 512) * 512);
  body.write(content);
  return Buffer.concat([h, body]);
}

function makeArchive(
  entries: Array<[string, string, string?, string?]>,
  file = join(tmp, "a.tar.bz2"),
): string {
  const raw = Buffer.concat([
    ...entries.map(([n, t, c, l]) => tarEntry(n, t, c, l)),
    Buffer.alloc(1024),
  ]);
  const tarFile = join(tmp, "a.tar");
  writeFileSync(tarFile, raw);
  execFileSync("bzip2", ["-kf", tarFile]);
  rmSync(tarFile);
  const out = `${tarFile}.bz2`;
  if (out !== file) execFileSync("mv", [out, file]);
  return file;
}

const GOOD: Array<[string, string, string?, string?]> = [
  [`${BUNDLE}/`, "5"],
  [`${BUNDLE}/model.onnx`, "0", "weights"],
  [`${BUNDLE}/tokens.txt`, "0", "a 1\n"],
];

describe("safe extract", () => {
  async function tryExtract(entries: typeof GOOD) {
    const archive = makeArchive(entries);
    const modelsDir = join(tmp, "models");
    execFileSync("mkdir", ["-p", modelsDir]);
    const run = extractBundle(archive, BUNDLE, join(tmp, "x"), modelsDir);
    return { run, modelsDir };
  }

  it("extracts a good archive into the models dir", async () => {
    const { run, modelsDir } = await tryExtract(GOOD);
    await run;
    expect(readFileSync(join(modelsDir, BUNDLE, "model.onnx"), "utf8")).toBe(
      "weights",
    );
  });

  for (const [label, entries] of [
    ["a .. entry", [...GOOD, [`${BUNDLE}/../evil`, "0", "x"]]],
    ["an absolute path", [...GOOD, ["/tmp/vt-evil", "0", "x"]]],
    ["an entry outside the bundle", [...GOOD, ["other/file", "0", "x"]]],
    ["a symlink", [...GOOD, [`${BUNDLE}/link`, "2", "", "/etc/passwd"]]],
    [
      "a hardlink",
      [...GOOD, [`${BUNDLE}/hard`, "1", "", `${BUNDLE}/model.onnx`]],
    ],
    ["a device file", [...GOOD, [`${BUNDLE}/dev`, "3"]]],
  ] as Array<[string, typeof GOOD]>) {
    it(`rejects ${label} with ARCHIVE_UNSAFE and extracts nothing`, async () => {
      const { run, modelsDir } = await tryExtract(entries);
      await expect(run).rejects.toMatchObject({
        code: "DOWNLOAD_FAILED",
        reason: "ARCHIVE_UNSAFE",
      });
      expect(readdirSync(modelsDir)).toEqual([]);
      expect(existsSync(join(tmp, "x"))).toBe(false);
      expect(existsSync("/tmp/vt-evil")).toBe(false);
    });
  }

  it("rejects too many entries and an oversized expansion", () => {
    const many = Array.from({ length: 2001 }, (_, i) => `${BUNDLE}/f${i}`);
    expect(() =>
      checkListing(
        BUNDLE,
        many,
        many.map((n) => `-rw-r--r--  0 u g 1 Jan  1 00:00 ${n}`),
      ),
    ).toThrow(/entry count/);
    expect(() =>
      checkListing(
        BUNDLE,
        [`${BUNDLE}/big`],
        [`-rw-r--r--  0 u g 99999999999 Jan  1 00:00 ${BUNDLE}/big`],
      ),
    ).toThrow(/size cap/);
  });
});

/** Runs `fn` with a PATH whose first entry holds a `tar` shim that prints `stderr` and fails. */
async function withTarShim<T>(
  stderr: string,
  fn: () => Promise<T>,
): Promise<T> {
  const bin = mkdtempSync(join(tmpdir(), "vt-tar-shim-"));
  writeFileSync(
    join(bin, "tar"),
    `#!/bin/sh\ncat >&2 <<'EOF_SHIM'\n${stderr}\nEOF_SHIM\nexit 2\n`,
  );
  chmodSync(join(bin, "tar"), 0o755);
  const saved = process.env.PATH;
  process.env.PATH = `${bin}:${saved ?? ""}`;
  try {
    return await fn();
  } finally {
    process.env.PATH = saved;
    rmSync(bin, { recursive: true, force: true });
  }
}

describe("extract without bzip2", () => {
  const run = () => {
    const modelsDir = join(tmp, "models");
    execFileSync("mkdir", ["-p", modelsDir]);
    return extractBundle(
      join(tmp, "any.tar.bz2"),
      BUNDLE,
      join(tmp, "x"),
      modelsDir,
    );
  };

  it("names BZIP2_MISSING for the GNU tar message", async () => {
    await withTarShim(
      "tar (child): bzip2: Cannot exec: No such file or directory\ntar: Child returned status 2",
      async () => {
        await expect(run()).rejects.toMatchObject({
          code: "DOWNLOAD_FAILED",
          reason: "BZIP2_MISSING",
          message:
            "BZIP2_MISSING: bzip2 is not installed; install it (e.g. apt-get install bzip2) and retry",
        });
      },
    );
  });

  it("names BZIP2_MISSING for the busybox wording", async () => {
    await withTarShim(
      "tar: can't execute 'bzip2': No such file or directory",
      async () => {
        await expect(run()).rejects.toMatchObject({ reason: "BZIP2_MISSING" });
      },
    );
    await withTarShim("sh: bzip2: not found", async () => {
      await expect(run()).rejects.toMatchObject({ reason: "BZIP2_MISSING" });
    });
  });

  it("keeps ARCHIVE_UNREADABLE for any other tar error and logs the stderr", async () => {
    await withTarShim(
      "tar: This does not look like a tar archive",
      async () => {
        const err = await run().catch((e: unknown) => e);
        expect(err).toMatchObject({
          reason: "ARCHIVE_UNREADABLE",
          message: "ARCHIVE_UNREADABLE: the archive could not be read",
          detail: "tar: This does not look like a tar archive",
        });
      },
    );
  });
});

describe("downloadVerified and the manager", () => {
  let server: Server;
  let port: number;
  let payload: Buffer;
  let entry: ManifestEntry;
  const hosts = ["models.test"];

  beforeEach(async () => {
    payload = readFileSync(makeArchive(GOOD));
    entry = {
      id: "t",
      kind: "stt",
      language: "en",
      label: "t",
      bundle: BUNDLE,
      url: "https://models.test/a.tar.bz2",
      sha256: createHash("sha256").update(payload).digest("hex"),
      sizeBytes: payload.length,
    };
    server = createServer((req, res) => {
      if (req.url === "/a.tar.bz2") {
        res.writeHead(200).end(payload);
      } else if (req.url === "/bad.tar.bz2") {
        res
          .writeHead(200)
          .end(Buffer.concat([payload.subarray(1), Buffer.from([0])]));
      } else if (req.url === "/redirect") {
        res
          .writeHead(302, { location: "https://evil.example/a.tar.bz2" })
          .end();
      } else {
        res.writeHead(404).end();
      }
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
  });
  afterEach(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  /** Sends https://models.test/<path> to the local server; redirects stay manual. */
  const toLocal: typeof fetch = (input, init) => {
    const u = new URL(String(input));
    if (u.hostname !== "models.test")
      throw new Error(`unexpected fetch to ${u.hostname}`);
    return fetch(`http://127.0.0.1:${port}${u.pathname}`, init);
  };
  const run = (e: ManifestEntry, dest: string, signal?: AbortSignal) =>
    downloadVerified(e, dest, () => {}, signal, {
      allowedHosts: hosts,
      fetch: toLocal,
    });

  it("keeps a file whose checksum matches", async () => {
    const dest = join(tmp, "ok.tar.bz2");
    await run(entry, dest);
    expect(readFileSync(dest).equals(payload)).toBe(true);
    expect(existsSync(`${dest}.part`)).toBe(false);
  });

  it("rejects wrong bytes with CHECKSUM_MISMATCH and leaves no .part", async () => {
    const dest = join(tmp, "bad.tar.bz2");
    await expect(
      run({ ...entry, url: "https://models.test/bad.tar.bz2" }, dest),
    ).rejects.toMatchObject({
      code: "CHECKSUM_MISMATCH",
    });
    expect(existsSync(dest)).toBe(false);
    expect(existsSync(`${dest}.part`)).toBe(false);
  });

  it("rejects a body larger than the pinned size", async () => {
    const dest = join(tmp, "big.tar.bz2");
    await expect(run({ ...entry, sizeBytes: 10 }, dest)).rejects.toMatchObject({
      reason: "TOO_LARGE",
    });
    expect(existsSync(`${dest}.part`)).toBe(false);
  });

  it("rejects a redirect to a host that is not in the list with HOST_DENIED", async () => {
    const dest = join(tmp, "r.tar.bz2");
    await expect(
      run({ ...entry, url: "https://models.test/redirect" }, dest),
    ).rejects.toMatchObject({
      code: "DOWNLOAD_FAILED",
      reason: "HOST_DENIED",
    });
    expect(readdirSync(tmp).filter((f) => f.startsWith("r.tar"))).toEqual([]);
  });

  it("rejects a non-https manifest url", async () => {
    await expect(
      run(
        { ...entry, url: "http://models.test/a.tar.bz2" },
        join(tmp, "h.tar.bz2"),
      ),
    ).rejects.toMatchObject({ reason: "HOST_DENIED" });
  });

  it("fails a stalled body after the stall bound and removes the .part", async () => {
    vi.useFakeTimers();
    try {
      const dest = join(tmp, "stall.tar.bz2");
      const stalled: typeof fetch = () =>
        Promise.resolve(
          new Response(
            new ReadableStream<Uint8Array>({
              start(c) {
                c.enqueue(new Uint8Array([1, 2, 3]));
              },
              pull: () => new Promise(() => {}),
            }),
            { status: 200 },
          ),
        );
      const p = downloadVerified(entry, dest, () => {}, undefined, {
        allowedHosts: hosts,
        fetch: stalled,
        stallTimeoutMs: 60_000,
      });
      const assertion = expect(p).rejects.toMatchObject({ reason: "STALLED" });
      await vi.advanceTimersByTimeAsync(60_001);
      await assertion;
      expect(existsSync(`${dest}.part`)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails when no headers arrive within the connect bound", async () => {
    vi.useFakeTimers();
    try {
      const hang: typeof fetch = (_u, init) =>
        new Promise((_res, rej) => {
          init?.signal?.addEventListener("abort", () =>
            rej(new Error("aborted")),
          );
        });
      const p = downloadVerified(
        entry,
        join(tmp, "c.tar.bz2"),
        () => {},
        undefined,
        {
          allowedHosts: hosts,
          fetch: hang,
          connectTimeoutMs: 30_000,
        },
      );
      const assertion = expect(p).rejects.toMatchObject({
        reason: "CONNECT_TIMEOUT",
      });
      await vi.advanceTimersByTimeAsync(30_001);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it("a cancelled download leaves no partial file", async () => {
    const dest = join(tmp, "cancel.tar.bz2");
    const ctl = new AbortController();
    const slow: typeof fetch = () =>
      Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(new Uint8Array([1, 2, 3]));
            },
            pull: () => new Promise(() => {}),
          }),
          { status: 200 },
        ),
      );
    const p = downloadVerified(entry, dest, () => ctl.abort(), ctl.signal, {
      allowedHosts: hosts,
      fetch: slow,
    });
    await expect(p).rejects.toMatchObject({ reason: "CANCELLED" });
    expect(existsSync(`${dest}.part`)).toBe(false);
    expect(existsSync(dest)).toBe(false);
  });

  function manager(e: ManifestEntry) {
    const manifest: Manifest = { version: 1, allowedHosts: hosts, models: [e] };
    const modelsDir = join(tmp, "m");
    execFileSync("mkdir", ["-p", modelsDir]);
    return createModelManager({
      modelsDir,
      manifest,
      download: { fetch: toLocal },
    });
  }

  it("downloads, verifies, extracts and marks a model installed", async () => {
    const m = manager(entry);
    expect(m.list()[0]?.installed).toBe(false);
    const job = m.start("t");
    await m.idle();
    expect(m.status(job)).toMatchObject({
      state: "done",
      bytes: payload.length,
    });
    expect(m.list()[0]?.installed).toBe(true);
    expect(readdirSync(m.modelsDir)).toEqual([BUNDLE]);
    const marker = JSON.parse(
      readFileSync(join(m.modelsDir, BUNDLE, ".voicethere-model.json"), "utf8"),
    );
    expect(marker).toEqual({ id: "t", sha256: entry.sha256 });
  });

  it("an extract failure logs tar's stderr on the model job failed line", async () => {
    const logs: string[] = [];
    const manifest: Manifest = {
      version: 1,
      allowedHosts: hosts,
      models: [entry],
    };
    const modelsDir = join(tmp, "m");
    execFileSync("mkdir", ["-p", modelsDir]);
    const m = createModelManager({
      modelsDir,
      manifest,
      download: { fetch: toLocal },
      log: (l) => logs.push(l),
    });
    await withTarShim(
      "tar (child): bzip2: Cannot exec: No such file or directory",
      async () => {
        const job = m.start("t");
        await m.idle();
        expect(m.status(job)).toMatchObject({
          state: "failed",
          error: {
            code: "DOWNLOAD_FAILED",
            message:
              "BZIP2_MISSING: bzip2 is not installed; install it (e.g. apt-get install bzip2) and retry",
          },
        });
      },
    );
    expect(logs).toContain(
      "model job failed: BZIP2_MISSING: bzip2 is not installed; install it (e.g. apt-get install bzip2) and retry; tar stderr: tar (child): bzip2: Cannot exec: No such file or directory",
    );
  });

  it("a failed job reports the error and leaves nothing in the models dir", async () => {
    const m = manager({ ...entry, url: "https://models.test/bad.tar.bz2" });
    const job = m.start("t");
    await m.idle();
    expect(m.status(job)).toMatchObject({
      state: "failed",
      error: { code: "CHECKSUM_MISMATCH" },
    });
    expect(readdirSync(m.modelsDir)).toEqual([]);
  });

  it("models_download picks the tts entry when stt and tts share a language", async () => {
    const other = join(tmp, "b.tar.bz2");
    const bundleB = "bundle-b";
    makeArchive(
      [
        [`${bundleB}/`, "5"],
        [`${bundleB}/m.onnx`, "0", "b"],
      ],
      other,
    );
    const bytesB = readFileSync(other);
    const sttA: ManifestEntry = { ...entry, id: "stt-en", catalogId: "en" };
    const ttsB: ManifestEntry = {
      ...entry,
      id: "tts-en",
      catalogId: "en",
      kind: "tts",
      bundle: bundleB,
      url: "https://models.test/b.tar.bz2",
      sha256: createHash("sha256").update(bytesB).digest("hex"),
      sizeBytes: bytesB.length,
    };
    const oldHandler = server.listeners("request")[0] as (
      ...a: unknown[]
    ) => void;
    server.removeAllListeners("request");
    server.on("request", (req, res) => {
      if (req.url === "/b.tar.bz2") res.writeHead(200).end(bytesB);
      else oldHandler(req, res);
    });
    const modelsDir = join(tmp, "m2");
    mkdirSync(modelsDir, { recursive: true });
    const m = createModelManager({
      modelsDir,
      manifest: { version: 1, allowedHosts: hosts, models: [sttA, ttsB] },
      download: { fetch: toLocal },
    });
    const job = m.start("tts-en");
    await m.idle();
    expect(m.status(job).state).toBe("done");
    expect(readdirSync(modelsDir)).toEqual([bundleB]);
  });

  it("a write error fails with DOWNLOAD_FAILED WRITE_FAILED and does not crash", async () => {
    if (process.getuid?.() === 0) return;
    const ro = join(tmp, "ro");
    mkdirSync(ro);
    chmodSync(ro, 0o500);
    try {
      await expect(run(entry, join(ro, "x.tar.bz2"))).rejects.toMatchObject({
        code: "DOWNLOAD_FAILED",
        reason: "WRITE_FAILED",
      });
    } finally {
      chmodSync(ro, 0o700);
    }
  });

  it("a new manager removes stale work dirs only", () => {
    const modelsDir = join(tmp, "m3");
    mkdirSync(join(modelsDir, ".work-old"), { recursive: true });
    mkdirSync(join(modelsDir, ".work-new"), { recursive: true });
    const f = join(modelsDir, ".work-old", "a.part");
    writeFileSync(f, "x");
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    utimesSync(f, old, old);
    utimesSync(join(modelsDir, ".work-old"), old, old);
    createModelManager({
      modelsDir,
      manifest: { version: 1, allowedHosts: hosts, models: [entry] },
    });
    expect(existsSync(join(modelsDir, ".work-old"))).toBe(false);
    expect(existsSync(join(modelsDir, ".work-new"))).toBe(true);
  });

  it("an unknown id is MODEL_UNKNOWN and an unknown job is NOT_FOUND", () => {
    const m = manager(entry);
    expect(() => m.start("nope")).toThrowError(/Unknown model id/);
    expect(() => m.status("nope")).toThrowError(/Unknown job/);
  });
});

describe("model tools", () => {
  it("models_list shows the manifest and models_download refuses an unknown id", async () => {
    const root = join(tmp, "proj");
    execFileSync("mkdir", ["-p", root]);
    const workspace = createWorkspace(root);
    const ctx: McpContext = {
      root: workspace.root,
      workspace,
      transport: "stdio",
      log: () => {},
      modelsDir: join(tmp, "models"),
    };
    const server = createVoiceThereMcpServer(ctx);
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "0.0.0" });
    await Promise.all([server.connect(a), client.connect(b)]);
    const list = await client.callTool({ name: "models_list", arguments: {} });
    const out = list.structuredContent as {
      modelsDir: string;
      models: Array<{ id: string; installed: boolean }>;
    };
    expect(out.modelsDir).toBe(join(tmp, "models"));
    expect(out.models.map((m) => m.id)).toContain("whisper-tiny-lid");
    expect(out.models.every((m) => !m.installed)).toBe(true);
    const bad = await client.callTool({
      name: "models_download",
      arguments: { id: "../../etc" },
    });
    expect(bad.isError).toBe(true);
    expect(
      JSON.parse((bad.content as Array<{ text: string }>)[0]!.text).code,
    ).toBe("MODEL_UNKNOWN");
    await client.close();
  });
});
