import { expect, test } from "bun:test";
import {
  defineModule,
  Failure,
  GrantRef,
} from "@corbits-experimental/core-protocol";
import {
  call,
  compute,
  defineWorkflow,
  firstOf,
  from,
  literal,
  map,
  receive,
  run,
  tool,
  type Selector,
  type WorkflowStep,
} from "../index.ts";
import type { Shape } from "../internal/workflow/steps.ts";
import { editor, firstDecision } from "./workflow-fixtures.ts";

// A path is checked, when the workflow is defined, against the shape
// already declared for the value it reads.

const orNone = (path: string): Selector => firstOf(from(path), literal("none"));
const reader = (input: Selector): WorkflowStep => compute(() => 1, { input });
const declaring = (returns: Shape) => run(editor, { returns });

const tuple = Failure.$.type(["string", "number"]);
const payments = defineModule({
  name: "payments",
  ops: { charge: { input: Failure, output: GrantRef } },
  inputs: { settled: Failure },
});

type Case = [
  name: string,
  steps: Record<string, WorkflowStep>,
  refused: RegExp | undefined,
];

test.each<Case>([
  [
    "defineWorkflow refuses a path naming a key the shape of a run's returns does not declare, naming the step and what the shape has [sdk.workflow.selectors.shape.refused][sdk.workflow.selectors.shape.checked][sdk.workflow.step.returns.paths]",
    { a: declaring(Failure), b: reader(from("steps.a.output.mesage")) },
    /^workflow w: step b: steps.a.output.mesage cannot resolve: steps.a.output declares no mesage; it is an object of message, code, retryAfterMs, retryable, rule$/u,
  ],
  [
    "defineWorkflow checks a path into a compute's output against its returns, as a run's [sdk.workflow.selectors.shape.checked]",
    {
      a: compute(() => ({ message: "hi" }), { returns: Failure }),
      b: reader(from("steps.a.output.mesage")),
    },
    /^workflow w: step b: steps.a.output.mesage cannot resolve: steps.a.output declares no mesage/u,
  ],
  [
    "defineWorkflow checks a shape's structure alone: a path into the result of a transform is not checked [sdk.workflow.selectors.shape.structure-only]",
    {
      a: declaring(Failure.pipe((failure) => ({ said: failure.message }))),
      b: reader(from("steps.a.output.nope")),
    },
    undefined,
  ],
  [
    "defineWorkflow accepts a path naming a key the shape declares [sdk.workflow.selectors.shape.checked]",
    { a: declaring(Failure), b: reader(from("steps.a.output.message")) },
    undefined,
  ],
  [
    "defineWorkflow refuses a path naming a field of a primitive [sdk.workflow.selectors.shape.refused]",
    { a: declaring(Failure), b: reader(from("steps.a.output.message.text")) },
    /^workflow w: step b: steps.a.output.message.text cannot resolve: steps.a.output.message is a string, so it has no text$/u,
  ],
  [
    "defineWorkflow refuses a path naming a field of a map's output, a list of its item's output [sdk.workflow.selectors.shape.refused][sdk.workflow.selectors.shape.checked]",
    {
      a: map(declaring(Failure), { input: literal([]) }),
      b: reader(from("steps.a.output.message")),
    },
    /^workflow w: step b: steps.a.output.message cannot resolve: steps.a.output is a list, so it has no message; read an item with \[n\]$/u,
  ],
  [
    "defineWorkflow refuses an index past a fixed-length list [sdk.workflow.selectors.shape.refused]",
    { a: declaring(tuple), b: reader(from("steps.a.output[2]")) },
    /^workflow w: step b: steps.a.output\[2\] cannot resolve: steps.a.output has 2 items, so it has no \[2\]$/u,
  ],
  [
    "defineWorkflow accepts a path naming any key of a record",
    {
      a: declaring(Failure.$.type("Record<string, number>")),
      b: reader(from("steps.a.output.any")),
    },
    undefined,
  ],
  [
    "defineWorkflow refuses a path to an optional key outside firstOf [sdk.workflow.selectors.shape.may-lack]",
    { a: declaring(Failure), b: reader(from("steps.a.output.code")) },
    /^workflow w: step b: steps.a.output.code may not resolve: steps.a.output.code is optional and may be absent; read it inside firstOf, with what to read instead$/u,
  ],
  [
    "defineWorkflow accepts a path to an optional key inside firstOf [sdk.workflow.selectors.shape.first-of]",
    { a: declaring(Failure), b: reader(orNone("steps.a.output.code")) },
    undefined,
  ],
  [
    "defineWorkflow refuses a path to a key some forms of a union lack outside firstOf [sdk.workflow.selectors.shape.may-lack]",
    {
      a: declaring(Failure.or(GrantRef)),
      b: reader(from("steps.a.output.message")),
    },
    /^workflow w: step b: steps.a.output.message may not resolve: steps.a.output may be an object of grantId, which has no message; read it inside firstOf/u,
  ],
  [
    "defineWorkflow accepts a path to a key some forms of a union lack inside firstOf [sdk.workflow.selectors.shape.first-of]",
    {
      a: declaring(Failure.or(GrantRef)),
      b: reader(orNone("steps.a.output.message")),
    },
    undefined,
  ],
  [
    "defineWorkflow refuses a path to a key no form of a union has, even inside firstOf [sdk.workflow.selectors.shape.refused]",
    {
      a: declaring(Failure.or(GrantRef)),
      b: reader(orNone("steps.a.output.mesage")),
    },
    /^workflow w: step b: steps.a.output.mesage cannot resolve: steps.a.output declares no mesage/u,
  ],
  [
    "defineWorkflow refuses a path to a field of an item of a map that tolerates failures, which may be null, outside firstOf [sdk.workflow.selectors.shape.may-lack][sdk.workflow.selectors.shape.checked]",
    {
      a: map(declaring(Failure), { input: literal([]), tolerate: 1 }),
      b: reader(from("steps.a.output[0].message")),
    },
    /^workflow w: step b: steps.a.output\[0\].message may not resolve: steps.a.output\[0\] may be null, which has no message; read it inside firstOf/u,
  ],
  [
    "defineWorkflow accepts a path to a field of an item of a map that tolerates failures inside firstOf [sdk.workflow.selectors.shape.first-of]",
    {
      a: map(declaring(Failure), { input: literal([]), tolerate: 1 }),
      b: reader(orNone("steps.a.output[0].message")),
    },
    undefined,
  ],
  [
    "defineWorkflow checks a path into the run's input against the workflow's accepts [sdk.workflow.selectors.shape.checked]",
    { a: compute(() => 1, { input: from("input.mesage") }) },
    /^workflow w: step a: input.mesage cannot resolve: input declares no mesage/u,
  ],
  [
    "defineWorkflow checks a path into a module op's output against the op's output [sdk.workflow.selectors.shape.checked]",
    {
      a: call(payments.ops.charge, { input: from("input") }),
      b: reader(from("steps.a.output.grantID")),
    },
    /^workflow w: step b: steps.a.output.grantID cannot resolve: steps.a.output declares no grantID; it is an object of grantId$/u,
  ],
  [
    "defineWorkflow checks a path into a module op's input against the op's input [sdk.workflow.selectors.shape.checked]",
    {
      a: call(payments.ops.charge, { input: from("input") }),
      b: reader(from("steps.a.input.mesage")),
    },
    /^workflow w: step b: steps.a.input.mesage cannot resolve: steps.a.input declares no mesage/u,
  ],
  [
    "defineWorkflow checks a path into a receive's output against the receive's input [sdk.workflow.selectors.shape.checked]",
    {
      a: receive(payments.inputs.settled),
      b: reader(from("steps.a.output.mesage")),
    },
    /^workflow w: step b: steps.a.output.mesage cannot resolve: steps.a.output declares no mesage/u,
  ],
  [
    "defineWorkflow checks a path a when reads as it checks one an input reads",
    {
      a: declaring(Failure),
      b: compute(() => 1, { when: from("steps.a.output.retryable") }),
    },
    /^workflow w: step b: steps.a.output.retryable may not resolve/u,
  ],
  [
    "defineWorkflow does not check a path into a value no shape declares, such as an agent's reply with no returns, leaving it to fail the step if it does not resolve when it runs [sdk.workflow.selectors.shape.undeclared]",
    {
      a: run(editor),
      b: reader(from("steps.a.output.summary")),
    },
    undefined,
  ],
])("%s", (_name, steps, refused) => {
  const define = (): unknown =>
    defineWorkflow({ id: "w", steps, accepts: Failure });
  if (refused) expect(define).toThrow(refused);
  else expect(define).not.toThrow();
});

test("the workflow's output is checked against what it reads [sdk.workflow.define.refuses#selector-shape]", () => {
  expect(() =>
    defineWorkflow({
      id: "w",
      steps: { a: declaring(Failure) },
      output: from("steps.a.output.mesage"),
    }),
  ).toThrow(/^workflow w: its output: steps.a.output.mesage cannot resolve/u);
});

const decided = (step: WorkflowStep, extra: object = {}): string[] =>
  firstDecision({ a: step }, 2, extra);

test("a compute's output that does not fit its returns shape fails the step for good with code invalid-output [sdk.workflow.step.returns.unfit][sdk.workflow.step.returns]", () => {
  expect(
    decided(compute(() => ({ said: "hi" }), { returns: Failure })),
  ).toEqual([
    "step.started a",
    "step.failed a",
    "fail invalid-output: step a: its output does not fit: message must be a string (was missing); said must be removed",
  ]);
});

test("a compute's answer is JSON already and is not parsed: the step completes with what fit its returns shape, as a run does [sdk.workflow.step.returns.parsed]", () => {
  const said = Failure.pipe((failure) => ({ said: failure.message }));
  const step = compute(() => ({ message: "hi" }), { returns: said });
  expect(decided(step, { output: from("steps.a.output.said") }).at(-1)).toBe(
    'complete json:"hi"',
  );
  const text = compute(() => "hi", { returns: Failure.$.type("string") });
  expect(decided(text).at(-1)).toBe('complete json:{"a":"hi"}');
});

test("defineWorkflow checks a path into a tool step's output against its returns, as a run's [sdk.workflow.selectors.shape.checked]", () => {
  expect(() =>
    defineWorkflow({
      id: "w",
      steps: {
        a: tool("t", { returns: Failure }),
        b: reader(from("steps.a.output.mesage")),
      },
    }),
  ).toThrow(/^workflow w: step b: steps.a.output.mesage cannot resolve/u);
});
