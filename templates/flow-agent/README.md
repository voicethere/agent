# flow-agent

A scripted voice and chat conversation built from nodes: speak, listen, route by example sentences, call an API or an MCP tool, ask an LLM, branch on variables, end. Source: `templates/flow-agent/agent.ts`.

## Files

- `agent.ts` wires the flow to the agent runtime. You rarely need to change it.
- `voicethere.flow.json` is the conversation. The dashboard Flow tab edits this file; you can edit it by hand too.
- `voicethere.flow.mocks.json` holds mock answers for `route`, `llm`, `http` and `mcp` nodes. It is for local runs only, and the deployed agent never reads it.
- `tools.ts` lists your own tools for `llm` nodes. It is empty by default.
- `flow.test.ts`, `test/fake-invoices-api.ts`, `jest.config.js` and `voicethere.flow.tests.json` test the flow without calling any real service. `.github/workflows/flow-tests.yml`, at the project root, runs them in CI. See [Test your flow](#test-your-flow).

## Set the API key

The flow starts on OpenRouter with the model `anthropic/claude-haiku-5.5`, which supports the forced tool call the route classifier makes. Create a key at openrouter.ai, add it as a project secret named `AGENT_OPENROUTER_API_KEY`, then deploy. The key is read by name from `apiKeySecret` in `voicethere.flow.json`; it is never stored in the file. Only project secrets whose names start with `AGENT_` reach the agent.

To use another provider, change `provider`, `model` and `apiKeySecret` in the `models` block and import that provider's module in `agent.ts` (the comment there shows how).

## Test it locally

Run these commands from the `flow-agent/` folder, where `voicethere.flow.json` lives. From the project root, pass the file instead: `npx @voicethere/agent flow validate flow-agent/voicethere.flow.json`.

Check the flow file:

```bash
npx @voicethere/agent flow validate
```

Talk to it in the terminal with mock answers, so no key and no network are needed:

```bash
npx @voicethere/agent flow run --mock
```

Run it with real calls, reading keys from an env file you name:

```bash
npx @voicethere/agent flow run --env my-keys.env
```

Add `--record` to save the real HTTP, MCP and LLM answers as mock cases, `--trace out.json` to write the steps, and `--step` to pause before each node. `npx @voicethere/agent flow mock generate` fills the mocks file with generated data. Press Ctrl-C to stop a run: the recording and the trace collected so far are written first, then it exits with code 130. In `--step` mode, Ctrl-C exits without saving the trace or recording.

## Test your flow

Flow tests run the real flow engine, the same one that runs your agent, on text instead of audio. They need no VoiceThere key, no LLM key and no network, so they run in your own CI on every change. A test never blocks a publish; it only tells you the flow still behaves the way you wrote down.

The commands below run from the project root, the folder with `package.json`. They assume the flow files sit in `flow-agent/`, which is where `voicethere init` puts them. If you moved them, change the paths.

### Run in CI

`.github/workflows/flow-tests.yml` at the project root is a ready GitHub Actions workflow. Commit your `package-lock.json` so `npm ci` works. It needs no secret. It does four things on every push and pull request: validates the flow file, runs the Jest tests, runs the scenarios in `voicethere.flow.tests.json`, and uploads the result as `flow-tests.xml`.

For GitLab CI:

```yaml
flow-tests:
  image: node:22
  script:
    - npm ci
    - npx @voicethere/agent flow validate flow-agent/voicethere.flow.json
    - npm test
    - npx @voicethere/agent flow test --reporter junit --file flow-agent/voicethere.flow.tests.json --flow flow-agent/voicethere.flow.json --mocks flow-agent/voicethere.flow.mocks.json > flow-tests.xml
  artifacts:
    when: always
    reports:
      junit: flow-tests.xml
```

In a plain shell script, run the same four commands one after another and stop at the first one that fails.

Exit codes of `flow test`:

| Code | Meaning                                                                                                                                     |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | Every scenario passed.                                                                                                                      |
| 1    | A scenario failed, the flow is invalid, `--filter` matched no scenario, or the command was used wrongly (unknown option, bad `--reporter`). |
| 2    | The tests file cannot be read, is not JSON, or does not match the schema.                                                                   |

`flow validate` exits 1 on any error. `--reporter junit` prints a JUnit XML report to stdout, and anything else it prints goes to stderr, so `> flow-tests.xml` stays valid XML. `--filter text` runs only the scenarios whose name contains the text.

### Jest setup

`voicethere init --template flow-agent` gives you `npm test`: the generated `package.json` already has the `test` script and the dev dependencies (`jest`, `@swc/core`, `@swc/jest`, `supertest`, `nock`, `express`). Run `npm install`, then `npm test`.

`@voicethere/agent` is an ES module package, so Jest runs your tests as ES modules. That is what `--experimental-vm-modules` in the script and `flow-agent/jest.config.js` set up, with `@swc/jest` compiling the TypeScript. Node prints an experimental warning for it; that is expected. Vitest works too: `createFlowTestRun` and the matchers do not depend on Jest.

`voicethere.flow.tests.json` and `npx @voicethere/agent flow test` need nothing but the agent package.

A project created before this version has no `test` script. Add the dev dependencies and the script by hand:

```bash
npm install --save-dev jest @swc/core @swc/jest supertest nock express
```

```json
"scripts": {
  "test": "node --experimental-vm-modules node_modules/jest/bin/jest.js --config flow-agent/jest.config.js"
}
```

### Three ways to answer the flow's outside calls

`flow.test.ts` shows all three against the shipped flow, whose `lookup` node calls `https://api.example.com/invoices/latest`.

1. **Mock answers.** `createFlowTestRun(flow, { mocks })` answers `http`, `mcp`, `llm` and `route` nodes from `voicethere.flow.mocks.json`. Without `cases`, each node uses its first case. Pick another with `cases: { lookup: "missing" }`, or write an answer inline with `override: { lookup: { http: { error: "HTTP_TIMEOUT" } } }`, which wins over `cases`. A node with no case fails the test with `MOCK_MISSING` and the node id. It never falls back to a made-up answer.
2. **Your own server.** Start your backend on port 0 and let the flow call it for real. `realHttp({ only: ["lookup"], baseUrl: { "https://api.example.com": base } })` sends the calls of the `lookup` node to `base` and keeps the path and query. The match is on the exact origin. Every other `http` node keeps its mock.
3. **nock.** `realHttp({ only: ["lookup"] })` sends the call through the global `fetch`, so nock (14 or later) or msw can answer it. The test then also checks the real request: URL, headers and body.

Where supertest fits: `request(app).get("/invoices/latest").expect(200)` sends a request into your server and checks the answer. It tests your API, not your flow. It cannot see what the flow sends out. That is why the second way starts the same Express `app` on a port: one app serves your API tests and your flow tests.

A real call is bounded by the node's `timeoutMs` (default 5 seconds, in real time). When it runs out, the node fails with `HTTP_TIMEOUT`.

### What a run gives you

```ts
const run = createFlowTestRun(flow, { mocks });
await run.start();
await run.say("I have a question about my invoice");
```

- `run.say(text)` sends one caller turn. `run.silence()` is a caller who stays quiet: it fires the `listen` node's no-input timer, so the flow takes its `onNoInput` path.
- `run.replies` is everything the agent said, in order. `run.path` lists every node entered, in order. `run.vars` holds the variables. `run.ended` is `{ reason }` once the call has ended. `run.errors` lists node failures with `nodeId`, `code` and `handled`. `run.trace` is the full trace with values.
- `say` and `silence` also return the new replies, path and end state of that turn alone.
- Matchers, after `import "@voicethere/agent/flow/testing/jest"`: `toHaveVisited(id | ids)` (in order, other nodes may sit between), `toHaveSaid(text | regex)`, `toHaveEndedWith(reason)`, `toHaveHandledError(nodeId, code?)`, `toHaveUnhandledError(code?)` and `toHaveVar(name, value?)`. Their failure messages show the actual path and replies.

Errors use the engine's own codes: `HTTP_TIMEOUT`, `HTTP_NETWORK`, `HTTP_<status>` such as `HTTP_404`, and the codes of `mcp`, `llm` and `route` nodes.

### Scenarios without code

`voicethere.flow.tests.json` holds the same kind of test as data. Each scenario lists `turns` (`say` or `silence`), the `cases` and `vars` to use, and what to `expect` after each turn and at the end: `said` (a substring, or `{ "regex": "..." }`), `visited` (the nodes of that turn, in order), `ended`, `vars` and `errors`. The schema is at `@voicethere/agent/flow/tests-schema.json`. Add `"$schema": "./node_modules/@voicethere/agent/schema/voicethere.flow.tests.schema.json"` for editor hints.
