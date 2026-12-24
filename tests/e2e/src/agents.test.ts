// Each agent of agent-directors.ts run end to end in a runtime of one
// process, asserted on the folded RunState.

import { expect, test } from "bun:test";
import { runtime } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";
import {
  approvalAnswer,
  auditAgent,
  auditReplies,
  DEFAULT_OFFERING,
  multiProviderAgent,
  offeringMessage,
  payloadAgent,
  quickstartAgent,
  requestApproval,
  richToolAgent,
} from "./agent-directors.ts";

test("quickstart: one exchange, one inference", async () => {
  await using app = testRuntime({ replies: ["hi there"] });
  const { state, output } = await app.operator.run(quickstartAgent, {
    input: "hello",
  });
  expect(state.status.status).toBe("completed");
  expect(state.conversation.map((e) => e.turn.role)).toEqual([
    "user",
    "assistant",
  ]);
  expect(state.usage.inferences).toBe(1);
  expect(output).toBe("hi there");
});

test("audit-log: a tool call round trip leaves nothing in flight", async () => {
  await using app = testRuntime({ replies: auditReplies("one two three") });
  const { state } = await app.operator.run(auditAgent, {
    input: "one two three",
  });
  expect(state.status.status).toBe("completed");
  expect(state.inFlight).toEqual([]);
  expect(state.usage.assistantTurns).toBe(2);
  const result = state.conversation[2]?.turn.content[0];
  expect(result?.type === "tool_result" && result.content).toEqual([
    { type: "text", text: "3" },
  ]);
});

test("rich-tool: a pending result parks the run on a gate until signalled", async () => {
  await using app = testRuntime({
    replies: [requestApproval.calls({ action: "ship" }), "shipped"],
  });
  const { operator } = app;
  const {
    runId,
    gates: [row],
  } = await operator.run(richToolAgent, { input: "ship it" });
  expect(row?.type).toBe("answer");
  expect(row?.request).toEqual({ action: "ship" });
  if (row === undefined) throw new Error("no gate");
  await operator.push(runId, approvalAnswer(row.gateId));
  const ran = await operator.run(runId);
  expect(ran.status).toBe("completed");
  expect(ran.gates).toEqual([]);
});

test("structured-payload: the message payload is the user turn, under its sender", async () => {
  await using app = testRuntime({ replies: ["confirmed"] });
  const { operator } = app;
  const waiting = await operator.run(payloadAgent, {
    trigger: { type: "inbox", payload: null },
  });
  expect(waiting.state.conversation).toEqual([]);
  await operator.push(waiting.runId, offeringMessage(DEFAULT_OFFERING));
  const { status, state } = await operator.run(waiting.runId);
  expect(status).toBe("completed");
  const first = state.conversation[0]?.turn.content[0];
  const text = first?.type === "text" ? first.text : "";
  const [from, payload = ""] = text.split("\n\n");
  expect(from).toBe("From: merchant@example.com");
  expect(JSON.parse(payload)).toEqual({
    type: "offering.request",
    body: DEFAULT_OFFERING,
  });
});

test("multi-provider: the served source is recorded per turn", async () => {
  // Its models are its own, so the runtime is given none.
  await using app = runtime();
  const agent = multiProviderAgent();
  const run = async (input: string) =>
    (await app.operator.run(agent, { input })).state;
  // One after another, so each source's script is read in order.
  const states = [
    await run("short"),
    await run("x".repeat(100)),
    await run("short again"),
  ];
  expect(states.map((s) => s.status.status)).toEqual([
    "completed",
    "completed",
    "completed",
  ]);
  // The third run's cheap call failed and the smart source answered it.
  expect(states.map((s) => s.usage.last?.source.sourceId)).toEqual([
    "cheap",
    "smart",
    "smart",
  ]);
});
