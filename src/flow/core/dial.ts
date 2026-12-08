/** A dialable number: `+` and 8 to 15 digits, first digit 1-9. Same grammar as the server-side allowlist. */
export const DIAL_NUMBER_RE = /^\+[1-9][0-9]{7,14}$/;
