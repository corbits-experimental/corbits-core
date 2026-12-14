// Some mistakes show in the definition alone. `defineWorkflow` refuses
// those before anything runs, and its message names the step and what to
// change. Each case below adds one such mistake to the order of
// 04-a-step-after-several.

import {
  defineWorkflow,
  from,
  list,
  merge,
  tool,
  type Selector,
  type WorkflowStep,
} from "@corbits-experimental/core";

const defineOrder = (
  extraSteps: Record<string, WorkflowStep>,
  output?: Selector,
) =>
  defineWorkflow({
    id: "order",
    steps: {
      pack: tool("pack"),
      charge: tool("charge", {
        after: ["pack"],
        input: from("input"),
        onFailure: "apologize",
      }),
      apologize: tool("apologize", {
        input: from("steps.charge.error.message"),
      }),
      ...extraSteps,
    },
    ...(output ? { output } : {}),
  });
const refusalOf = (define: () => unknown): string => {
  try {
    define();
    return "defined";
  } catch (error) {
    return (error as Error).message;
  }
};

// A step that reads both the charge's output and the apology needs the
// card to be paid and declined at once.
const notify = tool("notify", {
  input: list([from("steps.charge.output"), from("steps.apologize.output")]),
});
console.log(refusalOf(() => defineOrder({ notify }))); // "workflow order: step notify: can never run: notify reads steps.charge.output, which charge has only once it completed, and apologize reads steps.charge.error.message, which charge has only once it failed; read steps that exclude each other through firstOf"

// The shipping needs the charge, so it does not run when the card is
// declined. An output that reads it may then have no value.
const ship = tool("ship", {
  after: ["pack"],
  input: merge(from("input"), from("steps.charge.output")),
});
console.log(refusalOf(() => defineOrder({ ship }, from("steps.ship.output")))); // "workflow order: its output: when apologize completed, steps.ship.output has no value; read it inside firstOf, with what to read instead"

const stepsWaitingOnEachOther = () =>
  defineWorkflow({
    id: "order",
    steps: {
      pack: tool("pack", { after: ["ship"] }),
      ship: tool("ship", { after: ["pack"] }),
    },
  });
console.log(refusalOf(stepsWaitingOnEachOther)); // "workflow order: steps pack -> ship -> pack wait on each other in a cycle"

// A failure that no `onFailure` hands on fails the whole order, so no step
// is left to read it.
const readsUnhandledFailure = () =>
  defineWorkflow({
    id: "order",
    steps: {
      charge: tool("charge"),
      apologize: tool("apologize", { input: from("steps.charge.error") }),
    },
  });
console.log(refusalOf(readsUnhandledFailure)); // "workflow order: step apologize: path steps.charge.error reads the error of charge, which has neither onFailure nor compensate; its failure fails the run, so nothing reads it"
