// A run erased while the runtime reads it (rules `erase.*`): the read
// answers its caller, and nothing it read is kept past the erase.

import { expect, test } from "bun:test";
import { createLocalRuntime } from "@corbits-experimental/core-local";
import {
  defineModule,
  type Blobs,
  type Director,
  createBlobsMemory,
} from "@corbits-experimental/core-protocol";
import { type } from "arktype";
import { memoryStores } from "./support.ts";

// The total of the amounts charged, folded only from intents whose input
// the reader holds.
const payments = defineModule({
  name: "payments",
  ops: {
    charge: {
      input: type({ amount: "number" }),
      output: type({ chargeId: "string" }),
    },
  },
  state: {
    init: () => ({ total: 0 }),
    reduce: (state, event) =>
      event.class === "intent"
        ? { total: state.total + event.input.amount }
        : state,
  },
});

const order: Director = {
  ref: "order",
  hash: "order-v1",
  modules: [payments],
  decide(_state, cause) {
    if (cause.type === "started")
      return [payments.ops.charge.issue({ amount: 5 }, "c-1")];
    return [{ type: "complete", output: { ref: "text:done" } }];
  },
};

// A blob store whose reads, once `hold` is called, wait for `release`,
// each serving the bytes the store held when it was asked. `hold` answers
// once a read waits.
function heldBlobs(): Blobs & {
  hold: () => Promise<void>;
  release: () => void;
} {
  const store = createBlobsMemory();
  const waiting: (() => void)[] = [];
  let held: (() => void) | undefined;
  return {
    ...store,
    get: async (req, signal) => {
      const bytes = await store.get(req, signal);
      if (held !== undefined) {
        held();
        await new Promise<void>((go) => {
          waiting.push(go);
        });
      }
      return bytes;
    },
    hold: () =>
      new Promise((resolve) => {
        held = resolve;
      }),
    release: () => {
      held = undefined;
      for (const go of waiting.splice(0)) go();
    },
  };
}

test("a module state read before its run was erased is not kept past the erase [erase.forget]", async () => {
  const blobs = heldBlobs();
  const ports = {
    ...memoryStores(),
    blobs,
    payments: payments.adapter({
      charge: () => ({ ok: true, output: { chargeId: "ch" } }),
    }),
  };
  const options = { ports, spill: { over: 0 }, directors: [order] };
  await using first = createLocalRuntime(options);
  const { runId } = await first.run(order);
  // A second node on the same stores, which has read the run's state but
  // folded none of its module states.
  await using runtime = createLocalRuntime(options);
  await runtime.events(runId);
  const held = blobs.hold();
  const inFlight = runtime.state(runId);
  await held;
  await runtime.erase(runId);
  blobs.release();
  expect(payments.read(await inFlight)).toEqual({ total: 5 });
  expect(payments.read(await runtime.state(runId))).toEqual({ total: 0 });
});
