import { describe, expect, it } from "vitest";
import { locateFlowFiles } from "../../src/mcp/flow-locate.js";

const f = (path: string, content = "") => ({ path, content });
const agent = (p: string) => f(p, `import flow from "./voicethere.flow.json";`);

describe("locateFlowFiles", () => {
  it("finds a flow at the root", () => {
    expect(
      locateFlowFiles([f("voicethere.flow.json"), agent("agent.ts")]),
    ).toEqual({
      dir: "",
      flowPath: "voicethere.flow.json",
      mocksPath: "voicethere.flow.mocks.json",
      testsPath: "voicethere.flow.tests.json",
      entryPath: "agent.ts",
    });
  });

  it("picks a/ over b/ when both are valid, whatever the input order", () => {
    const files = [
      f("b/voicethere.flow.json"),
      agent("b/agent.ts"),
      f("a/voicethere.flow.json"),
      agent("a/agent.ts"),
    ];
    expect(locateFlowFiles(files)?.dir).toBe("a/");
    expect(locateFlowFiles([...files].reverse())?.dir).toBe("a/");
  });

  it("returns null for a flow without an agent.ts", () => {
    expect(locateFlowFiles([f("voicethere.flow.json")])).toBeNull();
  });

  it("returns null when agent.ts does not mention the flow file", () => {
    expect(
      locateFlowFiles([f("voicethere.flow.json"), f("agent.ts", "export {}")]),
    ).toBeNull();
  });

  it("skips an invalid candidate and takes the next valid one", () => {
    const files = [
      f("a/voicethere.flow.json"),
      f("a/agent.ts", "nothing"),
      f("b/voicethere.flow.json"),
      agent("b/agent.ts"),
    ];
    expect(locateFlowFiles(files)?.dir).toBe("b/");
  });
});
