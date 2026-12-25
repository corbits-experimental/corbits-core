// The leave a loop has for its child as its run goes on under another
// workflow: the corpus has the rows of a run step
// (conformance/workflow/decide/changed.jsonl), and a loop is answered the same.

import { expect, test } from "bun:test";
import {
  match,
  readVectors,
} from "@corbits-experimental/core-protocol/conformance";
import { WORKFLOW_SUBJECTS } from "../internal/conformance/subjects-workflow.ts";

interface Given {
  readonly workflow: { steps: Record<string, { run?: unknown }> };
  readonly log: { kind: string; data: object; causationId?: string }[];
  readonly cause: object;
}
const rows = readVectors<Given, unknown>("workflow/decide/changed.jsonl");
const decide = WORKFLOW_SUBJECTS["sdk.workflow.decide"]!;

// A row whose step `kid` is written as a loop, which asks as `loop-kid-1`.
function looped(id: string): { given: Given; answer: unknown } {
  const row = rows.find((one) => one.id === id)!;
  const written = JSON.stringify(row.given);
  const given = JSON.parse(
    written.replaceAll("run-kid-1", "loop-kid-1"),
  ) as Given;
  const { steps } = given.workflow;
  const kid = { loop: steps["kid"]?.run, while: "again", maxIterations: 3 };
  steps["kid"] = kid as object;
  const functions = { again: { fn: "const", value: true } };
  return {
    given: { ...given, registry: { functions } } as Given,
    answer: row.answer,
  };
}

test.each([
  ["with leave given fails", "a-child-approved-goes-where-it-goes-now"],
  [
    "whose gate is open fails, its gate cleared",
    "a-gate-for-a-child-is-cleared-by-a-change",
  ],
])("a loop %s as its run goes on under another workflow", (_name, id) => {
  const { given, answer } = looped(id);
  const said = decide(given as never);
  expect(match(answer, said, { matching: "exact" })).toBeUndefined();
});

test.each([
  ["whose leave its child has used", true],
  ["that needed no leave", false],
])(
  "a loop %s goes on to its next iteration under another workflow",
  (_name, hasAsked) => {
    const { given } = looped("a-child-approved-goes-where-it-goes-now");
    const [started, resolved, ask, call, kid, asked] = given.log;
    const allowed = {
      kind: "outcome.access.decide",
      data: {
        intentId: "loop-kid-1",
        result: { ok: true, output: { decision: "allow" } },
      },
      causationId: "e6",
    };
    const child = { childRunId: "run-1-kid-1", directorRef: "editor" };
    const spawned = { ...child, stepId: "kid", input: { ref: "json:{}" } };
    const end = { status: "completed", output: { ref: "text:hi" } };
    const { childRunId } = child;
    const log = [
      started,
      resolved,
      ask,
      call,
      kid,
      ...(hasAsked ? [asked, allowed] : []),
      { kind: "child.spawned", data: spawned },
      {
        kind: "input.childEnded",
        data: { inputId: "i1", childRunId, end },
      },
    ];
    const seq = log.length;
    const changed = { directorRef: "w", directorHash: "h2" };
    log.push({
      kind: "director.resolved",
      data: changed,
      causationId: `e${String(seq)}`,
    });
    const cause = { type: "input", seq };
    const next = { childRunId: "run-1-kid-2", directorRef: "editor" };
    expect(decide({ ...given, log, cause } as never)).toMatchObject({
      commands: [{ event: { kind: "child.spawned", data: next } }],
    });
  },
);
