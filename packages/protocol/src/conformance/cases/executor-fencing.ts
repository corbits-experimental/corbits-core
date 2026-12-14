import type { ExecutorFactory } from "../../internal/executor.ts";
import type { PortResult } from "../../internal/events/intents.ts";
import type { Lease } from "../../internal/ports/lease.ts";
import { equal } from "./assert.ts";
import {
  eventsOf,
  executorFor,
  nodeStart,
  issue,
  scriptedPorts,
  scriptedDirector,
  type ExecutorFixture,
} from "./executor-support.ts";
import { integrityExecutorCases } from "./executor-integrity.ts";
import { fresh, live, type Case } from "./support.ts";

// Single writer: only the lease holder appends, and the
// store fences out a holder whose lease was handed over. The scenario
// second-executor-fenced holds the plain hand-over, and the scenario world
// checks in every scenario that an executor fences before it writes or
// calls (r[scenario.call.unfenced]); this needs a lease service that hands
// out a stale token.

const call = { id: "c", name: "t", arguments: {} };
const director = scriptedDirector({
  started: [issue("tools", "run", { call, grants: [] }, "i1")],
  i1: [{ type: "complete" }],
});

// The call is already on the wire: it ignores its signal and answers only
// when the case says so.
function lateCall(): {
  answer: PromiseWithResolvers<PortResult<unknown>>;
  ports: ReturnType<typeof scriptedPorts>;
} {
  const answer = Promise.withResolvers<PortResult<unknown>>();
  const ports = scriptedPorts({ "tools.run": () => answer.promise });
  return { answer, ports };
}

export const executorFencingCases: readonly Case<
  ExecutorFactory,
  ExecutorFixture
>[] = [
  {
    name: "an executor whose fence the store refuses, its lease already passed, returns lost having written nothing",
    rules: ["exec.fence.lost", "exec.lost"],
    run: async (make, fixture) => {
      const stores = await fixture.stores();
      const runId = fresh("run");
      await nodeStart(stores, director.ref, runId);
      // A later holder fenced the log, and the lease service then handed out
      // an older lease, so the store must refuse it before anything is read
      // or written.
      await stores.logStore.append({ runId, lease: 3, events: [] }, live());
      const stale: Lease = {
        ...stores.lease,
        acquire: () =>
          Promise.resolve({
            ok: true,
            lease: 2,
            expiresAt: new Date(Date.now() + 1_000).toISOString(),
          }),
      };
      const { ports } = lateCall();
      const executor = executorFor(
        make,
        { ...ports, ...stores, lease: stale },
        director,
      );
      equal(await executor.run(runId), { status: "lost", head: 1 }, "result");
      equal(
        (await eventsOf(stores, runId)).map((e) => e.kind),
        ["run.started"],
        "kinds",
      );
    },
  },
  ...integrityExecutorCases,
];
