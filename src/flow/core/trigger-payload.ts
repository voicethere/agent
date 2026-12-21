/** Largest payload of a trigger, measured as UTF-8 bytes of its JSON. */
export const MESSAGE_TRIGGER_PAYLOAD_MAX_BYTES = 16 * 1024;

const PAYLOAD_MAX_DEPTH = 16;

const isPlainObject = (v: unknown): v is Record<string, unknown> => {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

/** True when `v` is built only from null, booleans, finite numbers, strings, arrays and plain objects. */
function isJsonSafe(v: unknown, depth: number): boolean {
  if (depth > PAYLOAD_MAX_DEPTH) return false;
  if (v === null) return true;
  switch (typeof v) {
    case "string":
    case "boolean":
      return true;
    case "number":
      return Number.isFinite(v);
    case "object":
      if (Array.isArray(v)) return v.every((x) => isJsonSafe(x, depth + 1));
      return (
        isPlainObject(v) &&
        Object.values(v).every((x) => isJsonSafe(x, depth + 1))
      );
    default:
      return false;
  }
}

/** A deep copy of a JSON value whose objects and arrays are all frozen. */
export function deepFreezeCopy<T>(value: T): T {
  if (Array.isArray(value))
    return Object.freeze(value.map((x) => deepFreezeCopy(x))) as T;
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(value)) {
      // defineProperty: a "__proto__" key must stay an own key, not hit the prototype setter.
      Object.defineProperty(out, k, {
        value: deepFreezeCopy(x),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return Object.freeze(out) as T;
  }
  return value;
}

export type TriggerPayloadResult =
  | { ok: true; payload: Readonly<Record<string, unknown>> }
  | { ok: false; reason: string };

/**
 * Checks the `payload` of a message trigger: a plain object of JSON-safe
 * values, at most {@link MESSAGE_TRIGGER_PAYLOAD_MAX_BYTES} as JSON. Returns a
 * frozen copy. The reason never contains payload content.
 */
export function parseTriggerPayload(value: unknown): TriggerPayloadResult {
  if (!isPlainObject(value))
    return { ok: false, reason: "payload is not an object" };
  if (!isJsonSafe(value, 0))
    return { ok: false, reason: "payload is not plain JSON" };
  if (
    new TextEncoder().encode(JSON.stringify(value)).length >
    MESSAGE_TRIGGER_PAYLOAD_MAX_BYTES
  )
    return { ok: false, reason: "payload is too large" };
  return { ok: true, payload: deepFreezeCopy(value) };
}
