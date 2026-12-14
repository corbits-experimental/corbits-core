import { expect, test } from "bun:test";
import {
  defineWorkflow,
  from,
  literal,
  type Selector,
  type WorkflowStep,
} from "../index.ts";
import { step } from "./workflow-fixtures.ts";

// What a workflow's output reads outside `firstOf` must be sure to have a
// value once a run completes, and a step reads only an error a step may
// route. Which workflows are refused is in the
// corpus (conformance/workflow/stored/presence.jsonl) by code; the wording
// of the refusal is this SDK's, here.

const maybe = (options: Partial<WorkflowStep> = {}): WorkflowStep =>
  step({ when: literal(true), ...options });

type Case = [
  name: string,
  steps: Record<string, WorkflowStep>,
  output: Selector | undefined,
  refused: RegExp | undefined,
];

test.each<Case>([
  [
    "defineWorkflow refuses a step that reads the error of a step with neither onFailure nor compensate, naming the workflow, the step and why [sdk.workflow.define.refuses#error-unhandled][sdk.workflow.define.throws.message]",
    {
      a: step(),
      b: step({ after: ["a"], input: from("steps.a.error") }),
    },
    undefined,
    /^workflow w: step b: path steps.a.error reads the error of a, which has neither onFailure nor compensate; its failure fails the run, so nothing reads it$/u,
  ],
  [
    "defineWorkflow refuses an output that reads outside firstOf one of two last steps that may be skipped, which has no value in every way the run completes, naming the workflow, its output and what to change [sdk.workflow.define.refuses#output-absent][sdk.workflow.when.output.refused][sdk.workflow.when.output.completed][sdk.workflow.define.throws.message][sdk.workflow.when.output.every-way]",
    { a: maybe(), b: maybe() },
    from("steps.a.output"),
    /^workflow w: its output: when b completed, steps.a.output has no value; read it inside firstOf, with what to read instead$/u,
  ],
])("%s", (_name, steps, output, refused) => {
  const define = (): unknown =>
    defineWorkflow({ id: "w", steps, ...(output ? { output } : {}) });
  if (refused) expect(define).toThrow(refused);
  else expect(define).not.toThrow();
});
