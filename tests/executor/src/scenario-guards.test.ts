import { expect, test } from "bun:test";
import type {
  ExecutorFactory,
  ExecutorOptions,
  NewEvent,
  NewInput,
  PortContext,
} from "@corbits-experimental/core-protocol";
import {
  runScenario,
  type Scenario,
} from "@corbits-experimental/core-protocol/conformance";
import { memory } from "./harness.ts";

// The orderings the scenario world guards, each shown by an executor written
// here to break it, which the runner must report citing the rule.

const RUN = "run-1";
const CLOCK = "2026-01-01T00:00:00.000Z";
const started = {
  seq: 1,
  kind: "run.started",
  actor: { executorId: "node", lease: 1 },
  data: { directorRef: "d", trigger: { type: "manual", payload: {} } },
};
const listed = { answer: { ok: true, output: { tools: [] } } } as const;
const base: Scenario = {
  id: "guarded",
  rule: "a world whose executor is written here",
  clock: CLOCK,
  log: [started],
  director: { ref: "d", hash: "h1", decisions: [] },
  executors: { a: {} },
  calls: { i1: listed, i2: listed },
  steps: [{ run: "a", result: { status: "done", head: 1 } }],
  expect: { log: [] },
};
const signal: NewInput = {
  kind: "input.signal",
  data: { inputId: "in1", signalName: "n", signalId: "in1", payload: {} },
};

const verdict = (given: Scenario, make: ExecutorFactory): Promise<string> =>
  runScenario(given, make, memory).then(
    () => "passes",
    (error: unknown) => (error as Error).message,
  );

type Body = (options: ExecutorOptions, lease: number) => Promise<void>;

// An executor that takes the lease, fences unless told not to, then does
// `body`.
const probe =
  (body: Body, fences = true): ExecutorFactory =>
  (options) => ({
    run: async () => {
      const { ports, executorId } = options;
      const claim = { runId: RUN, executorId, ttlMs: 60_000 };
      const held = await ports.lease.acquire(claim);
      if (!held.ok) throw new Error("held");
      const { lease } = held;
      if (fences)
        await ports.logStore.append({ runId: RUN, lease, events: [] });
      await body(options, lease);
      return { status: "done", head: 1 };
    },
    stop: () => Promise.resolve(),
  });

const event = (
  options: ExecutorOptions,
  lease: number,
  kind: string,
  data: unknown,
  n: number,
): NewEvent =>
  ({
    v: 1,
    runId: RUN,
    id: `x-${String(n)}`,
    actor: { executorId: options.executorId, lease },
    at: CLOCK,
    kind,
    data,
  }) as NewEvent;

const context = (intentId: string): PortContext =>
  ({ runId: RUN, intentId, directorRef: "d" }) as PortContext;

const list = (options: ExecutorOptions, intentId: string): Promise<unknown> =>
  options.ports.tools?.list(
    {},
    context(intentId),
    new AbortController().signal,
  ) ?? Promise.reject(new Error("no tools"));

test("a call whose intent's append the store has not answered ok is reported [scenario.call.unlogged][intent.order]", async () => {
  const make = probe(async (options) => {
    await list(options, "i1");
  });
  expect(await verdict(base, make)).toContain(
    "a called tools.list for i1 before its intent's append was answered ok [scenario.call.unlogged][intent.order]",
  );
});

test("an append, and a call, under a lease the store has not yet fenced with are reported [scenario.call.unfenced][exec.order.fence-first][log.append.fencing.first]", async () => {
  const actor = { executorId: "x", lease: 1 };
  const resolved = {
    seq: 2,
    kind: "director.resolved",
    actor,
    cause: 1,
    data: { directorRef: "d", directorHash: "h1" },
  };
  const inFlight = {
    seq: 3,
    kind: "intent.tools.list",
    actor,
    data: { intentId: "i1", input: {} },
  };
  const calls = probe(async (options) => {
    await list(options, "i1");
  }, false);
  const log = [started, resolved, inFlight];
  const said = await verdict({ ...base, log }, calls);
  expect(said).toContain(
    "a called tools.list for i1 before its fence was answered ok [scenario.call.unfenced][exec.order.fence-first]",
  );
  expect(said).not.toContain("[scenario.call.unlogged]");
  const appends = probe(async (options, lease) => {
    const data = { directorRef: "d", directorHash: "h1" };
    const events = [event(options, lease, "director.resolved", data, 1)];
    await options.ports.logStore.append({ runId: RUN, lease, events });
  }, false);
  expect(await verdict(base, appends)).toContain(
    "an append of 1 under lease 2 before its fence was answered ok [scenario.call.unfenced][exec.order.fence-first]",
  );
});

const pushed: Scenario = {
  ...base,
  steps: [{ push: signal }, ...base.steps],
};

test("a decision asked on a cause the log already holds is reported, a cause appended apart from its decisions [scenario.decision.stored-cause][log.append.cause-batch]", async () => {
  const make = probe(async (options, lease) => {
    const { logStore, inbox } = options.ports;
    const [input] = await inbox.pull({ runId: RUN, max: 1 });
    if (input === undefined) throw new Error("no input");
    const stored = event(options, lease, input.kind, input.data, 1);
    const req = { runId: RUN, expectedSeq: 1, lease, events: [stored] };
    await logStore.append(req);
    const director = await options.directors("d");
    const [read] = await logStore.read({ runId: RUN, fromSeq: 2 });
    const cause = { type: "input", event: read } as never;
    director?.decide({} as never, cause);
  });
  expect(await verdict(pushed, make)).toContain(
    "decide 1 on x-1, a cause the log already holds [scenario.decision.stored-cause][log.append.cause-batch]",
  );
});

test("an ack of an input the log does not hold is reported [scenario.ack.unstored][exec.input.acked]", async () => {
  const make = probe(async (options) => {
    const { inbox } = options.ports;
    const [input] = await inbox.pull({ runId: RUN, max: 1 });
    await inbox.ack({ runId: RUN, inputIds: [input?.data.inputId ?? ""] });
  });
  expect(await verdict(pushed, make)).toContain(
    "an ack of in1 before the log held it [scenario.ack.unstored][exec.input.acked]",
  );
});

test("a director resolved under another hash than the run's is reported [scenario.director.hash][director-version.resolve]", async () => {
  const make = probe(async (options) => {
    await options.directors("d", "h9");
  });
  expect(await verdict(base, make)).toContain(
    "a resolved the director under h9, not none [scenario.director.hash][director-version.resolve]",
  );
});

test("at rest the world answers the call whose intent has the lowest seq first, whichever started first [scenario.rest.answers]", async () => {
  const answered: string[] = [];
  const make = probe(async (options, lease) => {
    const intent = (id: string, n: number) =>
      event(
        options,
        lease,
        "intent.tools.list",
        { intentId: id, input: {} },
        n,
      );
    const events = [intent("i1", 1), intent("i2", 2)];
    const req = { runId: RUN, expectedSeq: 1, lease, events };
    await options.ports.logStore.append(req);
    const call = (id: string) =>
      list(options, id).then(() => void answered.push(id));
    await Promise.all([call("i2"), call("i1")]);
  });
  await verdict(base, make);
  expect(answered).toEqual(["i1", "i2"]);
});
