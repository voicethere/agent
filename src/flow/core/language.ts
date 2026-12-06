/** ISO 639-1: two lowercase letters. */
export function isIsoLanguage(s: string): boolean {
  return /^[a-z]{2}$/.test(s);
}

/** English display name of a language code (`es` -> `Spanish`); the code itself when unknown. */
export function languageName(code: string): string {
  try {
    return new Intl.DisplayNames("en", { type: "language" }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** The text for `lang` when a translation exists, else the default text. */
export function pickText<T>(
  text: T,
  translations: Record<string, T> | undefined,
  lang: unknown,
): T {
  if (
    typeof lang === "string" &&
    translations !== undefined &&
    Object.hasOwn(translations, lang)
  )
    return translations[lang]!;
  return text;
}
