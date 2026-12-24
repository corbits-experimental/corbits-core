import { expect, test } from "bun:test";
import {
  compute,
  defineWorkflow,
  equals,
  from,
  list,
  literal,
  type Selector,
  type WorkflowStep,
} from "../internal/lower.ts";
import { step } from "./workflow-fixtures.ts";

// A step no run can run is refused. Which
// steps are refused, and what runs, is in the corpus
// (conformance/workflow/stored/presence.jsonl, decide/never.jsonl); the
// wording of the refusal is this SDK's, here.

const outputs = (...ids: string[]): Selector =>
  list(ids.map((id) => from(`steps.${id}.output`)));
const routed = (arm: string): Selector =>
  equals(from("steps.route.output"), literal(arm));
const arms = {
  route: compute((n: number) => (n <= 50 ? "pay" : "review")),
  pay: step({ when: routed("pay") }),
  review: step({ when: routed("review") }),
};
const pay = 'pay runs only when steps.route.output is "pay"';
const review = 'review runs only when steps.route.output is "review"';
const hint = "; read steps that exclude each other through firstOf";

const refuse = (steps: Record<string, WorkflowStep>): (() => unknown) => {
  return () => defineWorkflow({ id: "w", steps });
};

test.each<[string, Record<string, WorkflowStep>, string]>([
  [
    "defineWorkflow refuses a join that reads both arms of a branch outside firstOf, saying when each arm runs and to read steps that exclude each other through firstOf [sdk.workflow.define.refuses#never-runs][sdk.workflow.when.never-runs.message]",
    { ...arms, join: step({ input: outputs("pay", "review") }) },
    `join: can never run: ${pay}, and ${review}${hint}`,
  ],
])("%s", (_name, steps, why) => {
  expect(refuse(steps)).toThrow(`workflow w: step ${why}`);
});
