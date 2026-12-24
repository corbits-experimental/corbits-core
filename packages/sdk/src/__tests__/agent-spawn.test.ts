// An agent that offers a director as a tool decides as data
// (agent/decide.jsonl, agent/define.jsonl). What stays is TypeScript's own:
// the director's `directors`, and the reference's wording, which the rows
// match by code or by the parts the rule names.

import { expect, test } from "bun:test";
import {
  OutboundMessage,
  type Director,
} from "@corbits-experimental/core-protocol";
import { asTool, defineAgent } from "../internal/lower.ts";
import { assistant, source, usage } from "./agent-fixtures.ts";
import { running } from "./workflow-running.ts";

type Options = Omit<Parameters<typeof asTool>[1], "name" | "description">;
function lead(child: Director | { ref: string }, options: Partial<Options>) {
  const tool = asTool(child, {
    name: "review",
    description: "Ask a board",
    wait: true,
    ...options,
  } as never);
  return defineAgent({
    id: "lead",
    systemPrompt: "Go.",
    source,
    tools: [tool],
  });
}
const board = { ref: "board/legal" };

test("a held `Director` as a run tool's `child` is in the agent's `directors`; a child named `{ ref }` is not held [sdk.agent.run-tool.held]", () => {
  const child = defineAgent({ id: "board/legal", systemPrompt: "Review." });
  expect(lead(child, {}).directors).toEqual([child]);
  expect(lead(board, {}).directors).toBeUndefined();
});

test("`defineAgent` refuses a run tool's `scheduleToStartMs` that is not a positive integer in the reference's wording [sdk.agent.run-tool.schedule]", () => {
  expect(() => lead(board, { scheduleToStartMs: 0 })).toThrow(
    "agent lead: tool review: scheduleToStartMs must be a positive integer, got 0",
  );
});

test("a call whose arguments do not fit a run tool's `input` is answered in the reference's wording, `<tool>: <what does not fit>` [sdk.agent.run-tool.input]", () => {
  const r = running(lead(board, { input: OutboundMessage }), "Review this.");
  const intent = r.events.findLast(
    (e) => e.kind === "intent.inference.complete",
  );
  if (intent === undefined) throw new Error("no inference request");
  const { intentId } = intent.data as { intentId: string };
  const turn = assistant({ id: "c1", name: "review", arguments: { to: 5 } });
  r.outcome(intentId, {
    ok: true,
    output: { turn, usage, stopReason: "tool-use" },
  });
  expect(JSON.stringify(r.state().conversation)).toContain(
    '"text":"review: to must be',
  );
});
