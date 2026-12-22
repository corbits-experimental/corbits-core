import { expect, test } from "bun:test";
import type {
  Executor,
  ExecutorFactory,
  ExecutorOptions,
  Lease,
  NewEvent,
} from "@corbits-experimental/core-protocol";
import {
  executorScenarios,
  runScenario,
  type Scenario,
} from "@corbits-experimental/core-protocol/conformance";
import { memory } from "./harness.ts";

// The reference scenario runner around
// executors written here to stray, or to ask its world a question.

const found = executorScenarios.find((s) => s.id === "invalid-output");
if (found === undefined) throw new Error("no scenario invalid-output");
// A started run and nothing asked of the director.
const idle: Scenario = {
  ...found,
  director: { ...found.director, decisions: [] },
  calls: {},
  expect: { log: [] },
};
const RUN = "run-1";

const verdict = (given: Scenario, make: ExecutorFactory): Promise<string> =>
  runScenario(given, make, memory).then(
    () => "passes",
    (error: unknown) => (error as Error).message,
  );

const steps = (...names: string[]): Scenario["steps"] =>
  names.map((run) => ({ run, result: { status: "done", head: 1 } }));

// An executor whose `run` is `body` and whose `stop` is recorded.
function probe(
  body: (options: ExecutorOptions) => Promise<number>,
  stopped: string[] = [],
): ExecutorFactory {
  return (options): Executor => ({
    run: async () => ({ status: "done", head: await body(options) }),
    stop: () => {
      stopped.push(options.executorId);
      return Promise.resolve();
    },
  });
}

test("the runner's lease answers `holder` with the holder, or nothing when none holds it, and `abandoned` with an empty list [scenario.lease.abandoned]", async () => {
  const seen: unknown[] = [];
  const make = probe(async ({ ports, executorId }) => {
    const lease = ports.lease as Lease;
    seen.push(await lease.holder({ runId: RUN }));
    const held = await lease.acquire({ runId: RUN, executorId, ttlMs: 1_000 });
    if (!held.ok) throw new Error("held");
    seen.push(
      await lease.holder({ runId: RUN }),
      await lease.abandoned({ limit: 10 }),
    );
    await lease.release({ runId: RUN, lease: held.lease, unfinished: true });
    seen.push(
      await lease.abandoned({ limit: 10 }),
      await lease.holder({ runId: RUN }),
    );
    return 1;
  });
  expect(await verdict({ ...idle, steps: steps("a") }, make)).toBe("passes");
  const holder = { executorId: "a", lease: 2, expiresAt: expect.any(String) };
  expect(seen).toEqual([undefined, holder, [], [], undefined]);
});

test("runScenario calls every executor's `stop()` once the steps are done, and also when a step fails, here a step naming an executor the scenario does not have [scenario.end.stop]", async () => {
  const stopped: string[] = [];
  const make = probe(() => Promise.resolve(1), stopped);
  const two = { ...idle, executors: { a: {}, b: {} } };
  expect(await verdict({ ...two, steps: steps("a", "b") }, make)).toBe(
    "passes",
  );
  expect(stopped).toEqual(["a", "b"]);
  expect(await verdict({ ...two, steps: steps("b", "ghost") }, make)).toBe(
    "no executor ghost",
  );
  expect(stopped).toEqual(["a", "b", "b"]);
});

// An executor that claims the run, fences, and appends `director.resolved`
// as the scenario expects it, but for `strays`.
const appends = (strays: Partial<NewEvent>): ExecutorFactory =>
  probe(async ({ ports, executorId }) => {
    const claim = { runId: RUN, executorId, ttlMs: 1_000 };
    const held = await ports.lease.acquire(claim);
    if (!held.ok) throw new Error("held");
    const { lease } = held;
    await ports.logStore.append({ runId: RUN, lease, events: [] });
    const event = {
      v: 1,
      runId: RUN,
      id: "x-1",
      actor: { executorId, lease },
      at: idle.clock,
      causationId: "e1",
      kind: "director.resolved",
      data: { directorRef: "d", directorHash: "h1" },
      ...strays,
    } as NewEvent;
    const request = { runId: RUN, expectedSeq: 1, lease, events: [event] };
    const appended = await ports.logStore.append(request);
    if (!appended.ok) throw new Error(appended.error);
    return 2;
  });

const resolved = found.expect.log.slice(0, 1);
const strayed: Scenario = {
  ...idle,
  steps: [{ run: "a", result: { status: "done", head: 2 } }],
  expect: { log: resolved },
};

test.each([
  ["nothing", {}, /^passes$/u],
  [
    "`at` is not `clock`",
    { at: "2030-01-01T00:00:00.000Z" },
    /^scenario invalid-output: seq 2: at 2030-01-01T00:00:00.000Z, not the clock's \[scenario\.compare\.envelope\]$/u,
  ],
  [
    "`causationId` names no event of the log",
    { causationId: "ghost" },
    /^scenario invalid-output: seq 2: causationId ghost names no event \[scenario\.compare\.envelope\]; log\/0\/cause differs: /u,
  ],
])(
  "runScenario fails a scenario whose appended event is as expected but for this: %s [scenario.compare.envelope]",
  async (_, strays, said) => {
    expect(await verdict(strayed, appends(strays))).toMatch(said);
  },
);
