// Tools the directors carry, on a runtime that serves several directors.

import { expect, test } from "bun:test";
import {
  callTool,
  createInferenceScripted,
} from "@corbits-experimental/core-adapter-inference-scripted";
import {
  createLocalRuntime,
  defineTool,
} from "@corbits-experimental/core-local";
import {
  toolResults,
  type PortContext,
} from "@corbits-experimental/core-protocol";
import { defineAgent, defineWorkflow, run } from "@corbits-experimental/core";

const lookup = (answer: string) =>
  defineTool({ name: "lookup", handler: () => answer });

test("a run's tool call runs its own director's handler, not another's of the same name [sdk.agent.authorization.kept-apart]", async () => {
  const first = defineAgent({
    id: "first",
    systemPrompt: "x",
    tools: [lookup("first's")],
  });
  const second = defineAgent({
    id: "second",
    systemPrompt: "x",
    tools: [lookup("second's")],
  });
  await using runtime = createLocalRuntime({
    script: [callTool("lookup"), "done"],
  });
  await runtime.start(first, { input: "go" });
  const { state } = await runtime.run(second, { input: "go" });
  expect(toolResults(state).map((result) => result.text)).toEqual(["second's"]);
});

test("an agent with no tools is offered none of another director's", async () => {
  const lister = defineAgent({ id: "lister", systemPrompt: "x" });
  const carrying = defineAgent({
    id: "carrying",
    systemPrompt: "x",
    tools: [defineTool({ name: "secret", handler: () => "s" })],
  });
  const inference = createInferenceScripted({ script: ["done"] });
  await using runtime = createLocalRuntime({ ports: { inference } });
  await runtime.start(carrying, { input: "go" });
  await runtime.run(lister, { input: "go" });
  const offered = inference.requests.map((r) => r.tools.map((t) => t.name));
  expect(offered).toEqual([[]]);
});

test("a tool is called with a PortContext naming its run, the intent of the call, the director the run was started for, who started it and under which labels, with a reader of the run's bytes, and is not told the sigs its run was started with [run.port-calls.told][port.ops.context][run.sigs.kernel.port-call]", async () => {
  const seen: PortContext[] = [];
  const whoami = defineTool({
    name: "whoami",
    handler: (_args, { context }) => {
      seen.push(context);
      return "noted";
    },
  });
  const agent = defineAgent({
    id: "asker",
    systemPrompt: "x",
    tools: [whoami],
  });
  await using runtime = createLocalRuntime({
    script: [callTool("whoami"), "done"],
  });
  const labels = { team: "billing" };
  const { runId } = await runtime.run(agent, {
    input: "go",
    principal: "ana",
    sigs: [{ key: "ed25519-ana", sig: "signed" }],
    labels,
  });
  expect(seen).toMatchObject([
    { runId, directorRef: agent.ref, principal: "ana", labels },
  ]);
  expect(JSON.stringify(seen)).not.toContain("sig");
  const [started] = await runtime.events(runId);
  expect(started?.data).toMatchObject({ sigs: [{ key: "ed25519-ana" }] });
  const events = await runtime.events(runId);
  const intent = events.find((e) => e.kind === "intent.tools.run");
  expect(intent?.data.intentId).toBeString();
  expect(seen[0]?.intentId).toBe(intent?.data.intentId ?? "");
  expect(seen[0]?.bytes.open).toBeFunction();
  expect(seen[0]).not.toHaveProperty("parentRunId");
});

test("a tool a child run calls is told, as `parentRunId`, the run that started the child [port.ops.context]", async () => {
  const seen: PortContext[] = [];
  const whoami = defineTool({
    name: "whoami",
    handler: (_args, { context }) => {
      seen.push(context);
      return "noted";
    },
  });
  const helper = defineAgent({
    id: "helper",
    systemPrompt: "x",
    tools: [whoami],
  });
  const lead = defineWorkflow({ id: "lead", steps: { help: run(helper) } });
  await using runtime = createLocalRuntime({
    script: [callTool("whoami"), "done"],
  });
  const { runId, state } = await runtime.run(lead, { input: "go" });
  const [child] = Object.values(state.children);
  expect(seen).toMatchObject([
    { runId: child?.childRunId, directorRef: helper.ref, parentRunId: runId },
  ]);
});

test("a tool's object result is sent to the model as a text block of its JSON text [port.shape.result-content.json]", async () => {
  const stock = { sku: "a1", units: 2 };
  const agent = defineAgent({
    id: "stocked",
    systemPrompt: "x",
    tools: [defineTool({ name: "stock", handler: () => stock })],
  });
  const script = [callTool("stock"), "done"];
  const inference = createInferenceScripted({ script });
  await using runtime = createLocalRuntime({ ports: { inference } });
  await runtime.run(agent, { input: "go" });
  const sent = inference.requests.at(-1)?.turns.flatMap((t) => t.content);
  expect(sent?.filter((block) => block.type === "tool_result")).toEqual([
    {
      type: "tool_result",
      callId: "call-1",
      content: [{ type: "text", text: JSON.stringify(stock) }],
    },
  ]);
});
