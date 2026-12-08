import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  FLOW_ENGINE_ERROR_CODES,
  reportableFlowErrorCode,
} from "../../src/flow/core/error-codes.js";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../../src/flow");

/**
 * Quoted codes in these files that are not node error codes: a loop warning
 * (trace `warning`, not an error) and a trace sub-event of a tool call
 * (`error: "TOOL_ERROR"` on a trace line, not a node failure).
 */
const NOT_NODE_CODES = new Set(["FLOW_LOOP_CAPPED", "TOOL_ERROR"]);

// Scanned: every quoted UPPER_SNAKE literal with a `_` in the engine files that
// raise node errors. Extracting only the `fail(` / `setError(` / `code:` call
// shapes would miss codes built into a variable first (`code = "MCP_TIMEOUT"`,
// `coded("HTTP_TIMEOUT", ...)`), so the scan takes every literal and the list
// above names what is deliberately not a node error.
const FILES = [
  "core/interpreter.ts",
  "effects-node.ts",
  "llm-node.ts",
  "classify.ts",
];

describe("flow engine error codes", () => {
  it("every engine error code literal is in FLOW_ENGINE_ERROR_CODES", () => {
    const missing: string[] = [];
    let seen = 0;
    for (const f of FILES) {
      const src = readFileSync(resolve(SRC, f), "utf8");
      for (const m of src.matchAll(/"([A-Z]+_[A-Z0-9_]+)"/g)) {
        const code = m[1]!;
        if (NOT_NODE_CODES.has(code)) continue;
        seen++;
        if (!FLOW_ENGINE_ERROR_CODES.has(code)) missing.push(`${f}: ${code}`);
      }
    }
    expect(seen).toBeGreaterThan(15);
    expect(missing).toEqual([]);
  });

  it("reports an engine code as is, an HTTP status as is and the rest as EXTERNAL", () => {
    expect(reportableFlowErrorCode("MCP_TIMEOUT")).toBe("MCP_TIMEOUT");
    expect(reportableFlowErrorCode("HTTP_404")).toBe("HTTP_404");
    expect(reportableFlowErrorCode("HTTP_099")).toBe("EXTERNAL");
    expect(reportableFlowErrorCode("LLM_JOHN_SMITH")).toBe("EXTERNAL");
  });

  it.each([
    "MSG_VOICE_RATE_LIMITED",
    "MSG_VOICE_KEY_INVALID",
    "MSG_VOICE_TIMEOUT",
    "MSG_VOICE_NOT_AVAILABLE",
    "MSG_MEDIA_UPLOAD_FAILED",
  ])("%s is an engine code and is reported as is", (code) => {
    expect(FLOW_ENGINE_ERROR_CODES.has(code)).toBe(true);
    expect(reportableFlowErrorCode(code)).toBe(code);
  });
});
