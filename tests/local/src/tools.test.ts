// Tools the directors carry, on a runtime that serves several directors.

import { expect, test } from "bun:test";
import { agent, tool, toolResults, workflow } from "@corbits-experimental/core";
import { calls, testRuntime } from "@corbits-experimental/core/testing";
import type { PortContext } from "@corbits-experimental/core-protocol";

const lookup = (answer: string) => tool({ name: "lookup", run: () => answer });

test("a run's tool call runs its own director's handler, not another's of the same name [sdk.agent.authorization.kept-apart]", async () => {
  const first = agent({
    name: "first",
    instructions: "x",
    tools: [lookup("first's")],
  });
  const second = agent({
    name: "second",
    instructions: "x",
    tools: [lookup("second's")],
  });
  await using app = testRuntime({
    replies: [calls("lookup"), "done"],
  });
  await app.operator.start(first, { input: "go" });
  const { state } = await app.operator.run(second, { input: "go" });
  expect(toolResults(state).map((result) => result.text)).toEqual(["second's"]);
});

test("an agent with no tools is offered none of another director's", async () => {
  const none = agent({ name: "none", instructions: "x" });
  const lister = agent({ name: "lister", instructions: "x", tools: "port" });
  const carrying = agent({
    name: "carrying",
    instructions: "x",
    tools: [tool({ name: "secret", run: () => "s" })],
  });
  await using app = testRuntime({ replies: ["done", "done"] });
  await app.operator.start(carrying, { input: "go" });
  await app.operator.run(none, { input: "go" });
  await app.operator.run(lister, { input: "go" });
  const offered = app.asked.map((r) => r.tools.map((t) => t.name));
  expect(offered).toEqual([[], []]);
});

test("a tool is called with a PortContext naming its run, the intent of the call, the director the run was started for, who started it and under which labels, with a reader of the run's bytes, and is not told the sigs its run was started with [run.port-calls.told][port.ops.context][run.sigs.kernel.port-call]", async () => {
  const seen: PortContext[] = [];
  const whoami = tool({
    name: "whoami",
    run: (_input, { context }) => {
      seen.push(context);
      return "noted";
    },
  });
  const asker = agent({
    name: "asker",
    instructions: "x",
    tools: [whoami],
  });
  await using app = testRuntime({
    replies: [calls("whoami"), "done"],
  });
  const labels = { team: "billing" };
  const { runId } = await app.operator.run(asker, {
    input: "go",
    principal: "ana",
    sigs: [{ key: "ed25519-ana", sig: "signed" }],
    labels,
  });
  expect(seen).toMatchObject([
    { runId, directorRef: asker.ref, principal: "ana", labels },
  ]);
  expect(JSON.stringify(seen)).not.toContain("sig");
  const [started] = await app.operator.events(runId);
  expect(started?.data).toMatchObject({ sigs: [{ key: "ed25519-ana" }] });
  const events = await app.operator.events(runId);
  const intent = events.find((e) => e.kind === "intent.tools.run");
  expect(intent?.data.intentId).toBeString();
  expect(seen[0]?.intentId).toBe(intent?.data.intentId ?? "");
  expect(seen[0]?.bytes.open).toBeFunction();
  expect(seen[0]).not.toHaveProperty("parentRunId");
});

test("a tool a child run calls is told, as `parentRunId`, the run that started the child [port.ops.context]", async () => {
  const seen: PortContext[] = [];
  const whoami = tool({
    name: "whoami",
    run: (_input, { context }) => {
      seen.push(context);
      return "noted";
    },
  });
  const helper = agent({
    name: "helper",
    instructions: "x",
    tools: [whoami],
  });
  const lead = workflow({
    name: "lead",
    version: "1",
    uses: [helper],
    *run(flow) {
      return yield* flow.child(helper, "go");
    },
  });
  await using app = testRuntime({
    replies: [calls("whoami"), "done"],
  });
  const { runId, state } = await app.operator.run(lead, { input: "go" });
  const [child] = Object.values(state.children);
  expect(seen).toMatchObject([
    { runId: child?.childRunId, directorRef: helper.ref, parentRunId: runId },
  ]);
});

test("a tool's object result is sent to the model as a text block of its JSON text [port.shape.result-content.json]", async () => {
  const stock = { sku: "a1", units: 2 };
  const stocked = agent({
    name: "stocked",
    instructions: "x",
    tools: [tool({ name: "stock", run: () => stock })],
  });
  await using app = testRuntime({ replies: [calls("stock"), "done"] });
  await app.operator.run(stocked, { input: "go" });
  const sent = app.asked.at(-1)?.turns.flatMap((t) => t.content);
  expect(sent?.filter((block) => block.type === "tool_result")).toEqual([
    {
      type: "tool_result",
      callId: "call-1",
      content: [{ type: "text", text: JSON.stringify(stock) }],
    },
  ]);
});
