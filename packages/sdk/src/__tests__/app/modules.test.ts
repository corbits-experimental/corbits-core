// What a module holds of a run is read by the definition the run is of, wherever that one is held.
import { expect, test } from "bun:test";
import {
  defineModule,
  memory,
  runtime,
  type,
  workflow,
  type Director,
  type RunState,
  type Workflow,
} from "../../index.ts";

const payments = defineModule({
  name: "payments",
  ops: {
    charge: {
      input: type({ amount: "number" }),
      output: type({ id: "string" }),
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
const adapters = {
  payments: payments.adapter({
    charge: () => ({ ok: true, output: { id: "ch" } }),
  }),
};
const total = (state: RunState): number => payments.read(state).total;

const v1 = workflow({
  name: "order",
  version: "1",
  uses: [payments],
  *run(flow) {
    yield* flow.call(payments.ops.charge, { amount: 5 });
    yield* flow.approve("go");
    return "one";
  },
});
// It has no such module, so what reads the run as this one finds nothing.
const v2 = (previous: readonly Workflow[] = []): Workflow =>
  workflow({
    name: "order",
    version: "2",
    previous,
    *run(flow) {
      yield* flow.approve("go");
      return "two";
    },
  });

// A run of version 1 that has charged 5 and waits, in stores another runtime opens.
async function begun() {
  const stores = memory();
  await using app = runtime({ stores, adapters });
  const run = await app.start(v1);
  await run.gate("go");
  expect(total(await run.state())).toBe(5);
  return { stores, id: run.id };
}

test("a run that only `previous` holds is read with the modules of its own version, while it waits and once it has ended", async () => {
  const { stores, id } = await begun();
  await using app = runtime({ stores, adapters, uses: [v2([v1])] });
  expect(total(await app.operator.state(id))).toBe(5);
  expect(total((await app.operator.run(id)).state)).toBe(5);
  await (await app.open(id).gate("go")).approve();
  expect(await app.open(id).output()).toBe("one");
  expect(total(await app.open(id).state())).toBe(5);
  expect(total((await app.operator.run(id)).state)).toBe(5);
});

test("a run opened with its definition is read with that one's modules, while it waits and once it has ended", async () => {
  const { stores, id } = await begun();
  await using app = runtime({ stores, adapters });
  const run = app.open(v1, id);
  // Before anything has driven it here.
  expect(total(await run.state())).toBe(5);
  await (await run.gate("go")).approve();
  expect(total(await app.operator.state(id))).toBe(5);
  expect(await run.output()).toBe("one");
  expect(total(await run.state())).toBe(5);
  expect(total(await app.operator.state(id))).toBe(5);
});

test("to read a run says nothing of which version goes on with it", async () => {
  const { stores, id } = await begun();
  const heard: string[] = [];
  const onWarning = (m: string): void => void heard.push(m);
  await using app = runtime({ stores, adapters, uses: [v2()], onWarning });
  await app.operator.state(id);
  await app.open(id).state();
  expect(heard).toEqual([]);
  const run = app.open(v1, id);
  await (await run.gate("go")).approve();
  expect(await run.output()).toBe("one");
  expect(total(await run.state())).toBe(5);
});

test("a run read by one version and then by its own is not read by what the first left behind", async () => {
  const { stores, id } = await begun();
  // It has a module of the same name that counts otherwise.
  const twice = defineModule({
    name: "payments",
    ops: payments.ops as never,
    state: { init: () => ({ total: 100 }), reduce: (state) => state },
  });
  const now = workflow({
    name: "order",
    version: "3",
    uses: [twice],
    *run(flow) {
      yield* flow.approve("go");
    },
  });
  await using app = runtime({ stores, adapters, uses: [now] });
  expect(total(await app.operator.state(id))).toBe(100);
  expect(total(await app.open(v1, id).state())).toBe(5);
});

test("a run that a runtime started keeps what its modules held after it ended", async () => {
  const once: Director = {
    ref: "once",
    hash: "once-1",
    modules: [payments],
    decide: (_, cause) =>
      cause.type === "started"
        ? [payments.ops.charge.issue({ amount: 7 }, "c")]
        : [{ type: "complete", output: { ref: "text:done" } }],
  };
  await using app = runtime({ adapters });
  const { runId, state } = await app.operator.run(once);
  expect(total(state)).toBe(7);
  expect(total(await app.operator.state(runId))).toBe(7);
});
