import { FLOW_DTMF_MAX_DIGITS } from "./types.js";

/** Same alphabet as the runtime `sendDtmf`: `0-9*#A-D`, `,` = 500 ms pause. */
const DIGITS_RE = /^[0-9*#A-D,]+$/;

/** True when `digits` would be accepted by `sendDtmf` (1..32 characters). */
export function isValidDtmfDigits(digits: string): boolean {
  return (
    digits.length >= 1 &&
    digits.length <= FLOW_DTMF_MAX_DIGITS &&
    DIGITS_RE.test(digits)
  );
}
