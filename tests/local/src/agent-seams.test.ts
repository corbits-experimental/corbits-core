// The agent's seams run through @corbits-experimental/core-local: retrieval before each model
// call, a token budget that asks a person, approval deadlines and an open
// conversation a module's input ends.

import { expect, test } from "bun:test";
import { createAccessStatic } from "@corbits-experimental/core-adapter-access-static";
import { createInferenceScripted } from "@corbits-experimental/core-adapter-inference-scripted";
import {
  callTool,
  createLocalRuntime,
  defineTool,
  say,
  virtualTime,
} from "@corbits-experimental/core-local";
import {
  definePayload,
  defineModule,
  textOf,
  toolResults,
  totalUsage,
  type RunState,
} from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";
import { type } from "arktype";

const kb = defineModule({
  name: "kb",
  ops: {
    search: {
      input: type({ query: "string" }),
      output: type({ passages: "string[]" }),
    },
  },
});

const lastUserText = (state: RunState): string => {
  const entry = state.conversation.findLast(({ turn }) => turn.role === "user");
  return entry ? textOf(entry.turn) : "";
};

test("`before` returning `call` issues that op and the request waits; asked again on the op's outcome (`ctx.cause`) it decides afresh, and the `show` it returns is a user turn the request sends [sdk.agent.seam.before.call][sdk.agent.seam.before.show][sdk.agent.seam.before.again]", async () => {
  const queries: string[] = [];
  const inference = createInferenceScripted({ script: ["Paris.", "Rome."] });
  const librarian = defineAgent({
    id: "librarian",
    systemPrompt: "Answer from the passages.",
    conversation: "open",
    modules: [kb],
    before: ({ state, cause }) => {
      const found = kb.ops.search.outcome(cause);
      if (found) {
        return { show: found.ok ? found.output.passages.join("\n") : "(none)" };
      }
      return { call: kb.ops.search.issue({ query: lastUserText(state) }) };
    },
  });
  await using runtime = createLocalRuntime({
    ports: {
      inference,
      kb: kb.adapter({
        search: ({ query }) => {
          queries.push(query);
          return { ok: true, output: { passages: [`About ${query}`] } };
        },
      }),
    },
  });
  // No tools: the agent lists the tools port's first, and still retrieves.
  const { runId } = await runtime.run(librarian, { input: "France?" });
  await runtime.send(runId, "Italy?");
  const { reply } = await runtime.run(runId);
  expect(reply).toBe("Rome.");
  expect(queries).toEqual(["France?", "Italy?"]);
  const shown = inference.requests.map((r) => r.turns.map((t) => textOf(t)));
  // A request sends consecutive user turns as one.
  expect(shown[0]).toEqual(["France?\nAbout France?"]);
  expect(shown[1]?.at(-1)).toBe("Italy?\nAbout Italy?");
});

const budget = defineModule({
  name: "budget",
  events: { raised: type({ principal: "string", tokens: "number" }) },
});
const Exceeded = definePayload(
  "budget.exceeded",
  type({ spent: "number", limit: "number" }),
);
const LIMIT = 30;

test("`before` returning `ask` opens an `answer` gate with that request and the request waits; asked again with the gate's answer (`ctx.answer`) it decides afresh, and the module events it returns as `record` are appended; a message that arrives during the hold joins the conversation the held request sends [sdk.agent.seam.before.ask][sdk.agent.seam.before.record][sdk.agent.seam.before.hold-message][sdk.agent.seam.before.again]", async () => {
  const agent = defineAgent({
    id: "frugal",
    systemPrompt: "Be brief.",
    conversation: "open",
    modules: [budget],
    config: { limit: LIMIT },
    before: ({ state, answer, config }) => {
      if (answer?.content === "Stop.") {
        return { fail: { message: "budget not raised", code: "budget" } };
      }
      if (answer) {
        const raise = {
          principal: answer.principal ?? "",
          tokens: config.limit,
        };
        return { record: [budget.events.raised.append(raise)] };
      }
      const used = totalUsage(state);
      const spent = used.input + used.output;
      const limit = config.limit * (1 + budget.read(state).raised.length);
      return spent >= limit
        ? { ask: Exceeded.make({ spent, limit }) }
        : undefined;
    },
  });
  await using runtime = createLocalRuntime({
    script: ["One.", say("Two.", { usage: { input: 20 } }), "Three."],
  });
  const { runId } = await runtime.run(agent, { input: "Count." });
  await runtime.send(runId, "Again.");
  await runtime.run(runId);
  await runtime.send(runId, "Once more.");
  const held = await runtime.run(runId);
  const [gate] = held.gates;
  expect(held.waitingOn).toBe("answer");
  expect(Exceeded.read(gate?.request)).toEqual({ spent: 40, limit: LIMIT });
  // A message sent during the hold joins the conversation the model reads.
  await runtime.send(runId, "Please.");
  await runtime.answer(gate, { content: "Raise it.", principal: "pat" });
  const done = await runtime.run(runId);
  expect(done.reply).toBe("Three.");
  expect(budget.read(done.state).raised).toEqual([
    { principal: "pat", tokens: 30 },
  ]);
  expect(lastUserText(done.state)).toBe("Please.");
});

const deploy = defineTool({
  name: "deploy",
  input: type({ env: "string" }),
  handler: ({ env }) => `deployed to ${env}`,
});
const asking = createAccessStatic({
  rules: [{ action: "tool:deploy", resource: "*", decision: "ask" }],
});
const deployer = defineAgent({
  id: "deployer",
  systemPrompt: "Deploy.",
  tools: [deploy],
  gateTimeoutMs: 86_400_000,
});

test("with `gateTimeoutMs`, an approval gate carries `expiresAt`, and one nobody answers by then is cleared and its call answered `The request to run <name> was not answered in time.` [gate.stops-waiting][sdk.person.gate-timeout][sdk.agent.gate-timeout]", async () => {
  await using runtime = createLocalRuntime({
    ...virtualTime("2026-03-02T09:00:00Z"),
    tools: [deploy],
    ports: { access: asking },
    script: [callTool("deploy", { env: "prod" }), "Not deployed."],
  });
  const {
    runId,
    gates: [gate],
  } = await runtime.run(deployer, { input: "Ship." });
  expect(gate?.expiresAt).toBe("2026-03-03T09:00:00.000Z");
  for await (const event of runtime.watch(runId)) void event;
  const done = await runtime.run(runId);
  expect(done.status).toBe("completed");
  expect(done.gates).toEqual([]);
  expect(toolResults(done.state).map((r) => r.text)).toEqual([
    "The request to run deploy was not answered in time.",
  ]);
});

test("the `gateTimeoutMs` timer is cleared when its gate is answered [sdk.agent.gate-timeout.answered]", async () => {
  await using runtime = createLocalRuntime({
    tools: [deploy],
    ports: { access: asking },
    script: [callTool("deploy", { env: "prod" }), "Deployed."],
  });
  const {
    runId,
    gates: [gate],
  } = await runtime.run(deployer, { input: "Ship." });
  await runtime.answer(gate, { decision: "approved", principal: "pat" });
  const done = await runtime.run(runId);
  expect(done.reply).toBe("Deployed.");
  expect(done.state.timers).toEqual([]);
});

const session = defineModule({
  name: "session",
  inputs: { closed: type({ reason: "string" }) },
});

test("an open conversation with `until` completes, once `until(ctx)` holds, with the last reply's text [readers.agent-output][readers.report.output][sdk.agent.seam.until.completes]", async () => {
  const chat = defineAgent({
    id: "chat",
    systemPrompt: "Chat.",
    modules: [session],
    conversation: {
      until: ({ state }) => session.read(state).closed.length > 0,
    },
  });
  await using runtime = createLocalRuntime({ script: ["Hi.", "Bye."] });
  const { runId, waitingOn } = await runtime.run(chat, { input: "Hello." });
  expect(waitingOn).toBe("message");
  await runtime.send(runId, "That is all.");
  await runtime.run(runId);
  await runtime.push(
    runId,
    session.inputs.closed({ reason: "done" }, { id: "1" }),
  );
  const done = await runtime.run(runId);
  expect(done.status).toBe("completed");
  expect(done.output).toBe("Bye.");
});
