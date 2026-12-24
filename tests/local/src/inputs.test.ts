// What a local runtime lists and refuses beyond driving runs: the gates of
// every live run, children's included, and the mistakes it would otherwise
// accept silently; and the executor it is given.

import { expect, test } from "bun:test";
import { createAccessStatic } from "@corbits-experimental/core-adapter-access-static";
import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import {
  agent,
  memory,
  pending,
  tool,
  workflow,
} from "@corbits-experimental/core";
import { calls, testRuntime } from "@corbits-experimental/core/testing";
import {
  toolResults,
  type Inbox,
  type Tools,
} from "@corbits-experimental/core-protocol";

const greeter = agent({ name: "greeter", instructions: "Greet." });
const ask = tool({ name: "ask", run: () => pending("ok?") });
const asking = agent({
  name: "asking",
  instructions: "Ask.",
  tools: [ask],
});

test("gates lists a child's open gate beside its parent, as the hub does, and one run's tree on request [gate.open-gates.given]", async () => {
  const deploy = tool({ name: "deploy", run: () => "ok" });
  const deployer = agent({
    name: "deployer",
    instructions: "Deploy.",
    tools: [deploy],
  });
  const release = workflow({
    name: "release",
    version: "1",
    uses: [deployer],
    *run(flow) {
      return yield* flow.child(deployer, "ship");
    },
  });
  const rule = {
    action: "tool:deploy",
    resource: "*",
    decision: "ask",
  } as const;
  await using app = testRuntime({
    replies: [deploy.calls(), "Deployed."],
    access: createAccessStatic({ rules: [rule] }),
  });
  const waiting = await app.operator.run(release, {
    input: "ship",
    runId: "rel",
  });
  expect(waiting.state.gates).toEqual([]);
  expect(waiting.waitingOn).toBe("answer");
  const [open, ...more] = await app.operator.gates();
  expect(more).toEqual([]);
  expect(open).toMatchObject({
    parentRunId: "rel",
    directorRef: "deployer",
    type: "approval",
  });
  expect(waiting.gates).toEqual(await app.operator.gates());
  expect(await app.operator.gates({ runId: waiting.runId })).toEqual([
    ...waiting.gates,
  ]);
  const other = await app.operator.start(greeter, { input: "hi" });
  expect(await app.operator.gates({ runId: other })).toEqual([]);
  await app.operator.answer(open, { decision: "approved" });
  expect((await app.operator.run(waiting.runId)).status).toBe("completed");
  expect(await app.operator.gates()).toEqual([]);
});

test("the silent mistakes are refused: an ended run, an empty reason, input beside trigger, a start after dispose [input.cancel-input.refused]", async () => {
  const app = testRuntime({ replies: ["hello"] });
  const { runId } = await app.operator.run(greeter, {
    input: "hi",
    runId: "done",
  });
  await expect(app.operator.send(runId, "more?")).rejects.toMatchObject({
    code: "run-ended",
    message: "run done has ended",
  });
  await expect(app.operator.cancel(runId, { reason: "" })).rejects.toThrow(
    "reason must be non-empty",
  );
  const both = { input: "hi", trigger: { type: "manual", payload: 1 } };
  await expect(app.operator.start(greeter, both as never)).rejects.toThrow(
    "give input or trigger, not both",
  );
  await app[Symbol.asyncDispose]();
  await expect(app.operator.start(greeter, { input: "hi" })).rejects.toThrow(
    "the runtime is closed, and start would reach nobody",
  );
});

test("a second answer to a gate already answered is refused until the run takes the first [input.push.answer-queued]", async () => {
  await using app = testRuntime({
    replies: [ask.calls(), "They said yes."],
  });
  const {
    runId,
    gates: [row],
  } = await app.operator.run(asking, { input: "go" });
  await app.operator.answer(row, { content: "yes" });
  await expect(
    app.operator.answer(row, { content: "no" }),
  ).rejects.toMatchObject({
    code: "not-found",
    message: `no open gate ${row?.gateId ?? ""} on run ${runId}: an answer to it is already queued`,
  });
  const ran = await app.operator.run(runId);
  expect(toolResults(ran.state).map((result) => result.text)).toEqual(["yes"]);
});

test("a node that authenticates no one leaves an answer's `principal` as sent, and the input's envelope `actor` is the executor that appended it, never the person [gate.principal.as-sent][id.principal.not-actor]", async () => {
  await using app = testRuntime({
    replies: [ask.calls(), "They said yes."],
    executorId: "mine",
  });
  const { runId, gates } = await app.operator.run(asking, { input: "go" });
  await app.operator.answer(gates[0], { content: "yes", principal: "pat" });
  await app.operator.run(runId);
  const events = await app.operator.events(runId);
  const answer = events.find((event) => event.kind === "input.answer");
  expect(answer?.data.answer).toEqual({ content: "yes", principal: "pat" });
  expect(answer?.actor.executorId).toBe("mine");
});

test("a runtime runs its runs on the executor its factory makes", async () => {
  const made: string[] = [];
  const ran: string[] = [];
  await using app = testRuntime({
    executorId: "mine",
    executor: ({ executorId }) => {
      made.push(executorId);
      return {
        run: (runId) => {
          ran.push(runId);
          return Promise.resolve({ status: "idle", head: 1 });
        },
        stop: () => Promise.resolve(),
      };
    },
  });
  const report = await app.operator.run(greeter, { input: "hi" });
  expect(report.status).toBe("running");
  expect([made, ran]).toEqual([["mine"], [report.runId]]);
});

test("a given tools port runs beside the tools the agent carries", async () => {
  const own = tool({ name: "own", run: () => "mine" });
  const theirs = { name: "theirs", description: "", inputSchema: {} };
  const port: Tools = {
    list: () => Promise.resolve({ ok: true, output: { tools: [theirs] } }),
    run: ({ call }) =>
      Promise.resolve({
        ok: true,
        output: {
          result: { callId: call.id, content: `port ran ${call.name}` },
        },
      }),
  };
  const both = agent({
    name: "both",
    instructions: "Use both.",
    tools: [own, theirs],
  });
  await using app = testRuntime({
    replies: [own.calls(), calls("theirs"), "Done."],
    adapters: { tools: port },
  });
  const ran = await app.operator.run(both, { input: "go" });
  expect(toolResults(ran.state).map((result) => result.text)).toEqual([
    "mine",
    "port ran theirs",
  ]);
});

test("an inbox given as a class instance keeps its methods", async () => {
  class Queue implements Inbox {
    private readonly inner = createInboxMemory();
    push(...args: Parameters<Inbox["push"]>) {
      return this.inner.push(...args);
    }
    pull(...args: Parameters<Inbox["pull"]>) {
      return this.inner.pull(...args);
    }
    ack(...args: Parameters<Inbox["ack"]>) {
      return this.inner.ack(...args);
    }
    waiting(...args: Parameters<Inbox["waiting"]>) {
      return this.inner.waiting(...args);
    }
    listen(...args: Parameters<Inbox["listen"]>) {
      return this.inner.listen(...args);
    }
    delete(...args: Parameters<Inbox["delete"]>) {
      return this.inner.delete(...args);
    }
    close(...args: Parameters<Inbox["close"]>) {
      return this.inner.close(...args);
    }
  }
  await using app = testRuntime({
    replies: ["Hello!"],
    stores: { ...memory(), inbox: new Queue() },
  });
  const ran = await app.operator.run(greeter, { input: "hi" });
  expect(ran.output).toBe("Hello!");
});
