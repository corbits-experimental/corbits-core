import { expect, test } from "bun:test";
import { Failure } from "@corbits-experimental/core-protocol";
import { compute, defineWorkflow } from "../internal/lower.ts";
import { firstDecision as decided } from "./workflow-fixtures.ts";

// What a workflow decides is in the corpus (conformance/workflow/decide/);
// here, what only TypeScript states: a hash, and an arktype shape.

const one = (n: number): ReturnType<typeof compute> => compute(() => n);

// The hash sorts a definition's keys, so steps written in any order hash
// alike; the order they start in is the corpus's (decide/flow.jsonl).
test("steps written in any order hash alike, as the definition hash sorts keys [sdk.workflow.running.order.hash]", () => {
  const written = { b: one(1), "2": one(2), "10": one(3), a: one(4) };
  const reversed = { a: one(4), "10": one(3), "2": one(2), b: one(1) };
  const hash = (steps: typeof written) =>
    defineWorkflow({ id: "w", steps }).hash;
  expect(hash(reversed)).toBe(hash(written));
});

test("a run whose input does not fit accepts, the arktype shape a workflow declares for every run's input, fails before any step starts with code invalid-input, saying what does not fit [sdk.workflow.define.accepts][sdk.workflow.define.accepts.unfit]", () => {
  const steps = { echo: compute((v: unknown) => v) };
  expect(decided(steps, { message: "hi" }, { accepts: Failure })).toEqual([
    "step.started echo",
    "step.completed echo",
    'complete json:{"echo":{"message":"hi"}}',
  ]);
  expect(decided(steps, { text: "hi" }, { accepts: Failure })).toEqual([
    "fail invalid-input: workflow w: its input does not fit: message must be a string (was missing); text must be removed",
  ]);
});
