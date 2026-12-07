// Loopback probe for the local MCP browser spike. Classic script (no module
// syntax) so it can be pasted into devtools or injected with evaluate_script.
//
// runProbe(port, opts) runs three legs from the current page and resolves to
// { origin, userAgent, fetch, ws, webrtc }, each { ok, detail | error }.
//   (a) fetch POST with JSON and Authorization to http://127.0.0.1:<port>/probe.json
//   (b) WebSocket echo on ws://127.0.0.1:<port>/ws
//   (c) voice call to the agent live-test starter (signaling ws://127.0.0.1:<voicePort>/ws)
//       with connectBrowserVoiceSession from the client build served at /client.js
// opts: { voicePort = 8080, requestMic = false, timeoutMs = 20000, skipWebrtc = false }
(function attach(root) {
  function errText(err) {
    if (!err) return "unknown error";
    const name = err.name || "Error";
    return `${name}: ${err.message || String(err)}`;
  }

  function withTimeout(promise, ms, label) {
    let timer;
    return Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} timed out after ${ms} ms`)),
          ms,
        );
      }),
    ]).finally(() => clearTimeout(timer));
  }

  async function legFetch(port, timeoutMs) {
    try {
      const res = await withTimeout(
        fetch(`http://127.0.0.1:${port}/probe.json`, {
          method: "POST",
          headers: {
            Authorization: "Bearer probe",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ probe: true }),
        }),
        timeoutMs,
        "fetch",
      );
      const body = await res.json();
      return {
        ok: res.ok && body.ok === true,
        detail: `status ${res.status} body ${JSON.stringify(body)}`,
      };
    } catch (err) {
      return { ok: false, error: errText(err) };
    }
  }

  function legWs(port, timeoutMs) {
    return withTimeout(
      new Promise((resolve) => {
        let ws;
        try {
          ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
        } catch (err) {
          resolve({ ok: false, error: errText(err) });
          return;
        }
        const token = `echo-${Date.now()}`;
        ws.onopen = () => ws.send(token);
        ws.onmessage = (ev) => {
          ws.close();
          resolve({ ok: ev.data === token, detail: `echo ${String(ev.data)}` });
        };
        ws.onerror = () =>
          resolve({
            ok: false,
            error: "WebSocket error event (no detail exposed)",
          });
        ws.onclose = (ev) =>
          resolve({ ok: false, error: `closed before echo, code ${ev.code}` });
      }),
      timeoutMs,
      "websocket",
    ).catch((err) => ({ ok: false, error: errText(err) }));
  }

  async function legWebrtc(port, voicePort, requestMic, timeoutMs) {
    const events = [];
    let session;
    try {
      const client = await withTimeout(
        import(`http://127.0.0.1:${port}/client.js`),
        timeoutMs,
        "client import",
      );
      const room = `probe-${Date.now()}`;
      const signalingUrl = `ws://127.0.0.1:${voicePort}/ws`;
      const boot = await withTimeout(
        fetch(`http://127.0.0.1:${voicePort}/api/rooms`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ room }),
        }),
        timeoutMs,
        "room bootstrap",
      );
      if (!boot.ok)
        return { ok: false, error: `room bootstrap status ${boot.status}` };
      let gotTrack;
      const track = new Promise((resolve) => {
        gotTrack = resolve;
      });
      const audio = document.createElement("audio");
      audio.autoplay = true;
      session = await withTimeout(
        client.connectBrowserVoiceSession({
          credentials: {
            session_id: room,
            room_id: room,
            join_token: "local-dev",
            signaling_url: signalingUrl,
            ice_servers: [],
            expires_at: new Date(Date.now() + 3600000).toISOString(),
          },
          requestMic,
          audioElement: audio,
          onAgentAudioTrack: (t) => gotTrack(t),
          onDebugEvent: {
            debug: () => {},
            info: (scope, event) => events.push(`info ${scope}:${event}`),
            warn: (scope, event) => events.push(`warn ${scope}:${event}`),
            error: (scope, event, detail) =>
              events.push(
                `error ${scope}:${event} ${JSON.stringify(detail ?? null)}`,
              ),
          },
        }),
        timeoutMs,
        "voice connect",
      );
      const t = await withTimeout(track, timeoutMs, "agent audio track");
      return {
        ok: true,
        detail: `connected, agent track kind=${t.kind} readyState=${t.readyState}`,
      };
    } catch (err) {
      return { ok: false, error: errText(err), events: events.slice(-12) };
    } finally {
      try {
        if (session && typeof session.disconnect === "function")
          await session.disconnect();
        else if (session && typeof session.close === "function")
          await session.close();
      } catch {
        /* ignore */
      }
    }
  }

  root.runProbe = async function runProbe(port, opts) {
    const o = Object.assign(
      {
        voicePort: 8080,
        requestMic: false,
        timeoutMs: 20000,
        skipWebrtc: false,
      },
      opts || {},
    );
    const result = { origin: location.origin, userAgent: navigator.userAgent };
    result.fetch = await legFetch(port, o.timeoutMs);
    result.ws = await legWs(port, o.timeoutMs);
    result.webrtc = o.skipWebrtc
      ? { ok: false, error: "skipped" }
      : await legWebrtc(port, o.voicePort, o.requestMic, o.timeoutMs);
    return result;
  };
})(typeof globalThis !== "undefined" ? globalThis : window);
