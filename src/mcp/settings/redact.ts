/** Secret values shorter than this are not redacted: too many false hits. */
export const MIN_REDACT_LENGTH = 6;

/** Replaces every secret value (length >= 6) in `text` with `[redacted:NAME]`, also in its JSON-escaped form. */
export function redactSecrets(
  text: string,
  values: ReadonlyMap<string, string>,
): string {
  const forms: Array<[string, string]> = [];
  for (const [name, value] of values) {
    if (value.length < MIN_REDACT_LENGTH) continue;
    forms.push([value, name]);
    const escaped = JSON.stringify(value).slice(1, -1);
    if (escaped !== value) forms.push([escaped, name]);
  }
  // Longest first, so a value that contains another is replaced whole.
  forms.sort((a, b) => b[0].length - a[0].length);
  let out = text;
  for (const [form, name] of forms) {
    out = out.split(form).join(`[redacted:${name}]`);
  }
  return out;
}

/** Redacts string leaves (and object keys' values) only; numbers and booleans are untouched. */
export function redactDeep(
  v: unknown,
  values: ReadonlyMap<string, string>,
): unknown {
  if (typeof v === "string") return redactSecrets(v, values);
  if (Array.isArray(v)) return v.map((x) => redactDeep(x, values));
  if (v !== null && typeof v === "object") {
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) return v;
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = redactDeep(x, values);
    return out;
  }
  return v;
}

/** The `[redacted:NAME]` placeholders for names in `names` that `text` contains. */
export function findPlaceholder(
  text: string,
  names: readonly string[],
): string | null {
  for (const n of names) {
    if (text.includes(`[redacted:${n}]`)) return n;
  }
  return null;
}
