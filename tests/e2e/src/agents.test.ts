// Each agent of agent-directors.ts run end to end on @corbits-experimental/core-local, asserted
// on the folded RunState.

import { expect, test } from "bun:test";
import {
  createInferenceScripted,
  say,
} from "@corbits-experimental/core-adapter-inference-scripted";
import { createInferenceRouted } from "@corbits-experimental/core-adapter-kit";
import { createLocalRuntime, runLocal } from "@corbits-experimental/core-local";
import {
  approvalAnswer,
  approvalTool,
  auditAgent,
  auditScript,
  DEFAULT_OFFERING,
  multiProviderAgent,
  offeringMessage,
  payloadAgent,
  quickstartAgent,
  richToolAgent,
  SCRIPTS,
} from "./agent-directors.ts";
import { wordCountTool } from "./support.ts";

test("quickstart: one exchange, one inference", async () => {
  const { state, output } = await runLocal(quickstartAgent, {
    input: "hello",
    script: [say("hi there")],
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
  const { state } = await runLocal(auditAgent, {
    input: "one two three",
    script: auditScript("one two three"),
    tools: [wordCountTool],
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
  await using runtime = createLocalRuntime({
    tools: [approvalTool],
    script: [
      {
        content: [
          {
            type: "tool_call",
            id: "c1",
            name: "request_approval",
            arguments: { action: "ship" },
          },
        ],
        usage: { input: 1, output: 1 },
      },
      say("shipped"),
    ],
  });
  const {
    runId,
    gates: [row],
  } = await runtime.run(richToolAgent, { input: "ship it" });
  expect(row?.type).toBe("answer");
  expect(row?.request).toEqual({ action: "ship" });
  if (row === undefined) throw new Error("no gate");
  await runtime.push(runId, approvalAnswer(row.gateId));
  const ran = await runtime.run(runId);
  expect(ran.status).toBe("completed");
  expect(ran.gates).toEqual([]);
});

test("structured-payload: the message payload is the user turn, under its sender", async () => {
  await using runtime = createLocalRuntime({ script: [say("confirmed")] });
  const waiting = await runtime.run(payloadAgent, {
    trigger: { type: "inbox", payload: null },
  });
  expect(waiting.state.conversation).toEqual([]);
  await runtime.push(waiting.runId, offeringMessage(DEFAULT_OFFERING));
  const { status, state } = await runtime.run(waiting.runId);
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
  await using runtime = createLocalRuntime({
    ports: {
      inference: createInferenceRouted({
        adapters: {
          cheap: createInferenceScripted({ script: SCRIPTS["cheap"] ?? [] }),
          smart: createInferenceScripted({ script: SCRIPTS["smart"] ?? [] }),
        },
      }),
    },
  });
  const run = async (input: string) =>
    (await runtime.run(multiProviderAgent, { input })).state;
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
