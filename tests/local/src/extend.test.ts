// `extend`: one director around another, with its hash, tools and modules
// derived, on a local runtime.

import { expect, test } from "bun:test";
import { createInferenceScripted } from "@corbits-experimental/core-adapter-inference-scripted";
import {
  callTool,
  createLocalRuntime,
  defineTool,
  virtualTime,
} from "@corbits-experimental/core-local";
import { defineModule, type Cause } from "@corbits-experimental/core-protocol";
import {
  defineAgent,
  defineWorkflow,
  extend,
  wait,
} from "@corbits-experimental/core";
import { type } from "arktype";

const transfer = defineTool({
  name: "transfer",
  description: "Hand the customer to billing.",
  handler: () => "Transferred.",
});
const invoices = defineTool({
  name: "invoices",
  handler: () => "One open invoice.",
});
const triage = defineAgent({
  id: "triage",
  systemPrompt: "Route the customer.",
  tools: [transfer],
  conversation: "open",
});
const billing = defineAgent({
  id: "billing",
  systemPrompt: "Answer billing questions.",
  tools: [invoices],
  conversation: "open",
});
const handoff = defineModule({
  name: "handoff",
  events: { switched: type({ to: "string" }) },
});

const transferred = (cause: Cause): boolean =>
  cause.type === "outcome" &&
  cause.intent.kind === "intent.tools.run" &&
  cause.intent.data.input.call.name === "transfer";

const desk = extend(triage, {
  id: "desk",
  ref: "desk",
  directors: [billing],
  modules: [handoff],
  decide: ({ state, cause, inner }) => {
    const moved = handoff.read(state).switched.length > 0;
    if (!moved && transferred(cause)) {
      const switched = handoff.events.switched.append({ to: "billing" });
      return [switched, ...inner(cause, billing)];
    }
    return inner(cause, moved ? billing : triage);
  },
});

test("a handoff between two agents: the prompt and tools change at the switch [sdk.extend.decides][sdk.extend.tools][sdk.extend.modules]", async () => {
  const inference = createInferenceScripted({
    script: [callTool("transfer"), "Billing here.", "You owe 5 EUR."],
  });
  await using runtime = createLocalRuntime({
    tools: [transfer, invoices],
    ports: { inference },
  });
  expect(desk.ref).toBe("desk");
  expect(desk.tools?.map((t) => t.name)).toEqual(["transfer", "invoices"]);
  expect(desk.modules?.map((m) => m.name)).toEqual(["handoff"]);
  const { runId, reply } = await runtime.run(desk, { input: "My bill?" });
  expect(reply).toBe("Billing here.");
  await runtime.send(runId, "How much?");
  const { state } = await runtime.run(runId);
  expect(handoff.read(state).switched).toEqual([{ to: "billing" }]);
  expect(
    inference.requests.map((r) => [
      r.options?.systemPrompt,
      r.tools.map((t) => t.name),
    ]),
  ).toEqual([
    ["Route the customer.", ["transfer"]],
    ["Answer billing questions.", ["invoices"]],
    ["Answer billing questions.", ["invoices"]],
  ]);
});

test("a layer's own timer comes back to it by name, and never reaches the director it wraps [sdk.extend.context.id][sdk.extend.context.mine][sdk.extend.inner]", async () => {
  const seen: string[] = [];
  const flow = defineWorkflow({
    id: "flow",
    steps: { rest: wait({ forMs: 1000 }) },
  });
  const nudged = extend(flow, {
    id: "nudge",
    decide: ({ cause, mine, id, inner }) => {
      if (mine !== undefined) seen.push(mine);
      if (cause.type !== "started") return inner();
      const at = "2026-03-02T09:00:00.500Z";
      return [
        {
          type: "append",
          event: { kind: "timer.set", data: { timerId: id("ping"), at } },
        },
        ...inner(),
      ];
    },
  });
  await using runtime = createLocalRuntime({
    ...virtualTime("2026-03-02T09:00:00Z"),
  });
  const done = await runtime.run(nudged, { input: "x" });
  expect(done.status).toBe("completed");
  expect(seen).toEqual(["ping"]);
  expect(nudged.hash).not.toBe(flow.hash);
});
