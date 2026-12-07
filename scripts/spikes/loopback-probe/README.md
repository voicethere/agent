# Loopback browser probe (manual tool)

Checks whether a page on a public https origin can reach a server on
`127.0.0.1` with `fetch` (with an `Authorization` header), a WebSocket, and a
WebRTC voice call. It was written for the local MCP server work: the dashboard
must talk to `npx @voicethere/agent mcp --http` on the user's machine.

Not part of the package or CI. Run it by hand when a browser release may have
changed local network rules.

## Run

```bash
# 1. Probe server: fetch + WebSocket echo + the @voicethere/client browser build
node scripts/spikes/loopback-probe/server.mjs --port 4871 \
  --client-dir /path/to/node_modules/@voicethere/client

# 2. Voice leg target: the live-test starter with mock STT/TTS (port 8080)
LIVE_TEST_SESSION_MODE=voice npm run live-test:starter
```

Open any public https page (for example `https://app.voicethere.dev/docs`),
paste `probe.js` into the devtools console, then:

```js
await runProbe(4871, { voicePort: 8080, timeoutMs: 20000 });
```

Each leg returns `{ ok, detail }` or `{ ok: false, error }`. The server prints one
JSON line per request with `Origin`, `Host`, `Sec-Fetch-*` and any
`Access-Control-Request-*` headers.

The server echoes the request `Origin` in CORS headers. That is for the probe
only; the real local server allowlists origins.

## What it found (December 2026)

| Browser                   | fetch                                                | WebSocket | WebRTC  |
| ------------------------- | ---------------------------------------------------- | --------- | ------- |
| Chrome 158                | after the Local Network Access permission is granted | same      | same    |
| Chromium 148 (Playwright) | after the permission is granted                      | same      | same    |
| Firefox 150               | yes (logs "Local Network Access detected")           | yes       | yes     |
| WebKit 26.4 (Playwright)  | blocked as mixed content                             | blocked   | blocked |

Without the permission, Chrome blocks all three legs (`Permission was denied
for this request to access the loopback address space`,
`net::ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS`). WebKit blocks
`http://127.0.0.1` and `http://localhost` from https pages as mixed content
([WebKit bug 171934](https://bugs.webkit.org/show_bug.cgi?id=171934)).
