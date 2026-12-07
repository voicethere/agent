/** Secret values shorter than this are not redacted: too many false hits. */
export const MIN_REDACT_LENGTH = 6;

/** Replaces every secret value (length >= 6) in `text` with `[redacted:NAME]`. */
export function redactSecrets(
  text: string,
  values: ReadonlyMap<string, string>,
): string {
  // Longest first, so a value that contains another is replaced whole.
  const entries = [...values.entries()]
    .filter(([, v]) => v.length >= MIN_REDACT_LENGTH)
    .sort((a, b) => b[1].length - a[1].length);
  let out = text;
  for (const [name, value] of entries) {
    out = out.split(value).join(`[redacted:${name}]`);
  }
  return out;
}
