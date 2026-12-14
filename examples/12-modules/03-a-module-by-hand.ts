// A director written by hand uses a module through its typed handles.
// `issue` builds the command that calls the op. `outcome` reads the op's
// answer from the cause that `decide` is given, with no type annotation or
// cast. `read` folds the module's own state. As in
// 07-durability-and-audit/04-survive-a-crash, the run is cut off, here
// after the provider charged but before its answer was written. The op is
// marked idempotent, so the next runtime calls it again with the same key.
// The provider charges once for each key, so it does not charge twice.

import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInboxSqlite } from "@corbits-experimental/core-adapter-inbox-sqlite";
import { createLeaseSqlite } from "@corbits-experimental/core-adapter-lease-sqlite";
import { createLogStoreSqlite } from "@corbits-experimental/core-adapter-log-store-sqlite";
import { createLocalRuntime } from "@corbits-experimental/core-local";
import {
  type Director,
  defineModule,
} from "@corbits-experimental/core-protocol";
import { type } from "arktype";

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

const databaseDir = mkdtempSync(join(tmpdir(), "intx-module-"));
const database = new Database(join(databaseDir, "runs.db"));
const stores = {
  logStore: createLogStoreSqlite({ database }),
  lease: createLeaseSqlite({ database }),
  inbox: createInboxSqlite({ database }),
};

const { promise: providerCharged, resolve: markProviderCharged } =
  Promise.withResolvers<void>();
const crashingRuntime = createLocalRuntime({
  ports: {
    ...stores,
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
const runId = await crashingRuntime.start(orderDirector);
const interrupted = crashingRuntime.run(runId);
await providerCharged;
await crashingRuntime[Symbol.asyncDispose](); // the crash
console.log((await interrupted).status); // "running"

await using recoveringRuntime = createLocalRuntime({
  ports: {
    ...stores,
    payments: payments.adapter({
      charge: (_input, { key }) => ({
        ok: true,
        output: { chargeId: chargeOnce(key) },
      }),
    }),
  },
  directors: [orderDirector],
});
const finished = await recoveringRuntime.run(runId);

console.log(finished.status); // "completed"
console.log(finished.output); // "ch_1"
console.log(chargeIdByKey.size); // 1
console.log(payments.read(finished.state)); // {"total": 5}

database.close();
rmSync(databaseDir, { recursive: true });
