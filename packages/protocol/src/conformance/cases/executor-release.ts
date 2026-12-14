import type { ExecutorFactory, RunId } from "../../index.ts";
import { check, equal } from "./assert.ts";
import {
  append,
  executorFor,
  listTools,
  ok,
  scriptedDirector,
  setup,
  signalInput,
  type ExecutorFixture,
  type Stores,
} from "./executor-support.ts";
import { live, type Case } from "./support.ts";

async function abandoned(stores: Stores, runId: RunId): Promise<boolean> {
  const listed = await stores.lease.abandoned({ limit: 10_000 }, live());
  return listed.some((run) => run.runId === runId);
}

// The kinds of each batch of events appended to `stores`' log from here on.
function batchesOf({ logStore }: Stores): string[][] {
  const store = logStore.append.bind(logStore);
  const batches: string[][] = [];
  logStore.append = (req, signal) => {
    if (req.events.length > 0) batches.push(req.events.map((e) => e.kind));
    return store(req, signal);
  };
  return batches;
}

const NOT_FOUND = {
  code: "director-not-found",
  message: "no director resolves test/director",
};

// What an executor leaves for the next one to find. A
// scenario's store answers no append `owed`, so this one is a case.
export const releaseCases: readonly Case<ExecutorFactory, ExecutorFixture>[] = [
  {
    name: "a run that returns idle after an append the store answered owed is released unfinished",
    rules: ["exec.lease.release", "port.log.owed.released"],
    run: async (make, fixture) => {
      const resting = scriptedDirector({
        started: [append("checkpoint", { message: "owing" })],
      });
      const run = await setup(make, fixture, {}, resting);
      const { logStore } = run.stores;
      const store = logStore.append.bind(logStore);
      logStore.append = async (req, signal) => {
        const result = await store(req, signal);
        return result.ok && req.events.length > 0
          ? { ...result, owed: true }
          : result;
      };
      equal((await run.start()).status, "idle", "status");
      check(await abandoned(run.stores, run.runId), "not abandoned");
    },
  },
  {
    name: "the executor appends each cause, an input or an outcome, in one batch with the decisions and intents decided on it, so no append leaves a cause without its decision; the batch that decides on `run.started`, which is appended alone, begins with `director.resolved`; and a decision names as its cause `run.started` itself when it is decided on the start, the outcome event when on an outcome",
    rules: [
      "log.append.cause-batch",
      "log.append.cause-batch.director-resolved",
      "event.causation.cause",
    ],
    run: async (make, fixture) => {
      const director = scriptedDirector({
        started: [append("checkpoint", { message: "began" }), listTools("t1")],
        t1: [{ type: "complete" }],
      });
      const handlers = { "tools.list": ok({ tools: [] }) };
      const run = await setup(make, fixture, handlers, director);
      const batches = batchesOf(run.stores);
      equal((await run.start()).status, "done", "status");
      equal(
        batches,
        [
          ["run.started"],
          ["director.resolved", "checkpoint", "intent.tools.list"],
          ["outcome.tools.list", "run.completed"],
        ],
        "batches",
      );
      const [started, resolved, noted, , outcome, completed] =
        await run.events();
      equal(
        [resolved?.causationId, noted?.causationId, completed?.causationId],
        [started?.id, started?.id, outcome?.id],
        "causes",
      );
    },
  },
  {
    name: "the first batch decided under a changed director, one an executor resolves under another hash than the log's last `director.resolved`, begins, after its cause, with `director.resolved`, and the decisions in it name that cause, the input event, as theirs",
    rules: [
      "log.append.cause-batch.director-resolved",
      "event.causation.cause",
    ],
    run: async (make, fixture) => {
      const before = scriptedDirector({ started: [] });
      const run = await setup(make, fixture, {}, before);
      equal((await run.start()).status, "idle", "status");
      await run.push(signalInput("s1"));
      const batches = batchesOf(run.stores);
      const changed = {
        ...scriptedDirector({ s1: [{ type: "complete" }] }),
        hash: "hash-changed",
      };
      const next = executorFor(make, run.ports, changed, "exec-b");
      equal((await next.run(run.runId)).status, "done", "status");
      equal(
        batches,
        [["input.signal", "director.resolved", "run.completed"]],
        "batches",
      );
      const [, , input, resolved, completed] = await run.events();
      equal(
        [resolved?.causationId, completed?.causationId],
        [input?.id, input?.id],
        "causes",
      );
    },
  },
  {
    name: "a sole executor (`failUnresolved`) that cannot resolve the director of a run already decided on appends `run.failed` (`director-not-found`) on its own, the one decision appended without its cause in its batch, and it names `run.started` as its cause",
    rules: ["log.append.cause-batch.unresolved"],
    run: async (make, fixture) => {
      const resting = scriptedDirector({ started: [] });
      const run = await setup(make, fixture, {}, resting);
      equal((await run.start()).status, "idle", "status");
      const batches = batchesOf(run.stores);
      const other = scriptedDirector({}, "test/other");
      const sole = executorFor(make, run.ports, other, "exec-b", 1_000, true);
      equal((await sole.run(run.runId)).status, "done", "status");
      equal(batches, [["run.failed"]], "batches");
      const [started, , failed] = await run.events();
      equal(failed?.causationId, started?.id, "cause");
      equal(failed?.data, { error: NOT_FOUND }, "error");
    },
  },
  {
    name: "a run that returns idle, and one that returns done, with no append answered owed is released clean",
    rules: ["exec.lease.release"],
    run: async (make, fixture) => {
      const resting = scriptedDirector({ started: [] });
      const waits = await setup(make, fixture, {}, resting);
      equal((await waits.start()).status, "idle", "status");
      check(!(await abandoned(waits.stores, waits.runId)), "idle abandoned");
      const ending = scriptedDirector({ started: [{ type: "complete" }] });
      const ends = await setup(make, fixture, {}, ending);
      equal((await ends.start()).status, "done", "status");
      check(!(await abandoned(ends.stores, ends.runId)), "done abandoned");
    },
  },
];
