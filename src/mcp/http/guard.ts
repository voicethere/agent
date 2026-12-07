import type { IncomingMessage, ServerResponse } from "node:http";

export const DEFAULT_ALLOWED_ORIGINS = [
  "https://app.voicethere.io",
  "https://app.voicethere.dev",
];

export type GuardResult =
  | { ok: true; origin?: string }
  | { ok: false; status: 403; code: "HOST_DENIED" | "ORIGIN_DENIED" };

/** An HTTP failure with a status and a stable code. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message?: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message ?? code);
    this.name = "HttpError";
  }
}

/**
 * Parses an `--allow-origin` value: http(s) origin with no path, query or
 * credentials. Returns the normalized origin or null.
 */
export function parseAllowedOrigin(value: string): string | null {
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (u.username || u.password || u.search || u.hash) return null;
  if (u.pathname !== "/" || value.replace(/\/$/, "") !== u.origin) return null;
  return u.origin;
}

/**
 * Host must be the loopback name and port we bound (DNS rebinding), and an
 * Origin that is present must be allowlisted (MCP spec: servers MUST validate
 * Origin, and an invalid one gets 403).
 */
export function checkRequest(
  req: IncomingMessage,
  opts: { port: number; allowedOrigins: readonly string[] },
): GuardResult {
  const host = String(req.headers.host ?? "").toLowerCase();
  if (host !== `127.0.0.1:${opts.port}` && host !== `localhost:${opts.port}`) {
    return { ok: false, status: 403, code: "HOST_DENIED" };
  }
  const origin = req.headers.origin;
  if (origin === undefined) return { ok: true };
  if (typeof origin !== "string" || !opts.allowedOrigins.includes(origin)) {
    return { ok: false, status: 403, code: "ORIGIN_DENIED" };
  }
  return { ok: true, origin };
}

/** Echoes the exact allowed origin, never `*`. */
export function cors(res: ServerResponse, origin: string | undefined): void {
  res.setHeader("Vary", "Origin");
  if (origin === undefined) return;
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "authorization, content-type, mcp-session-id, mcp-protocol-version, last-event-id, x-voicethere-project",
  );
  res.setHeader("Access-Control-Expose-Headers", "mcp-session-id");
  res.setHeader("Access-Control-Max-Age", "600");
}

/**
 * Reads a JSON body: content type application/json (415), byte cap (413,
 * the rest of the body is discarded), parse errors 400 BAD_JSON. The caller
 * shape-checks the value before use.
 */
export async function readJsonBody(
  req: IncomingMessage,
  limit: number,
): Promise<unknown> {
  const ct = String(req.headers["content-type"] ?? "").toLowerCase();
  if (ct.split(";")[0]!.trim() !== "application/json") {
    req.resume();
    throw new HttpError(415, "UNSUPPORTED_MEDIA_TYPE", "Use application/json");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  let tooLarge = false;
  await new Promise<void>((resolve, reject) => {
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      if (!tooLarge) chunks.push(c);
    });
    req.on("end", resolve);
    req.on("error", reject);
    req.on("aborted", () => reject(new Error("aborted")));
  });
  if (tooLarge) {
    throw new HttpError(413, "BODY_TOO_LARGE", `Body exceeds ${limit} bytes`);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new HttpError(400, "BAD_JSON", "Body is not valid JSON");
  }
}

export function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  if (res.headersSent) return;
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(text),
    "Cache-Control": "no-store",
    ...headers,
  });
  res.end(text);
}
