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

// A run whose call of the run tool `review` has started its child, and which
// goes on in a version that has these tools instead.
function changed(
  tools: NonNullable<Parameters<typeof defineAgent>[0]["tools"]>,
): {
  r: ReturnType<typeof running>;
  childRunId: string;
} {
  let version = lead(board, {});
  const director: Director = {
    ref: version.ref,
    hash: version.hash,
    decide: (state, cause) => version.decide(state, cause),
  };
  const r = running(director, "Review this.");
  const answer = (kind: string, output: unknown): void => {
    const intent = r.events.findLast((e) => e.kind === kind);
    if (intent === undefined) throw new Error(`no ${kind}`);
    const { intentId } = intent.data as { intentId: string };
    r.outcome(intentId, { ok: true, output });
  };
  const turn = assistant({ id: "c1", name: "review", arguments: {} });
  answer("intent.inference.complete", { turn, usage, stopReason: "tool-use" });
  answer("intent.access.decide", { decision: "allow" });
  version = defineAgent({ id: "lead", systemPrompt: "Go.", source, tools });
  return { r, childRunId: Object.keys(r.state().children)[0] ?? "" };
}

const plain = { name: "review", description: "Reviews", inputSchema: {} };
const other = { ...plain, name: "other" };
const completed = { status: "completed", output: { ref: "text:fine" } };
const failed = { status: "failed", error: { message: "no quorum" } };

test.each([
  ["completed", "starts no run any more", [plain], completed, "fine"],
  ["completed", "is gone", [other], completed, "fine"],
  ["completed", "is gone with all tools", [], completed, "fine"],
  ["failed", "starts no run any more", [plain], failed, "no quorum"],
  ["failed", "is gone", [other], failed, "no quorum"],
] as const)(
  "a child that %s once its tool %s answers the call that waits, and the model is asked",
  (status, _tool, tools, end, said) => {
    const { r, childRunId } = changed([...tools]);
    const { head } = r.state();
    r.input({
      kind: "input.childEnded",
      data: { inputId: "i1", childRunId, end },
    });
    const text = status === "failed" ? `review failed: ${said}` : said;
    const result = {
      type: "tool_result",
      callId: "c1",
      content: [{ type: "text", text }],
    };
    expect(r.events.slice(head + 1)).toMatchObject([
      { kind: "turn.appended", data: { turn: { content: [result] } } },
      { kind: "intent.inference.complete" },
    ]);
  },
);
