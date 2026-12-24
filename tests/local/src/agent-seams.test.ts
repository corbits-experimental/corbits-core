// The agent's seams run by a runtime: retrieval before each model call, a
// token budget that asks a person, approval deadlines and an open
// conversation a module's input ends.

import { expect, test } from "bun:test";
import { createAccessStatic } from "@corbits-experimental/core-adapter-access-static";
import {
  agent,
  defineModule,
  extend,
  lastReply,
  textOf,
  tool,
  toolResults,
  totalUsage,
  type RunState,
} from "@corbits-experimental/core";
import { says, testRuntime } from "@corbits-experimental/core/testing";
import { definePayload, textRef } from "@corbits-experimental/core-protocol";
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
  const librarian = agent({
    name: "librarian",
    instructions: "Answer from the passages.",
    // It lists the tools port's first, and still retrieves.
    tools: "port",
    conversation: true,
    modules: [kb],
    before: ({ state, cause }) => {
      const found = kb.ops.search.outcome(cause);
      if (found) {
        return { show: found.ok ? found.output.passages.join("\n") : "(none)" };
      }
      return { call: kb.ops.search.issue({ query: lastUserText(state) }) };
    },
  });
  await using app = testRuntime({
    replies: ["Paris.", "Rome."],
    adapters: {
      kb: kb.adapter({
        search: ({ query }) => {
          queries.push(query);
          return { ok: true, output: { passages: [`About ${query}`] } };
        },
      }),
    },
  });
  const { runId } = await app.operator.run(librarian, { input: "France?" });
  await app.operator.send(runId, "Italy?");
  const { reply } = await app.operator.run(runId);
  expect(reply).toBe("Rome.");
  expect(queries).toEqual(["France?", "Italy?"]);
  const shown = app.asked.map((r) => r.turns.map((t) => textOf(t)));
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
  const frugal = agent({
    name: "frugal",
    instructions: "Be brief.",
    conversation: true,
    modules: [budget],
    config: { limit: LIMIT },
    before: ({ state, answer, config }) => {
      if (answer?.content === "Stop.") {
        return { fail: { message: "budget not raised", code: "budget" } };
      }
      if (answer) {
        const { principal = "" } = answer;
        const raised = { principal, tokens: config.limit };
        return { record: [budget.events.raised.append(raised)] };
      }
      const used = totalUsage(state);
      const spent = used.input + used.output;
      const limit = config.limit * (1 + budget.read(state).raised.length);
      return spent >= limit
        ? { ask: Exceeded.make({ spent, limit }) }
        : undefined;
    },
  });
  await using app = testRuntime({
    replies: ["One.", says("Two.", { usage: { input: 20 } }), "Three."],
  });
  const { runId } = await app.operator.run(frugal, { input: "Count." });
  await app.operator.send(runId, "Again.");
  await app.operator.run(runId);
  await app.operator.send(runId, "Once more.");
  const held = await app.operator.run(runId);
  const [gate] = held.gates;
  expect(held.waitingOn).toBe("answer");
  expect(Exceeded.read(gate?.request)).toEqual({ spent: 40, limit: LIMIT });
  // A message sent during the hold joins the conversation the model reads,
  // and the model is asked nothing while the gate is open.
  await app.operator.send(runId, "Please.");
  expect((await app.operator.run(runId)).waitingOn).toBe("answer");
  expect(app.asked).toHaveLength(2);
  await app.operator.answer(gate, { content: "Raise it.", principal: "pat" });
  const done = await app.operator.run(runId);
  expect(app.asked).toHaveLength(3);
  expect(done.reply).toBe("Three.");
  expect(budget.read(done.state).raised).toEqual([
    { principal: "pat", tokens: 30 },
  ]);
  expect(lastUserText(done.state)).toBe("Please.");
});

const deploy = tool({
  name: "deploy",
  input: type({ env: "string" }),
  run: ({ env }) => `deployed to ${env}`,
});
const asking = createAccessStatic({
  rules: [{ action: "tool:deploy", resource: "*", decision: "ask" }],
});
const deployer = agent({
  name: "deployer",
  instructions: "Deploy.",
  tools: [deploy],
  gateTimeoutMs: 86_400_000,
});

test("with `gateTimeoutMs`, an approval gate carries `expiresAt`, and one nobody answers by then is cleared and its call answered `The request to run <name> was not answered in time.` [gate.stops-waiting][sdk.person.gate-timeout][sdk.agent.gate-timeout]", async () => {
  await using app = testRuntime({
    now: "2026-03-02T09:00:00Z",
    access: asking,
    replies: [deploy.calls({ env: "prod" }), "Not deployed."],
  });
  const {
    runId,
    gates: [gate],
  } = await app.operator.run(deployer, { input: "Ship." });
  expect(gate?.expiresAt).toBe("2026-03-03T09:00:00.000Z");
  await app.pass("24h");
  const done = await app.operator.run(runId);
  expect(done.status).toBe("completed");
  expect(done.gates).toEqual([]);
  expect(toolResults(done.state).map((r) => r.text)).toEqual([
    "The request to run deploy was not answered in time.",
  ]);
});

test("the `gateTimeoutMs` timer is cleared when its gate is answered [sdk.agent.gate-timeout.answered]", async () => {
  await using app = testRuntime({
    access: asking,
    replies: [deploy.calls({ env: "prod" }), "Deployed."],
  });
  const {
    runId,
    gates: [gate],
  } = await app.operator.run(deployer, { input: "Ship." });
  await app.operator.answer(gate, { decision: "approved", principal: "pat" });
  const done = await app.operator.run(runId);
  expect(done.reply).toBe("Deployed.");
  expect(done.state.timers).toEqual([]);
});

const session = defineModule({
  name: "session",
  inputs: { closed: type({ reason: "string" }) },
});

test("a conversation a layer completes with the last reply's text, once a module's input closes it, ends with that output [readers.report.output]", async () => {
  const chat = agent({
    name: "chat",
    instructions: "Chat.",
    conversation: true,
  });
  const closing = extend(chat, {
    id: "closing",
    modules: [session],
    decide: ({ state, cause, inner }) =>
      session.inputs.closed.read(cause)
        ? [{ type: "complete", output: textRef(lastReply(state) ?? "") }]
        : inner(),
  });
  await using app = testRuntime({ replies: ["Hi.", "Bye."] });
  const { runId, waitingOn } = await app.operator.run(closing, {
    input: "Hello.",
  });
  expect(waitingOn).toBe("message");
  await app.operator.send(runId, "That is all.");
  expect((await app.operator.run(runId)).output).toBeUndefined();
  await app.operator.push(
    runId,
    session.inputs.closed({ reason: "done" }, { id: "1" }),
  );
  const done = await app.operator.run(runId);
  expect(done.status).toBe("completed");
  expect(done.output).toBe("Bye.");
});

test("an agent's output is the text of its last reply, without what it thought or said beside an earlier call [readers.agent-output]", async () => {
  await using app = testRuntime({
    replies: [
      says("One moment.", { calls: [deploy.calls({ env: "prod" })] }),
      says("Deployed.", { thinking: "It worked." }),
    ],
  });
  const done = await app.operator.run(deployer, { input: "Ship." });
  expect(done.status).toBe("completed");
  expect(done.output).toBe("Deployed.");
});
