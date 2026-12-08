/**
 * Messaging payload contract: each case of fixtures/messaging-payloads.json is
 * built through the real send function and must match the fixture payload
 * exactly. The messaging service keeps the same fixture and maps every one of
 * these payloads to the provider body in its own test, so a change here must
 * land in both places together.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import * as runtime from "../src/runtime.js";
import { defineAgent, resetAgentIpcStateForTests } from "../src/runtime.js";
import { installProcessMessageCapture } from "./helpers/process-mock.js";

type Fixture = {
  _source: string;
  cases: Record<
    string,
    {
      call: { fn: string; args: unknown[] };
      kind: string;
      payload: Record<string, unknown>;
    }
  >;
};

const fixture = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL("./fixtures/messaging-payloads.json", import.meta.url),
    ),
    "utf8",
  ),
) as Fixture;

type Sent = { type: string; [key: string]: unknown };

describe("messaging payload contract", () => {
  let capture: ReturnType<typeof installProcessMessageCapture>;
  const childBundleEnv = process.env.__CHILD_BUNDLE_PATH__;

  beforeEach(() => {
    process.env.__CHILD_BUNDLE_PATH__ = "/tmp/agent.js";
    capture = installProcessMessageCapture();
  });

  afterEach(async () => {
    resetAgentIpcStateForTests();
    await new Promise((r) => setTimeout(r, 20));
    capture.restore();
    if (childBundleEnv === undefined) delete process.env.__CHILD_BUNDLE_PATH__;
    else process.env.__CHILD_BUNDLE_PATH__ = childBundleEnv;
  });

  it("fixture names its source and has cases", () => {
    expect(fixture._source).not.toBe("");
    expect(Object.keys(fixture.cases).length).toBeGreaterThan(0);
  });

  for (const [name, c] of Object.entries(fixture.cases)) {
    it(`${name}: ${c.call.fn} sends the fixture payload`, async () => {
      const fn = (runtime as unknown as Record<string, unknown>)[c.call.fn];
      expect(typeof fn).toBe("function");
      let failure: unknown;
      defineAgent({
        onMessage: (ctx) => {
          (fn as (...a: unknown[]) => Promise<unknown>)(
            ctx.sessionId,
            ...structuredClone(c.call.args),
          ).catch((e: unknown) => {
            failure = e;
          });
        },
      });
      capture.emit({
        type: "messaging_message",
        sessionId: "s1",
        conversationId: "c1",
        channel: "whatsapp",
        messageId: "m1",
        kind: "text",
        text: "hello",
        receivedAt: "2026-12-08T10:00:00.000Z",
        user: { key: "u1", waId: "491700000000" },
      });
      const sends = (): Sent[] =>
        capture.send.mock.calls
          .map((call) => call[0] as Sent)
          .filter((m) => m?.type === "messaging_send");
      await new Promise((r) => setTimeout(r, 20));
      expect(failure).toBeUndefined();
      expect(sends()).toHaveLength(1);
      const send = sends()[0]!;
      expect(send.kind).toBe(c.kind);
      expect(send.payload).toStrictEqual(c.payload);
    });
  }
});
