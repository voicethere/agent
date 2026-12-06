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
    expect(run).toHaveSaid("Your checked bags are loaded on the aircraft.");
    await run.say("no");
    expect(run).toHaveEndedWith("done");
    // The desk is called in the language the flow already speaks: no switch.
    expect(run.trace.filter((e) => e.language)).toEqual([]);
  });
});

describe("Spanish caller", () => {
  test("the desk switches to Spanish and back to English when it ends", async () => {
    const run = createFlowTestRun(flow, { mocks });
    await run.start();
    await run.say("español");
    expect(run).toHaveSaid("¿En qué puedo ayudarle?");
    await run.say("¿Dónde está mi maleta?");
    await run.say("SKY123");
    expect(run).toHaveSaid(
      "Su equipaje facturado ya está cargado en el avión.",
    );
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

describe("booking lookups", () => {
  test("a booking that is not found is answered with the exact text, in both languages", async () => {
    for (const [say, text] of [
      [
        "English",
        "I could not find booking ZZZ999. Please check the code and try again.",
      ],
      [
        "español",
        "No encontré la reserva ZZZ999. Revise el código e inténtelo de nuevo.",
      ],
    ] as const) {
      const run = createFlowTestRun(flow, {
        mocks,
        cases: { "refund/check": "missing" },
      });
      await run.start();
      await run.say(say);
      await run.say("refund, reembolso");
      await run.say("ZZZ999");
      expect(run).toHaveSaid(text);
    }
  });

  test("the lookup node saves the fields it maps", async () => {
    const run = createFlowTestRun(flow, { mocks });
    await run.start();
    await run.say("English");
    await run.say("I want a refund");
    await run.say("SKY123");
    expect(run).toHaveSaid("This booking is fully refundable: 540 euros.");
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
      status: "loaded",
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
