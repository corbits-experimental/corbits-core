// `extend`: one director around another, with its hash, tools and modules
// derived, on a local runtime.

import { expect, test } from "bun:test";
import { agent, defineModule, extend, tool } from "@corbits-experimental/core";
import { plan } from "@corbits-experimental/core/plan";
import { testRuntime } from "@corbits-experimental/core/testing";
import type { Cause } from "@corbits-experimental/core-protocol";
import { type } from "arktype";

const transfer = tool({
  name: "transfer",
  description: "Hand the customer to billing.",
  run: () => "Transferred.",
});
const invoices = tool({
  name: "invoices",
  run: () => "One open invoice.",
});
const triage = agent({
  name: "triage",
  instructions: "Route the customer.",
  tools: [transfer],
  conversation: true,
});
const billing = agent({
  name: "billing",
  instructions: "Answer billing questions.",
  tools: [invoices],
  conversation: true,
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
  await using app = testRuntime({
    replies: [transfer.calls(), "Billing here.", "You owe 5 EUR."],
  });
  expect(desk.ref).toBe("desk");
  expect(desk.tools?.map((t) => t.name)).toEqual(["transfer", "invoices"]);
  expect(desk.modules?.map((m) => m.name)).toEqual(["handoff"]);
  const { runId, reply } = await app.operator.run(desk, { input: "My bill?" });
  expect(reply).toBe("Billing here.");
  await app.operator.send(runId, "How much?");
  const { state } = await app.operator.run(runId);
  expect(handoff.read(state).switched).toEqual([{ to: "billing" }]);
  expect(
    app.asked.map((r) => [r.options?.systemPrompt, r.tools.map((t) => t.name)]),
  ).toEqual([
    ["Route the customer.", ["transfer"]],
    ["Answer billing questions.", ["invoices"]],
    ["Answer billing questions.", ["invoices"]],
  ]);
});

test("a layer's own timer comes back to it by name, and never reaches the director it wraps [sdk.extend.context.id][sdk.extend.context.mine][sdk.extend.inner]", async () => {
  const seen: string[] = [];
  const flow = plan({ name: "flow" }, (p) => {
    p.wait("rest", "1s");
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
  await using app = testRuntime({
    now: "2026-03-02T09:00:00Z",
  });
  const done = await app.operator.run(nudged, { input: "x" });
  expect(done.status).toBe("completed");
  expect(seen).toEqual(["ping"]);
  expect(nudged.hash).not.toBe(flow.hash);
});
