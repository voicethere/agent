#!/usr/bin/env node
// Loopback probe server for the local MCP browser spike.
//
// Answers fetch (with an Authorization header), a WebSocket echo and serves the
// @voicethere/client browser build, all on 127.0.0.1, so a page on a public
// https origin can test whether it may reach the local machine. Manual tool:
// see README.md next to this file.
//
// Usage: node scripts/spikes/loopback-probe/server.mjs [--port 4871] [--client-dir <dir>]
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";

const HERE = fileURLToPath(new URL(".", import.meta.url));

function argValue(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const PORT = Number(argValue("--port", "4871"));
// Directory holding @voicethere/client (package root). Served under /client/.
const CLIENT_DIR = argValue("--client-dir", process.env.PROBE_CLIENT_DIR ?? "");

const MIME = {
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

function logRequest(kind, req) {
  const acr = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (k.startsWith("access-control-request-") || k.startsWith("sec-fetch-"))
      acr[k] = v;
  }
  console.log(
    JSON.stringify({
      at: new Date().toISOString(),
      kind,
      method: req.method,
      url: req.url,
      origin: req.headers.origin ?? null,
      host: req.headers.host ?? null,
      authorization: req.headers.authorization ? "present" : null,
      ...acr,
    }),
  );
}

// Probe only: echoes the request Origin. The real server allowlists origins.
function cors(req, res) {
  if (req.headers.origin)
    res.setHeader("Access-Control-Allow-Origin", req.headers.origin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Headers", "authorization, content-type");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
}

function json(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

async function serveFile(res, root, rel) {
  const base = resolve(root);
  const target = normalize(join(base, rel));
  if (target !== base && !target.startsWith(base + sep))
    return json(res, 403, { error: "path" });
  try {
    const body = await readFile(target);
    res.writeHead(200, {
      "Content-Type": MIME[extname(target)] ?? "application/octet-stream",
    });
    res.end(body);
  } catch {
    json(res, 404, { error: "not found" });
  }
}

const server = createServer(async (req, res) => {
  logRequest("http", req);
  cors(req, res);
  const url = new URL(req.url ?? "/", "http://127.0.0.1");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  if (url.pathname === "/probe.json") {
    if (req.headers.authorization !== "Bearer probe")
      return json(res, 401, { ok: false });
    // Drain a POST body; the probe sends JSON.
    for await (const _chunk of req) {
      /* discard */
    }
    return json(res, 200, { ok: true });
  }

  if (url.pathname === "/probe.js") return serveFile(res, HERE, "probe.js");

  if (url.pathname === "/client.js") {
    if (!CLIENT_DIR)
      return json(res, 404, { error: "start with --client-dir" });
    res.writeHead(200, { "Content-Type": MIME[".js"] });
    res.end(`export * from "/client/dist/browser/browser-session.js";\n`);
    return;
  }

  if (url.pathname.startsWith("/client/") && CLIENT_DIR) {
    return serveFile(res, CLIENT_DIR, url.pathname.slice("/client/".length));
  }

  json(res, 404, { error: "not found" });
});

const wss = new WebSocketServer({ noServer: true });
server.on("upgrade", (req, socket, head) => {
  logRequest("upgrade", req);
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (url.pathname !== "/ws") {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.on("message", (data, isBinary) => ws.send(data, { binary: isBinary }));
  });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[loopback-probe] listening on http://127.0.0.1:${PORT}`);
  console.log(
    `[loopback-probe] client dir: ${CLIENT_DIR || "(none; WebRTC leg disabled)"}`,
  );
});

const stop = () => server.close(() => process.exit(0));
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
