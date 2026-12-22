import type { ExecutorFactory } from "../../index.ts";
import {
  ORDER,
  order,
  payments,
  provider,
} from "./executor-modules-fixtures.ts";
import { equal } from "./assert.ts";
import {
  eventsOf,
  executorFor,
  kindsOf,
  nodeStart,
  scriptedDirector,
  type ExecutorFixture,
} from "./executor-support.ts";
import { fresh, type Case } from "./support.ts";

// What an executor refuses of a director's module: an adapter that lacks
// one of its ops, and a command that does not fit its shapes.

export const moduleRefusedCases: readonly Case<
  ExecutorFactory,
  ExecutorFixture
>[] = [
  {
    name: "a director whose module's adapter lacks an op the module has is refused unserved-module, its message naming the op, the log untouched",
    rules: ["exec.resolve.unserved-module"],
    run: async (make, fixture) => {
      const stores = await fixture.stores();
      const runId = fresh("run");
      await nodeStart(stores, ORDER, runId);
      const { charge: _charge, ...partial } = provider().adapter;
      const ports = { ...stores, payments: partial as never };
      equal(
        await executorFor(make, ports, order("charge")).run(runId),
        {
          status: "refused",
          head: 1,
          refusal: {
            code: "unserved-module",
            message: `director "${ORDER}" uses payments@1, and the "payments" adapter has no charge op`,
          },
        },
        "result",
      );
      equal(await kindsOf(stores, runId), ["run.started"], "log");
    },
  },
  {
    name: "a module's command that does not fit the module's shapes fails the run invalid-commands, its message naming the kind and the field, and nothing of the list is appended",
    rules: ["module.checked.command"],
    run: async (make, fixture) => {
      const stores = await fixture.stores();
      const runId = fresh("run");
      await nodeStart(stores, ORDER, runId);
      const misfit = payments.ops.charge.issue({ amount: "5" as never }, "c1");
      const director = {
        ...scriptedDirector({ started: [misfit] }, ORDER),
        modules: [payments],
      };
      const ports = { ...stores, payments: provider().adapter };
      const result = await executorFor(make, ports, director).run(runId);
      equal(result.status, "done", "status");
      const events = await eventsOf(stores, runId);
      equal(
        events.map((e) => e.kind),
        ["run.started", "director.resolved", "run.failed"],
        "log",
      );
      equal(
        events.at(-1)?.data,
        {
          error: {
            code: "invalid-commands",
            message:
              "intent.payments:charge: amount must be a number (was a string)",
          },
        },
        "failure",
      );
    },
  },
];
