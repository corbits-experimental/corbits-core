// The names GUIDE.md gives for the steps of a log.
import { expect, test } from "bun:test";
import { defineModule, Failed, type, workflow } from "../../index.ts";
import { testRuntime } from "../../testing.ts";
import { add, bank } from "./pieces.ts";

test("the names of steps, undos, repeats and deadlines", async () => {
  const all = workflow({
    name: "all",
    version: "1",
    uses: [add, bank],
    *run(flow) {
      yield* flow.call(add, { n: 1 }, { undo: () => flow.call(add, { n: 9 }) });
      yield* flow.call(add, { n: 2 });
      yield* flow.call(add, { n: 3 }, { name: "gift" });
      yield* flow.sleep("1s");
      yield* flow.receive(bank.inputs.paid, { timeout: "1m" });
    },
  });
  const heard: string[] = [];
  await using app = testRuntime({ onWarning: (m) => heard.push(m) });
  const run = await app.start(all);
  await app.pass("1s");
  await app.pass("1m");
  const { error } = await run.settled();
  expect(error).toBeInstanceOf(Failed);
  expect(error?.code).toBe("timeout");
  const names = (await run.log()).flatMap((e) =>
    e.kind === "step.started" ? [e.data.stepId] : [],
  );
  expect(names).toEqual([
    "add",
    "add-2",
    "gift",
    "sleep",
    "paid-timeout",
    "paid",
    "undo-add",
  ]);
});

const till = defineModule({
  name: "till",
  ops: { charge: { input: type({ n: "number" }), output: type("number") } },
});

test("a step without a name is named for its tool, its op, its workflow or its input, else for what it is, and the time a receive may take `<name>-timeout` [sdk.durable.step-name]", async () => {
  const helper = workflow({
    name: "helper",
    version: "1",
    *run(flow) {
      yield* flow.now();
      return null;
    },
  });
  const all = workflow({
    name: "all",
    version: "1",
    uses: [add, bank, till, helper],
    *run(flow) {
      yield* flow.now();
      yield* flow.all([
        flow.call(add, { n: 1 }),
        flow.call(till.ops.charge, { n: 1 }),
        flow.child(helper, null),
        flow.sleep("1s"),
        flow.sleep(new Date("2030-01-01T00:00:00Z")),
        flow.message(),
        flow.receive(bank.inputs.paid, { timeout: "1m" }),
      ]);
    },
  });
  await using app = testRuntime({
    adapters: {
      till: till.adapter({ charge: ({ n }) => ({ ok: true, output: n }) }),
    },
  });
  const run = await app.start(all);
  await app.pass("1s");
  const names = (await run.log()).flatMap((e) =>
    e.kind === "step.started" ? [e.data.stepId] : [],
  );
  expect(names).toEqual([
    "now",
    "add",
    "charge",
    "helper",
    "sleep",
    "sleep-2",
    "message",
    "paid-timeout",
    "paid",
  ]);
  await run.cancel("enough");
});
