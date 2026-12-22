// What a local runtime lists and refuses beyond driving runs: the gates of
// every live run, children's included, and the mistakes it would otherwise
// accept silently; and the executor it is given.

import { expect, test } from "bun:test";
import { createAccessStatic } from "@corbits-experimental/core-adapter-access-static";
import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import { callTool } from "@corbits-experimental/core-adapter-inference-scripted";
import {
  createLocalRuntime,
  defineTool,
  runLocal,
} from "@corbits-experimental/core-local";
import {
  toolResults,
  type Inbox,
  type Tools,
} from "@corbits-experimental/core-protocol";
import { defineAgent, defineWorkflow, run } from "@corbits-experimental/core";

const agent = defineAgent({ id: "greeter", systemPrompt: "Greet." });
const askTool = defineTool({
  name: "ask",
  handler: () => ({ pending: { request: "ok?" } }),
});
const asking = defineAgent({
  id: "asking",
  systemPrompt: "Ask.",
  tools: [askTool],
});

test("gates lists a child's open gate beside its parent, as the hub does, and one run's tree on request [gate.open-gates.given]", async () => {
  const deploy = { name: "deploy", description: "", inputSchema: {} };
  const deployer = defineAgent({
    id: "deployer",
    systemPrompt: "Deploy.",
    tools: [deploy],
  });
  const release = defineWorkflow({
    id: "release",
    steps: { ship: run(deployer) },
  });
  const rule = {
    action: "tool:deploy",
    resource: "*",
    decision: "ask",
  } as const;
  await using runtime = createLocalRuntime({
    script: [callTool("deploy"), "Deployed."],
    tools: [{ ...deploy, handler: () => "ok" }],
    ports: { access: createAccessStatic({ rules: [rule] }) },
  });
  const waiting = await runtime.run(release, { input: "ship", runId: "rel" });
  expect(waiting.state.gates).toEqual([]);
  expect(waiting.waitingOn).toBe("answer");
  const [open, ...more] = await runtime.gates();
  expect(more).toEqual([]);
  expect(open).toMatchObject({
    parentRunId: "rel",
    directorRef: "deployer",
    type: "approval",
  });
  expect(waiting.gates).toEqual(await runtime.gates());
  expect(await runtime.gates({ runId: waiting.runId })).toEqual([
    ...waiting.gates,
  ]);
  const other = await runtime.start(agent, { input: "hi" });
  expect(await runtime.gates({ runId: other })).toEqual([]);
  await runtime.answer(open, { decision: "approved" });
  expect((await runtime.run(waiting.runId)).status).toBe("completed");
  expect(await runtime.gates()).toEqual([]);
});

test("the silent mistakes are refused: an ended run, an empty reason, input beside trigger, a start after dispose [input.cancel-input.refused]", async () => {
  const runtime = createLocalRuntime({ script: ["hello"] });
  const { runId } = await runtime.run(agent, { input: "hi", runId: "done" });
  await expect(runtime.send(runId, "more?")).rejects.toMatchObject({
    failure: { code: "run-ended", message: "run done has ended" },
  });
  await expect(runtime.cancel(runId, { reason: "" })).rejects.toThrow(
    "reason must be non-empty",
  );
  const both = { input: "hi", trigger: { type: "manual", payload: 1 } };
  await expect(runtime.start(agent, both as never)).rejects.toThrow(
    "give input or trigger, not both",
  );
  await runtime[Symbol.asyncDispose]();
  await expect(runtime.start(agent, { input: "hi" })).rejects.toThrow(
    "the runtime is disposed",
  );
});

test("a second answer to a gate already answered is refused until the run takes the first [input.push.answer-queued]", async () => {
  await using runtime = createLocalRuntime({
    script: [callTool("ask"), "They said yes."],
  });
  const {
    runId,
    gates: [row],
  } = await runtime.run(asking, { input: "go" });
  await runtime.answer(row, { content: "yes" });
  await expect(runtime.answer(row, { content: "no" })).rejects.toMatchObject({
    failure: {
      code: "not-found",
      message: `no open gate ${row?.gateId ?? ""} on run ${runId}: an answer to it is already queued`,
    },
  });
  const ran = await runtime.run(runId);
  expect(toolResults(ran.state).map((result) => result.text)).toEqual(["yes"]);
});

test("a node that authenticates no one leaves an answer's `principal` as sent, and the input's envelope `actor` is the executor that appended it, never the person [gate.principal.as-sent][id.principal.not-actor]", async () => {
  await using runtime = createLocalRuntime({
    script: [callTool("ask"), "They said yes."],
    executorId: "mine",
  });
  const { runId, gates } = await runtime.run(asking, { input: "go" });
  await runtime.answer(gates[0], { content: "yes", principal: "pat" });
  await runtime.run(runId);
  const events = await runtime.events(runId);
  const answer = events.find((event) => event.kind === "input.answer");
  expect(answer?.data.answer).toEqual({ content: "yes", principal: "pat" });
  expect(answer?.actor.executorId).toBe("mine");
});

test("a runtime runs its runs on the executor its factory makes", async () => {
  const made: string[] = [];
  const ran: string[] = [];
  await using runtime = createLocalRuntime({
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
  const report = await runtime.run(agent, { input: "hi" });
  expect(report.status).toBe("running");
  expect([made, ran]).toEqual([["mine"], [report.runId]]);
});

test("a given tools port runs beside the tools the agent carries", async () => {
  const own = defineTool({ name: "own", handler: () => "mine" });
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
  const both = defineAgent({
    id: "both",
    systemPrompt: "Use both.",
    tools: [own, theirs],
  });
  await using runtime = createLocalRuntime({
    script: [callTool("own"), callTool("theirs"), "Done."],
    ports: { tools: port },
  });
  const ran = await runtime.run(both, { input: "go" });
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
  const ran = await runLocal(agent, {
    input: "hi",
    script: ["Hello!"],
    ports: { inbox: new Queue() },
  });
  expect(ran.output).toBe("Hello!");
});
