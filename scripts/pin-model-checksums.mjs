#!/usr/bin/env node
// Maintainer tool. Pins sha256 and size of every model in src/mcp/models/manifest.json
// from a real download. Each body is streamed into a hash and never saved to disk.
// Every redirect hop is followed by hand and its host recorded; the manifest's
// allowedHosts becomes exactly the hosts seen. Review the diff before committing.
//
//   node scripts/pin-model-checksums.mjs [--only id,id]
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const manifestPath = new URL(
  "../src/mcp/models/manifest.json",
  import.meta.url,
);
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const onlyIdx = process.argv.indexOf("--only");
const only = onlyIdx > 0 ? new Set(process.argv[onlyIdx + 1].split(",")) : null;
const hosts = new Set();

async function pin(entry) {
  let url = new URL(entry.url);
  for (let hop = 0; hop <= 5; hop++) {
    if (url.protocol !== "https:") throw new Error(`non-https hop ${url}`);
    hosts.add(url.hostname);
    const res = await fetch(url, { redirect: "manual" });
    if (res.status >= 300 && res.status < 400) {
      url = new URL(res.headers.get("location"), url);
      await res.body?.cancel();
      continue;
    }
    if (res.status !== 200)
      throw new Error(`${entry.id}: status ${res.status}`);
    const hash = createHash("sha256");
    let bytes = 0;
    for await (const chunk of res.body) {
      hash.update(chunk);
      bytes += chunk.byteLength;
    }
    entry.sha256 = hash.digest("hex");
    entry.sizeBytes = bytes;
    return;
  }
  throw new Error(`${entry.id}: too many redirects`);
}

for (const entry of manifest.models) {
  if (only && !only.has(entry.id) && !only.has(`${entry.kind}:${entry.id}`))
    continue;
  process.stderr.write(`pinning ${entry.kind}:${entry.id} ...\n`);
  await pin(entry);
  process.stderr.write(`  ${entry.sizeBytes} bytes ${entry.sha256}\n`);
}
if (!only) manifest.allowedHosts = [...hosts].sort();
else
  manifest.allowedHosts = [
    ...new Set([...manifest.allowedHosts, ...hosts]),
  ].sort();
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
process.stderr.write(`hosts: ${manifest.allowedHosts.join(", ")}\n`);
