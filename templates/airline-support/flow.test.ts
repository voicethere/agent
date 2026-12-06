import { fileURLToPath } from "node:url";
import { createFlowTestRun } from "@voicethere/agent/flow/testing";
import { loadFlowFiles } from "@voicethere/agent/flow/testing/node";
import "@voicethere/agent/flow/testing/jest";
import { tools } from "./tools";

// Reads voicethere.flow.json and voicethere.flow.mocks.json from this folder.
const { flow, mocks } = loadFlowFiles(
  fileURLToPath(new URL(".", import.meta.url)),
);

describe("English caller", () => {
  test("asks about a lost bag and stays in English", async () => {
    // No `cases` given: each node uses the first case in the mocks file.
    const run = createFlowTestRun(flow, { mocks });
    await run.start();
    await run.say("English");
    await run.say("where is my luggage");
    await run.say("SKY123");
    expect(run).toHaveSaid(/Here is what I found: Your bag is loaded/);
    await run.say("no");
    expect(run).toHaveEndedWith("done");
    // The desk is called in the language the flow already speaks: no switch.
    expect(run.trace.filter((e) => e.language)).toEqual([]);
  });
});

describe("Spanish caller", () => {
  test("the desk switches to Spanish and back to English when it ends", async () => {
    const run = createFlowTestRun(flow, {
      mocks,
      cases: { "baggage/check": "found_es" },
    });
    await run.start();
    await run.say("español");
    expect(run).toHaveSaid("¿En qué puedo ayudarle?");
    await run.say("¿Dónde está mi maleta?");
    await run.say("SKY123");
    expect(run).toHaveSaid(/Esto es lo que encontré: Su maleta/);
    await run.say("no, gracias");
    expect(run).toHaveEndedWith("done");
    // Every successful switch, in order: into Spanish, then the restore.
    const switches = run.trace.flatMap((e) =>
      e.language ? [e.language.to] : [],
    );
    expect(switches).toEqual(["es", "en"]);
  });

  test("a Spanish caller who names no language is picked up by language detection", async () => {
    const run = createFlowTestRun(flow, { mocks });
    await run.start();
    await run.say("hola, buenas tardes", { language: "es" });
    expect(run).toHaveVisited(["pick_lang", "lid", "set_es", "menu"]);
    expect(run).toHaveVar("lang", "es");
  });

  test("a failed language switch ends with the apology", async () => {
    const run = createFlowTestRun(flow, {
      mocks,
      cases: { menu: "languageFails" },
    });
    await run.start();
    await run.say("español");
    expect(run).toHaveSaid(/something went wrong/);
    expect(run).toHaveEndedWith("flow_error");
  });
});

describe("tools", () => {
  const call = async (name: string, ref: string): Promise<any> => {
    const tool = tools.find((t) => t.name === name)!;
    return JSON.parse(await tool.handler({ ref }, {} as never));
  };

  test("a spoken booking reference is normalised", async () => {
    expect(await call("bag_status", "s k y 1 2 3")).toMatchObject({
      found: true,
      checkedBags: 1,
    });
  });

  test("an unknown booking is not found", async () => {
    expect(await call("lookup_booking", "NOPE99")).toEqual({ found: false });
  });

  test("only a flex fare is refundable and a basic fare cannot change", async () => {
    expect(await call("refund_eligibility", "SKY123")).toMatchObject({
      eligible: true,
      amountEur: 540,
    });
    expect(await call("refund_eligibility", "SKY456")).toMatchObject({
      eligible: false,
    });
    expect(await call("rebook_options", "SKY456")).toMatchObject({
      changeAllowed: false,
      alternatives: [],
    });
  });
});
