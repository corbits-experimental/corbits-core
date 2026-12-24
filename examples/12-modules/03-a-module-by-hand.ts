// A director written by hand uses a module through its typed handles.
// `issue` builds the command that calls the op. `outcome` reads the op's
// answer from the cause that `decide` is given, with no type annotation or
// cast. `read` folds the module's own state. As in
// 07-durability-and-audit/04-survive-a-crash, the run is cut off, here
// after the provider charged but before its answer was written. The op is
// marked idempotent, so the next runtime calls it again with the same key.
// The provider charges once for each key, so it does not charge twice.

import {
  defineModule,
  runtime,
  type,
  type Director,
} from "@corbits-experimental/core";
import { sqlite } from "@corbits-experimental/core/sqlite";

const payments = defineModule({
  name: "payments",
  ops: {
    charge: {
      input: type({ amount: "number" }),
      output: type({ chargeId: "string" }),
      idempotent: true,
    },
  },
  // A state of its own instead of the default lists: the total charged.
  state: {
    init: () => ({ total: 0 }),
    reduce: (state, event) =>
      event.class === "intent"
        ? { total: state.total + event.input.amount }
        : state,
  },
});

const orderDirector: Director = {
  ref: "order",
  hash: "order-v1",
  modules: [payments],
  decide(_state, cause) {
    if (cause.type === "started")
      return [payments.ops.charge.issue({ amount: 5 }, "charge-1")];
    const chargeOutcome = payments.ops.charge.outcome(cause);
    if (!chargeOutcome) return [];
    if (!chargeOutcome.ok)
      return [{ type: "fail", error: chargeOutcome.error }];
    const { chargeId } = chargeOutcome.output;
    return [{ type: "complete", output: { ref: `text:${chargeId}` } }];
  },
};

// The provider makes one charge for each key, however often it is asked.
const chargeIdByKey = new Map<string, string>();
function chargeOnce(key: string): string {
  const chargeId =
    chargeIdByKey.get(key) ?? `ch_${String(chargeIdByKey.size + 1)}`;
  chargeIdByKey.set(key, chargeId);
  return chargeId;
}

using stores = sqlite(":memory:");

const { promise: providerCharged, resolve: markProviderCharged } =
  Promise.withResolvers<void>();
const crashing = runtime({
  stores,
  adapters: {
    // Charges, then the process dies before the answer is written.
    payments: payments.adapter({
      charge: (_input, { key }) => {
        chargeOnce(key);
        markProviderCharged();
        return new Promise(() => {});
      },
    }),
  },
});
const { id } = await crashing.start(orderDirector);
await providerCharged;
await crashing[Symbol.asyncDispose](); // the crash

await using recovering = runtime({
  stores,
  uses: [orderDirector],
  adapters: {
    payments: payments.adapter({
      charge: (_input, { key }) => ({
        ok: true,
        output: { chargeId: chargeOnce(key) },
      }),
    }),
  },
});
const run = recovering.open(orderDirector, id);
console.log((await run.state()).status.status); // "running"
const finished = await run.settled();

console.log(finished.status); // "completed"
console.log(finished.output); // "ch_1"
console.log(chargeIdByKey.size); // 1
console.log(payments.read(await run.state())); // {"total": 5}
