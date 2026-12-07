import { type KeyObject, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import {
  type IncomingHttpHeaders,
  type Server,
  createServer,
  request,
} from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGrantKeySource } from "../../../src/mcp/http/grant-keys.js";
import {
  type RunningHttpServer,
  startHttpServer,
} from "../../../src/mcp/http/server.js";
import { createTerminal } from "../../../src/mcp/http/terminal.js";
import { createWorkspace } from "../../../src/mcp/workspace.js";

export const ORIGIN = "https://app.example.test";
export const PROJECT = "11111111-1111-4111-8111-111111111111";
export const START_MS = 1_800_000_000_000;

export interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  json: Record<string, unknown>;
}

export function rawRequest(
  port: number,
  path: string,
  o: {
    method?: string;
    headers?: Record<string, string>;
    body?: string | Buffer;
  } = {},
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path,
        method: o.method ?? "GET",
        headers: o.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json: Record<string, unknown> = {};
          try {
            json = JSON.parse(text) as Record<string, unknown>;
          } catch {
            json = { _text: text };
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, json });
        });
      },
    );
    req.on("error", reject);
    if (o.body !== undefined) req.write(o.body);
    req.end();
  });
}

export interface Harness {
  http: RunningHttpServer;
  port: number;
  clock: { t: number };
  lines: string[];
  events: Array<Record<string, unknown>>;
  keysRequests: () => number;
  /** Holds keys responses until the returned function is called. */
  holdKeys: () => () => void;
  setKeysMode: (
    m: "ok" | "hang" | "500" | "redirect" | "html" | "private",
  ) => void;
  mintGrant: (
    claims?: Record<string, unknown>,
    header?: Record<string, unknown>,
  ) => string;
  post: (
    path: string,
    body: unknown,
    headers?: Record<string, string>,
  ) => Promise<Reply>;
  pair: (opts?: { origin?: string; projectId?: string }) => Promise<{
    token: string;
    pairingId: string;
  }>;
  close: () => Promise<void>;
  root: string;
}

const b64 = (v: unknown): string =>
  Buffer.from(JSON.stringify(v)).toString("base64url");

export async function startHarness(
  o: {
    keysTimeoutMs?: number;
    allowedOrigins?: string[];
    noKeySource?: boolean;
  } = {},
): Promise<Harness> {
  const clock = { t: START_MS };
  const kp = generateKeyPairSync("ed25519");
  const pub = kp.publicKey.export({ format: "jwk" }) as { x: string };
  const jwk = {
    kty: "OKP",
    crv: "Ed25519",
    x: pub.x,
    kid: "t1",
    alg: "EdDSA",
    use: "sig",
  };
  let keysCount = 0;
  let mode: "ok" | "hang" | "500" | "redirect" | "html" | "private" = "ok";
  const sockets = new Set<import("node:net").Socket>();
  let gate: Promise<void> | null = null;
  const keysServer: Server = createServer(async (req, res) => {
    keysCount += 1;
    if (gate) await gate;
    if (mode === "hang") return;
    if (mode === "500") {
      res.writeHead(500).end("x");
    } else if (mode === "redirect") {
      res.writeHead(302, { location: "/keys2" }).end();
    } else if (mode === "html") {
      res.writeHead(200, { "content-type": "text/html" }).end("<html></html>");
    } else {
      const keys = mode === "private" ? [{ ...jwk, d: "A".repeat(43) }] : [jwk];
      res
        .writeHead(200, {
          "content-type": "application/json",
          "cache-control": "max-age=300",
        })
        .end(JSON.stringify({ keys }));
    }
  });
  keysServer.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  await new Promise<void>((r) => keysServer.listen(0, "127.0.0.1", r));
  const keysPort = (keysServer.address() as AddressInfo).port;

  const root = mkdtempSync(join(tmpdir(), "vt-http-"));
  const lines: string[] = [];
  const events: Array<Record<string, unknown>> = [];
  const terminal = createTerminal((text) => {
    for (const l of text.split("\n").filter(Boolean)) {
      lines.push(l);
      if (l.startsWith("{"))
        events.push(JSON.parse(l) as Record<string, unknown>);
    }
  }, true);
  const workspace = createWorkspace(root);
  const allowedOrigins = o.allowedOrigins ?? [ORIGIN];
  const http = await startHttpServer({
    ctx: {
      root: workspace.root,
      workspace,
      transport: "http",
      log: (l) => lines.push(l),
    },
    name: "proj",
    kind: "none",
    port: 0,
    allowedOrigins,
    terminal,
    now: () => clock.t,
    keys: createGrantKeySource({
      pinned: new Map(),
      overrides: o.noKeySource
        ? new Map()
        : new Map([[ORIGIN, `http://127.0.0.1:${keysPort}/keys`]]),
      now: () => clock.t,
      timeoutMs: o.keysTimeoutMs,
    }),
  });
  const port = http.port;

  const mintGrant: Harness["mintGrant"] = (claims = {}, header = {}) => {
    const iat = Math.floor(clock.t / 1000);
    const body = {
      iss: ORIGIN,
      aud: "voicethere-local-mcp",
      sub: "user-1",
      org_id: "org-1",
      project_id: PROJECT,
      origin: ORIGIN,
      nonce: "x",
      iat,
      exp: iat + 300,
      jti: `jti-${Math.random()}`,
      user_email: "dev@example.test",
      org_name: "Org",
      project_name: "Proj",
      ...claims,
    };
    const h = b64({
      alg: "EdDSA",
      kid: "t1",
      typ: "vt-local-pairing+jwt",
      ...header,
    });
    const p = b64(body);
    const sig = sign(
      null,
      Buffer.from(`${h}.${p}`),
      kp.privateKey as KeyObject,
    );
    return `${h}.${p}.${sig.toString("base64url")}`;
  };

  const post: Harness["post"] = (path, body, headers = {}) =>
    rawRequest(port, path, {
      method: "POST",
      headers: {
        host: `127.0.0.1:${port}`,
        origin: ORIGIN,
        "content-type": "application/json",
        ...headers,
      },
      body: JSON.stringify(body),
    });

  const pair: Harness["pair"] = async (opts = {}) => {
    const origin = opts.origin ?? ORIGIN;
    const projectId = opts.projectId ?? PROJECT;
    const start = await post("/pair/start", { projectId }, { origin });
    const { pairingId, challenge } = start.json as {
      pairingId: string;
      challenge: string;
    };
    const grant = mintGrant({ nonce: challenge, project_id: projectId });
    const g = await post("/pair/grant", { pairingId, grant }, { origin });
    if (g.status !== 200)
      throw new Error(`grant failed ${g.status} ${JSON.stringify(g.json)}`);
    const code = [...events].reverse().find((e) => e.event === "pairing_code")!
      .code as string;
    const c = await post("/pair/complete", { pairingId, code }, { origin });
    if (c.status !== 200) throw new Error(`complete failed ${c.status}`);
    return { token: c.json.token as string, pairingId };
  };

  return {
    http,
    port,
    clock,
    lines,
    events,
    keysRequests: () => keysCount,
    holdKeys: () => {
      let release!: () => void;
      gate = new Promise<void>((r) => {
        release = () => {
          gate = null;
          r();
        };
      });
      return release;
    },
    setKeysMode: (m) => {
      mode = m;
    },
    mintGrant,
    post,
    pair,
    root,
    close: async () => {
      await http.close();
      for (const s of sockets) s.destroy();
      await new Promise<void>((r) => keysServer.close(() => r()));
      rmSync(root, { recursive: true, force: true });
    },
  };
}
