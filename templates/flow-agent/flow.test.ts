import { fileURLToPath } from "node:url";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import nock from "nock";
import request from "supertest";
import { createFlowTestRun } from "@voicethere/agent/flow/testing";
import { loadFlowFiles, realHttp } from "@voicethere/agent/flow/testing/node";
import "@voicethere/agent/flow/testing/jest";
import { app } from "./test/fake-invoices-api";

// Reads voicethere.flow.json and voicethere.flow.mocks.json from this folder.
const { flow, mocks } = loadFlowFiles(
  fileURLToPath(new URL(".", import.meta.url)),
);

describe("mock answers", () => {
  test("an invoice question gets the invoice status", async () => {
    // No `cases` given: each node uses the first case in the mocks file.
    // `topic` answers "billing" and `lookup` answers "found".
    const run = createFlowTestRun(flow, { mocks });
    await run.start();
    await run.say("I have a question about my invoice");
    expect(run).toHaveVisited([
      "greet",
      "ask",
      "topic",
      "lookup",
      "billingReply",
    ]);
    expect(run).toHaveSaid(/latest invoice is paid/i);
    expect(run).toHaveVar("invoiceAmount", "49.00");
    expect(run).toHaveEndedWith("done");
  });

  test("a support question skips the invoice lookup", async () => {
    const run = createFlowTestRun(flow, { mocks, cases: { topic: "support" } });
    await run.start();
    await run.say("my app is not working");
    expect(run).toHaveVisited(["topic", "supportHelp"]);
    expect(run.path).not.toContain("lookup");
  });

  test("a 404 from the invoice API ends with the apology", async () => {
    const run = createFlowTestRun(flow, {
      mocks,
      cases: { lookup: "missing" },
    });
    await run.start();
    await run.say("billing");
    expect(run).toHaveHandledError("lookup", "HTTP_404");
    expect(run).toHaveSaid(/could not look up your invoice/i);
    expect(run).toHaveEndedWith("lookup_failed");
  });

  test("a timeout, written inline instead of in the mocks file", async () => {
    const run = createFlowTestRun(flow, {
      mocks,
      override: { lookup: { http: { error: "HTTP_TIMEOUT" } } },
    });
    await run.start();
    await run.say("billing");
    expect(run).toHaveHandledError("lookup", "HTTP_TIMEOUT");
    expect(run).toHaveEndedWith("lookup_failed");
  });

  test("silence makes the flow reprompt", async () => {
    const run = createFlowTestRun(flow, { mocks });
    await run.start();
    await run.silence();
    expect(run).toHaveVisited(["ask", "reprompt", "ask"]);
    expect(run).toHaveSaid(/did not catch that/i);
  });
});

describe("against our own API", () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server.close();
  });

  test("the API itself, with supertest", async () => {
    // supertest sends a request into your server and checks the answer.
    // It does not catch what the flow sends out; the next test does that.
    const res = await request(app).get("/invoices/latest").expect(200);
    expect(res.body).toEqual({ status: "overdue", amount: "120.00" });
  });

  test("the flow calls the API for real", async () => {
    const run = createFlowTestRun(flow, {
      mocks,
      // The flow calls https://api.example.com. A request to exactly that
      // origin goes to the local server instead; path and query are kept.
      http: realHttp({
        only: ["lookup"],
        baseUrl: { "https://api.example.com": base },
      }),
    });
    await run.start();
    await run.say("billing");
    expect(run).toHaveSaid(/latest invoice is overdue/i);
    expect(run).toHaveVar("invoiceAmount", "120.00");
  });
});

describe("intercepted with nock", () => {
  afterEach(() => nock.cleanAll());

  test("the flow's real HTTP call is answered by nock", async () => {
    const scope = nock("https://api.example.com")
      .get("/invoices/latest")
      .reply(200, { status: "unpaid", amount: "15.00" });
    const run = createFlowTestRun(flow, {
      mocks,
      http: realHttp({ only: ["lookup"] }),
    });
    await run.start();
    await run.say("billing");
    expect(run).toHaveSaid(/latest invoice is unpaid/i);
    expect(scope.isDone()).toBe(true);
  });
});
