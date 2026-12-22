import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  defineAgent,
  proposeContactLink,
  resetAgentIpcStateForTests,
  validateContactLinkProposal,
} from "../src/runtime.js";
import type {
  ContactLinkProposalAckMessage,
  ContactLinkProposalMessage,
} from "../src/protocol.js";
import { installProcessMessageCapture } from "./helpers/process-mock.js";

describe("proposeContactLink", () => {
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

  async function start(sessionId: string) {
    defineAgent({});
    capture.emit({ type: "session_start", sessionId, env: {} });
    await vi.waitFor(() => expect(capture.send).toHaveBeenCalled());
    capture.send.mockClear();
  }

  async function sentProposal(): Promise<ContactLinkProposalMessage> {
    await vi.waitFor(() => expect(capture.send).toHaveBeenCalled());
    return capture.send.mock.calls[0]![0] as ContactLinkProposalMessage;
  }

  it("sends kind, trimmed value and reason, no contact id, and resolves the ack", async () => {
    await start("p1");
    const p = proposeContactLink("p1", {
      kind: "external",
      value: "  cust-4711 ",
      reason: " said their customer number ",
    });
    const req = await sentProposal();
    expect(req).toEqual({
      type: "contact_link_proposal",
      requestId: expect.any(String),
      sessionId: "p1",
      kind: "external",
      value: "cust-4711",
      reason: "said their customer number",
    });
    for (const k of ["contactId", "storeId", "contactStoreId", "projectId"]) {
      expect(req).not.toHaveProperty(k);
    }
    capture.emit({
      type: "contact_link_proposal_ack",
      requestId: "other",
      ok: false,
      reason: "no_contact",
    } satisfies ContactLinkProposalAckMessage);
    capture.emit({
      type: "contact_link_proposal_ack",
      requestId: req.requestId,
      ok: true,
    } satisfies ContactLinkProposalAckMessage);
    await expect(p).resolves.toEqual({ ok: true });
  });

  it.each(["no_contact", "rate_limited", "unavailable", "invalid"])(
    "surfaces the runner rejection reason %s",
    async (reason) => {
      await start(`p-${reason}`);
      const p = proposeContactLink(`p-${reason}`, {
        kind: "whatsapp",
        value: "+4915112345678",
        reason: "same number",
      });
      const req = await sentProposal();
      capture.emit({
        type: "contact_link_proposal_ack",
        requestId: req.requestId,
        ok: false,
        reason,
      });
      await expect(p).resolves.toEqual({ ok: false, reason });
    },
  );

  it("sends an instagram identity", async () => {
    await start("p1");
    const p = proposeContactLink("p1", {
      kind: "instagram",
      value: "17841400000000001",
      reason: "wrote from this account",
    });
    const req = await sentProposal();
    expect(req).toMatchObject({
      kind: "instagram",
      value: "17841400000000001",
    });
    capture.emit({
      type: "contact_link_proposal_ack",
      requestId: req.requestId,
      ok: true,
    });
    await expect(p).resolves.toMatchObject({ ok: true });
  });

  it("rejects invalid input with a TypeError before any IPC", async () => {
    await start("p2");
    const bad = [
      { kind: "phone", value: "+49", reason: "x" },
      { kind: "email", value: "a@b.c", reason: "x" },
      { kind: "external", value: "   ", reason: "x" },
      { kind: "external", value: "x".repeat(257), reason: "x" },
      { kind: "telegram", value: "123", reason: "" },
      { kind: "telegram", value: "123", reason: "r".repeat(501) },
    ];
    for (const opts of bad) {
      await expect(
        proposeContactLink("p2", opts as never),
      ).rejects.toBeInstanceOf(TypeError);
    }
    expect(capture.send).not.toHaveBeenCalled();
    expect(
      validateContactLinkProposal({
        kind: "telegram",
        value: "x".repeat(256),
        reason: "r".repeat(500),
      }).value,
    ).toHaveLength(256);
  });

  it("times out after 5 s", async () => {
    vi.useFakeTimers();
    try {
      defineAgent({});
      capture.emit({ type: "session_start", sessionId: "p3", env: {} });
      await vi.advanceTimersByTimeAsync(1000);
      const p = proposeContactLink("p3", {
        kind: "telegram",
        value: "12345",
        reason: "r",
      });
      await vi.advanceTimersByTimeAsync(5001);
      await expect(p).resolves.toEqual({ ok: false, reason: "timeout" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("resolves session_ended when the session ends", async () => {
    await start("p4");
    const p = proposeContactLink("p4", {
      kind: "telegram",
      value: "12345",
      reason: "r",
    });
    await sentProposal();
    capture.emit({ type: "session_end", sessionId: "p4" });
    await expect(p).resolves.toEqual({ ok: false, reason: "session_ended" });
  });

  it("resolves local_mock outside a runner", async () => {
    delete process.env.__CHILD_BUNDLE_PATH__;
    await expect(
      proposeContactLink("p5", { kind: "telegram", value: "1", reason: "r" }),
    ).resolves.toEqual({ ok: true, reason: "local_mock" });
  });
});
