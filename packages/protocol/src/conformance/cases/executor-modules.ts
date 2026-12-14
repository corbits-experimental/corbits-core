import {
  type Director,
  type ExecutorFactory,
  moduleFold,
} from "../../index.ts";
import {
  ORDER,
  order,
  payments,
  provider,
} from "./executor-modules-fixtures.ts";
import { check, equal, like } from "./assert.ts";
import { crashed, faulty } from "./executor-crash.ts";
import {
  eventsOf,
  executorFor,
  nodeStart,
  kindsOf,
  scriptedDirector,
  type ExecutorFixture,
  type Stores,
} from "./executor-support.ts";
import { fresh, live, type Case } from "./support.ts";

// A module's ops served from the adapter given under its name, its inputs
// taken through the inbox, and a director whose module no adapter serves
// refused before anything is written.

// Drives a run whose first executor dies writing the op's outcome, after
// the provider answered, and a second one that finishes it.
async function crashMidCall(
  make: ExecutorFactory,
  fixture: ExecutorFixture,
  op: "charge" | "refund",
): Promise<{
  stores: Stores;
  runId: string;
  seen: ReturnType<typeof provider>;
}> {
  const stores = await fixture.stores();
  const runId = fresh("run");
  const director = order(op);
  const seen = provider();
  await nodeStart(stores, ORDER, runId);
  const broken = faulty(stores.logStore, 2, "before");
  const first = { ...stores, logStore: broken, payments: seen.adapter };
  const firstRun = executorFor(make, first, director, "first").run(runId);
  check(await crashed(firstRun), "the first executor did not crash");
  const second = { ...stores, payments: seen.adapter };
  const result = await executorFor(make, second, director, "second").run(runId);
  equal(result.status, "done", "the second executor's status");
  return { stores, runId, seen };
}

// Two runs of the order director, each charging under `key` or its own.
async function chargeTwice(
  make: ExecutorFactory,
  fixture: ExecutorFixture,
  key?: string,
): Promise<{ seen: ReturnType<typeof provider>; keys: unknown[] }> {
  const stores = await fixture.stores();
  const seen = provider();
  const ports = { ...stores, payments: seen.adapter };
  const runIds = [fresh("run"), fresh("run")];
  const results = await Promise.all(
    runIds.map(async (runId) => {
      await nodeStart(stores, ORDER, runId);
      return executorFor(make, ports, order("charge", key)).run(runId);
    }),
  );
  const statuses = results.map((r) => r.status);
  equal(statuses, ["done", "done"], "statuses");
  const logs = await Promise.all(runIds.map((id) => eventsOf(stores, id)));
  const recorded = logs
    .flatMap((log) => log.filter((e) => e.kind === "intent.payments:charge"))
    .map((e) => (e.data as { key?: string }).key ?? null);
  equal(recorded, [key ?? null, key ?? null], "the key each intent records");
  return { seen, keys: runIds.map((runId) => key ?? `${runId}/c1`) };
}

// A run of a director carrying the module that waits on its inputs,
// recording the data of each input it is handed.
async function awaiting(make: ExecutorFactory, fixture: ExecutorFixture) {
  const stores = await fixture.stores();
  const runId = fresh("run");
  const seen: unknown[] = [];
  const scripted = { ...scriptedDirector({}, ORDER), modules: [payments] };
  const director: Director = {
    ...scripted,
    decide: (state, cause) => {
      if (cause.type === "input") seen.push(cause.event.data);
      return scripted.decide(state, cause);
    },
  };
  await nodeStart(stores, ORDER, runId);
  const ports = { ...stores, payments: provider().adapter };
  return { stores, runId, seen, executor: executorFor(make, ports, director) };
}

export const moduleCases: readonly Case<ExecutorFactory, ExecutorFixture>[] = [
  {
    name: "a module's idempotent op in flight at a crash is called again under the key of its first call, by default `<runId>/<intentId>`, and charges once",
    rules: ["intent.recovery.reissue", "port.module.key", "module.key.default"],
    run: async (make, fixture) => {
      const { stores, runId, seen } = await crashMidCall(
        make,
        fixture,
        "charge",
      );
      equal(seen.calls, [`${runId}/c1`, `${runId}/c1`], "calls, by key");
      equal(seen.charges, 1, "charges");
      const outcome = (await eventsOf(stores, runId)).find(
        (e) => e.kind === "outcome.payments:charge",
      );
      like(
        outcome?.data,
        { result: { ok: true, output: { chargeId: "ch-1" } } },
        "outcome",
      );
    },
  },
  {
    name: "two runs of one director that give no key call a module's op under different keys, each `<runId>/<intentId>`, and each intent records no key",
    rules: [
      "module.key.default",
      "module.key.recorded",
      "port.module.key.default",
      "exec.module.served",
    ],
    run: async (make, fixture) => {
      const { seen, keys } = await chargeTwice(make, fixture);
      equal(seen.calls.toSorted(), keys.toSorted(), "calls, by key");
      equal(seen.charges, 2, "charges");
    },
  },
  {
    name: "an intent's `key` is the call's idempotency identity when the director gives one: the op is called with it as given and the intent records it, so runs that share it share the call",
    rules: [
      "module.key.given",
      "module.key.identity",
      "module.key.recorded",
      "port.module.key",
      "port.module.key.given",
      "exec.module.served",
    ],
    run: async (make, fixture) => {
      const { seen } = await chargeTwice(make, fixture, "order-7");
      equal(seen.calls, ["order-7", "order-7"], "calls, by key");
      equal(seen.charges, 1, "charges");
    },
  },
  {
    name: "an op defined without `idempotent` is not idempotent: in flight at a crash it is recorded interrupted",
    rules: ["intent.recovery.interrupted", "module.define.idempotent"],
    run: async (make, fixture) => {
      const { stores, runId } = await crashMidCall(make, fixture, "refund");
      const outcome = (await eventsOf(stores, runId)).find(
        (e) => e.kind === "outcome.payments:refund",
      );
      like(
        outcome?.data,
        { result: { ok: false, error: { code: "interrupted" } } },
        "outcome",
      );
    },
  },
  {
    name: "a director whose module has no adapter is refused unserved-module, its message naming the director, the module and the adapter not given, the log untouched and no lease taken",
    rules: [
      "exec.resolve.unserved-module",
      "exec.resolve.unserved-module.message",
    ],
    run: async (make, fixture) => {
      const stores = await fixture.stores();
      const runId = fresh("run");
      await nodeStart(stores, ORDER, runId);
      const result = await executorFor(make, stores, order("charge")).run(
        runId,
      );
      like(
        result,
        {
          status: "refused",
          head: 1,
          refusal: {
            code: "unserved-module",
            message: `director "${ORDER}" uses payments@1, and no "payments" adapter was given`,
          },
        },
        "result",
      );
      equal(await kindsOf(stores, runId), ["run.started"], "log");
      const lease = await stores.lease.acquire(
        { runId, executorId: "other", ttlMs: 1_000 },
        live(),
      );
      check(lease.ok, "the lease was left taken");
    },
  },
  {
    name: "a pulled module input of a module the run does not declare, of the wrong shape, or carrying a key beyond those the format names, is recorded `input.refused`",
    rules: [
      "format.closed.input",
      "input.pulled#unknown-module",
      "input.pulled#invalid-input",
      "director.cause.module.none",
    ],
    run: async (make, fixture) => {
      const { stores, runId, executor } = await awaiting(make, fixture);
      equal((await executor.run(runId)).status, "idle", "started");
      const push = (kind: string, inputId: string, data: unknown) =>
        stores.inbox.push(
          { runId, input: { kind, data: { inputId, data } } as never },
          live(),
        );
      await push("input.billing:paid", "billing:p1", {});
      await push("input.payments:receipt", "payments:r1", { chargeId: 1 });
      const data = { chargeId: "ch" };
      const stray = { inputId: "payments:r0", data, note: 1 };
      const input = { kind: "input.payments:receipt", data: stray } as never;
      await stores.inbox.push({ runId, input }, live());
      await push("input.payments:receipt", "payments:r2", { chargeId: "ch" });
      equal((await executor.run(runId)).status, "idle", "taken");
      like(
        (await eventsOf(stores, runId)).slice(2).map((e) => [e.kind, e.data]),
        [
          ["input.refused", { inputId: "billing:p1", code: "unknown-module" }],
          ["input.refused", { inputId: "payments:r1", code: "invalid-input" }],
          [
            "input.refused",
            { inputId: "payments:r0", code: "invalid-request" },
          ],
          ["input.payments:receipt", { inputId: "payments:r2" }],
        ],
        "log",
      );
    },
  },
  {
    name: "a provider's event pushed twice under its one id is appended and folded once",
    rules: ["input.id.dedup"],
    run: async (make, fixture) => {
      const { stores, runId, executor } = await awaiting(make, fixture);
      const webhook = (): Promise<unknown> =>
        stores.inbox.push(
          {
            runId,
            input: payments.inputs.receipt({ chargeId: "ch" }, { id: "evt_1" }),
          },
          live(),
        );
      await webhook();
      equal((await executor.run(runId)).status, "idle", "first delivery");
      await webhook();
      equal((await executor.run(runId)).status, "idle", "second delivery");
      const events = await eventsOf(stores, runId);
      const state = moduleFold([payments]).fold(events);
      equal(payments.read(state).receipt, [{ chargeId: "ch" }], "receipts");
      const appended = events.filter(
        (e) => e.kind === "input.payments:receipt",
      );
      equal(appended.length, 1, "receipts appended");
    },
  },
  {
    name: "a director decides on a module's signed input without its sigs, which the log keeps",
    rules: ["input.handed.no-sigs", "director.cause.module"],
    run: async (make, fixture) => {
      const { stores, runId, executor, seen } = await awaiting(make, fixture);
      equal((await executor.run(runId)).status, "idle", "started");
      const sigs = [{ key: "ed25519-party", sig: "signed" }];
      const options = { id: "evt_1", principal: "party", sigs };
      const input = payments.inputs.receipt({ chargeId: "ch" }, options);
      await stores.inbox.push({ runId, input }, live());
      equal((await executor.run(runId)).status, "idle", "taken");
      const { sigs: _sigs, ...unsigned } = input.data as { sigs?: unknown };
      equal(seen, [unsigned], "what the director was handed");
      const logged = (await eventsOf(stores, runId)).filter(
        (e) => e.kind === input.kind,
      );
      equal(
        logged.map((e) => e.data),
        [input.data],
        "what the log keeps",
      );
    },
  },
];
