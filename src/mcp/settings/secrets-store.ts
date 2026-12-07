import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { McpToolError } from "../errors.js";

export const SECRET_NAME_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
export const MAX_SECRET_VALUE = 4096;

export interface SecretsStore {
  /** Names only. */
  list(): string[];
  /** Internal use only (build and voice host). Never return this through a tool. */
  get(name: string): string | undefined;
  set(name: string, value: string): void;
  delete(name: string): boolean;
  /** Feeds `redactSecrets`. */
  allValues(): Map<string, string>;
}

function parse(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (t === "" || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq <= 0) continue;
    const name = t.slice(0, eq).trim();
    if (!SECRET_NAME_RE.test(name)) continue;
    out.set(name, t.slice(eq + 1));
  }
  return out;
}

function checkName(name: string): void {
  if (!SECRET_NAME_RE.test(name)) {
    throw new McpToolError("INVALID", "Invalid secret name");
  }
}

/** Reads and writes `<root>/.voicethere/secrets.env` (mode 0600). The only code that touches it. */
export function createSecretsStore(root: string): SecretsStore {
  const dir = join(root, ".voicethere");
  const file = join(dir, "secrets.env");

  const load = (): Map<string, string> => {
    try {
      return parse(readFileSync(file, "utf8"));
    } catch {
      return new Map();
    }
  };

  const save = (map: Map<string, string>): void => {
    mkdirSync(dir, { recursive: true });
    const ignore = join(dir, ".gitignore");
    if (!existsSync(ignore)) writeFileSync(ignore, "*\n");
    const body = [...map.entries()].map(([k, v]) => `${k}=${v}`).join("\n");
    const tmp = join(
      dir,
      `.secrets-${process.pid}-${randomBytes(6).toString("hex")}`,
    );
    try {
      writeFileSync(tmp, body === "" ? "" : `${body}\n`, {
        flag: "wx",
        mode: 0o600,
      });
      chmodSync(tmp, 0o600);
      renameSync(tmp, file);
    } catch (err) {
      rmSync(tmp, { force: true });
      throw err;
    }
  };

  return {
    list: () => [...load().keys()].sort(),
    get: (name) => load().get(name),
    set(name, value) {
      checkName(name);
      if (value.length < 1 || value.length > MAX_SECRET_VALUE) {
        throw new McpToolError(
          "INVALID",
          "Secret value length is out of range",
        );
      }
      if (/[\n\r]/.test(value)) {
        throw new McpToolError("INVALID", "Secret value must be a single line");
      }
      const map = load();
      map.set(name, value);
      save(map);
    },
    delete(name) {
      checkName(name);
      const map = load();
      const had = map.delete(name);
      if (had) save(map);
      return had;
    },
    allValues: () => load(),
  };
}
