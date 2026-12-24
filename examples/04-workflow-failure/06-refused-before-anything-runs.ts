// Most mistakes in a workflow show before it runs. Your editor finds the
// ones that TypeScript can see: each `@ts-expect-error` below stands over
// one, with what it says. So check the types before you deploy: without them
// such a mistake shows only when the run comes to its line, and the steps
// above it are done by then. `workflow` finds a few more when it is called.
// One kind shows only in a run: a step that is made and not waited for.

import { tool, type, workflow } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const pack = tool({ name: "pack", run: () => "packed" });
const charge = tool({
  name: "charge",
  input: type({ cents: "number" }),
  run: ({ cents }) => ({ chargeId: `ch_${cents}` }),
});
const ship = tool({
  name: "ship",
  input: type({ chargeId: "string" }),
  run: ({ chargeId }) => `shipped ${chargeId}`,
});
const input = type({ cents: "number" });
const refusalOf = (define: () => unknown): string => {
  try {
    define();
    return "defined";
  } catch (error) {
    return (error as Error).message;
  }
};

// Never started, so nothing here happens.
workflow({
  name: "order",
  version: "1",
  input,
  uses: [charge, ship],
  *run(flow, { cents }) {
    // @ts-expect-error: Block-scoped variable 'paid' used before its declaration.
    yield* flow.call(ship, paid);
    const paid = yield* flow.call(charge, { cents });
    // @ts-expect-error: Property 'chargeID' does not exist. Did you mean 'chargeId'?
    yield* flow.call(ship, { chargeId: paid.chargeID });
    // @ts-expect-error: pack is not in this workflow's uses: add it there.
    yield* flow.call(pack, {});
    // @ts-expect-error: Property 'chargeId' does not exist on type 'Effect<..>': the `yield*` is missing.
    return flow.call(charge, { cents }).chargeId;
  },
});

const badName = () => workflow({ name: "myOrder", version: "1", *run() {} });
console.log(refusalOf(badName)); // "workflow \"myOrder\": a name is lowercase letters, digits and -, in parts joined by /"

// A tool's `approve` asks before a model's call. A workflow asks for itself.
const refund = tool({ name: "refund", approve: true, run: () => "refunded" });
const usesApprove = () =>
  workflow({ name: "order", version: "1", uses: [refund], *run() {} });
console.log(refusalOf(usesApprove)); // "workflow order: tool refund takes approve, which asks where a model calls it and not here: ask in a step before it, and give a tool without approve"

const forgets = workflow({
  name: "order",
  version: "1",
  uses: [pack],
  // oxlint-disable-next-line require-yield -- the mistake this shows
  *run(flow) {
    flow.call(pack, {});
  },
});
await using app = testRuntime();
const standing = await (await app.start(forgets)).settled();
console.log(standing.error?.message); // "\"pack\" was made and is not waited for: write yield* before it, or give it to flow.all"
