// The tagline workflow end to end: children started and reported by
// @corbits-experimental/core-local, asserted on every run's folded state.

import { expect, test } from "bun:test";
import { createMessagingMemory } from "@corbits-experimental/core-adapter-messaging-memory";
import { createLocalRuntime } from "@corbits-experimental/core-local";
import { runTree, wordCountTool } from "./support.ts";
import {
  PUBLISHED,
  publishTool,
  SCRIPT,
  STUBBORN_SCRIPT,
  taglineWorkflow,
  TRIGGER,
} from "./tagline-workflow.ts";

test("converges in two child iterations and publishes", async () => {
  const published: string[] = [];
  await using runtime = createLocalRuntime({
    tools: [wordCountTool, publishTool(published)],
    script: SCRIPT,
  });
  const { runId, state } = await runtime.run(taglineWorkflow, {
    trigger: TRIGGER,
  });
  expect(state.status.status).toBe("completed");
  expect(state.steps["revise"]?.phase).toBe("completed");
  expect(state.steps["publish"]?.phase).toBe("completed");
  expect(state.steps["giveUp"]?.phase).toBe("skipped");
  const iterations = Object.values(state.children);
  expect(iterations.map((c) => c?.status)).toEqual(["completed", "completed"]);
  // The parent, two iterations and the agent inside each: all ended.
  const tree = await runTree(runtime, runId);
  expect(tree).toHaveLength(5);
  expect(tree.every((s) => s.status.status === "completed")).toBe(true);
  expect(published).toEqual([PUBLISHED]);
});

test("a loop that never converges escalates instead of publishing", async () => {
  const published: string[] = [];
  const messaging = createMessagingMemory();
  await using runtime = createLocalRuntime({
    tools: [wordCountTool, publishTool(published)],
    script: STUBBORN_SCRIPT,
    ports: { messaging },
  });
  const { state } = await runtime.run(taglineWorkflow, { trigger: TRIGGER });
  expect(state.status.status).toBe("completed");
  expect(state.steps["revise"]?.phase).toBe("routed");
  expect(state.steps["giveUp"]?.phase).toBe("completed");
  expect(Object.keys(state.children)).toHaveLength(4);
  expect(published).toEqual([]);
  expect(messaging.sent.map((m) => m.to)).toEqual(["editor@example.com"]);
  expect(messaging.sent[0]?.payload).toEqual(TRIGGER.payload);
});
