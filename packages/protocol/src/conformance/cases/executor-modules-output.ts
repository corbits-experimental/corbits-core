import type { ExecutorFactory } from "../../index.ts";
import { ORDER, order, provider } from "./executor-modules-fixtures.ts";
import { moduleRefusedCases } from "./executor-modules-refused.ts";
import { equal, like } from "./assert.ts";
import {
  eventsOf,
  executorFor,
  nodeStart,
  type ExecutorFixture,
} from "./executor-support.ts";
import { fresh, type Case } from "./support.ts";

// What the executor records of a module adapter's answer.

const misshapen = (): unknown => ({ ok: true, output: { chargeId: 7 } });

export const moduleOutputCases: readonly Case<
  ExecutorFactory,
  ExecutorFixture
>[] = [
  {
    name: "a module adapter's output that does not fit the op's output shape is recorded as an outcome failed `invalid-output`",
    rules: ["port.module.invalid-output"],
    run: async (make, fixture) => {
      const stores = await fixture.stores();
      const runId = fresh("run");
      await nodeStart(stores, ORDER, runId);
      const adapter = { ...provider().adapter, charge: misshapen } as never;
      const ports = { ...stores, payments: adapter };
      await executorFor(make, ports, order("charge")).run(runId);
      const outcome = (await eventsOf(stores, runId)).find(
        (e) => e.kind === "outcome.payments:charge",
      );
      const error = { code: "invalid-output" };
      like(outcome?.data, { result: { ok: false, error } }, "outcome");
    },
  },
  {
    name: "a module op is called with the input its intent issued, which holds no key: the key the director gave is in the call's context",
    rules: ["port.ops.context.key.not-input"],
    run: async (make, fixture) => {
      const stores = await fixture.stores();
      const runId = fresh("run");
      await nodeStart(stores, ORDER, runId);
      const seen = provider();
      const ports = { ...stores, payments: seen.adapter };
      await executorFor(make, ports, order("charge", "order-7")).run(runId);
      equal(seen.inputs, [{ amount: 5 }], "inputs");
      equal(seen.calls, ["order-7"], "calls, by key");
    },
  },
  ...moduleRefusedCases,
];
