// Some mistakes show in a plan alone. `plan` refuses those before anything
// runs, and so does `load` for a stored workflow. The message names the
// step and what to change. Each case below adds one such mistake to the
// order of 04-a-step-after-several.steps.

import { tool, type } from "@corbits-experimental/core";
import {
  failureOf,
  merged,
  plan,
  type Plan,
} from "@corbits-experimental/core/plan";
import { load } from "@corbits-experimental/core/stored";

const Order = type({ cents: "number" });
const pack = tool({ name: "pack", run: () => "packed" });
const charge = tool({
  name: "charge",
  input: Order,
  run: () => ({ chargeId: "ch_1" }),
});
const ship = tool({ name: "ship", run: (order) => order });
const apologize = tool({ name: "apologize", run: () => "sorry" });
const notify = tool({ name: "notify", run: (news) => news });

const packAndCharge = (p: Plan<typeof Order.infer>) => {
  const packed = p.call("pack", pack, {});
  const paid = p.call("charge", charge, p.input, {
    after: [packed],
    onFailure: "apologize",
  });
  const sorry = p.call("apologize", apologize, {
    why: failureOf(paid).message,
  });
  return { packed, paid, sorry };
};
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
const readsBoth = () =>
  plan({ name: "order", input: Order }, (p) => {
    const { paid, sorry } = packAndCharge(p);
    p.call("notify", notify, { paid, sorry });
  });
console.log(refusalOf(readsBoth)); // "workflow order: step notify: can never run: notify reads steps.charge.output, which charge has only once it completed, and apologize reads steps.charge.error.message, which charge has only once it failed; read steps that exclude each other through firstOf"

// The shipping needs the charge, so it does not run when the card is
// declined. An output that reads it may then have no value.
const givesShipping = () =>
  plan({ name: "order", input: Order }, (p) => {
    const { packed, paid } = packAndCharge(p);
    return p.call("ship", ship, merged(p.input, paid), { after: [packed] });
  });
console.log(refusalOf(givesShipping)); // "workflow order: its output: when apologize completed, steps.ship.output has no value; read it inside firstOf, with what to read instead"

// A plan's steps refer only to steps written above them, so they cannot
// wait on each other. In a document that an editor has stored they can.
const stepsWaitingOnEachOther = () =>
  load(
    {
      id: "order",
      steps: {
        pack: { tool: "pack", after: ["ship"] },
        ship: { tool: "ship", after: ["pack"] },
      },
    },
    { uses: [pack, ship] },
  );
console.log(refusalOf(stepsWaitingOnEachOther)); // "workflow order: steps pack -> ship -> pack wait on each other in a cycle"

// A failure that no `onFailure` hands on fails the whole order, so no step
// is left to read it.
const readsUnhandledFailure = () =>
  plan({ name: "order", input: Order }, (p) => {
    const paid = p.call("charge", charge, p.input);
    p.call("apologize", apologize, failureOf(paid));
  });
console.log(refusalOf(readsUnhandledFailure)); // "workflow order: step apologize: path steps.charge.error reads the error of charge, which has neither onFailure nor compensate; its failure fails the run, so nothing reads it"
