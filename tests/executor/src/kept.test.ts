// The state the reference executor keeps of a run between two `run` calls
//: what the next call reads of the log shows what was kept.

import { expect, test } from "bun:test";
import { createExecutor } from "@corbits-experimental/core-executor";
import {
  defineModule,
  type Director,
  type Executor,
  type LogStore,
  type RunId,
} from "@corbits-experimental/core-protocol";
import {
  live,
  nodeStart,
  scriptedDirector,
  type Stores,
} from "@corbits-experimental/core-protocol/conformance";
import { memoryStores } from "./harness.ts";

const REF = "test/kept";
const idle = scriptedDirector({ started: [], in1: [] }, REF);
const ends = scriptedDirector(
  { started: [], in1: [{ type: "complete" }] },
  REF,
);

interface Rig {
  readonly base: Stores;
  readonly runId: RunId;
  // The `fromSeq` of each log read `a` made, 1 when it asked for the whole log.
  readonly reads: number[];
  // The executor under test, whose director `serve` changes.
  readonly a: Executor;
  serve(director?: Director): void;
  // Fails `a`'s fence, the append with no events, while true.
  fenceOut(on: boolean): void;
  // Another executor on the same stores takes one input and appends it.
  grow(): Promise<number>;
}

let runs = 0;

const nudge = {
  kind: "input.signal",
  data: { inputId: "in1", signalName: "n", signalId: "s", payload: {} },
} as const;

// A run started and driven to rest once by `a`, which so keeps its state.
async function rested(first: Director = idle): Promise<Rig> {
  const base = memoryStores();
  const runId = `kept-${String((runs += 1))}`;
  const reads: number[] = [];
  let director: Director | undefined = first;
  let fenced = false;
  const logStore: LogStore = {
    ...base.logStore,
    read: (req, signal) => {
      reads.push(req.fromSeq ?? 1);
      return base.logStore.read(req, signal);
    },
    append: (req, signal) =>
      fenced && req.events.length === 0
        ? Promise.resolve({ ok: false, error: "LeaseLost" })
        : base.logStore.append(req, signal),
  };
  const directors = (): Promise<Director | undefined> =>
    Promise.resolve(director);
  const a = createExecutor({
    executorId: "exec-a",
    ports: { ...base, logStore },
    directors,
    leaseTtlMs: 1_000,
  });
  const b = createExecutor({
    executorId: "exec-b",
    ports: base,
    directors: () => Promise.resolve(first),
    leaseTtlMs: 1_000,
  });
  await nodeStart(base, REF, runId);
  expect((await a.run(runId)).status).toBe("idle");
  reads.length = 0;
  return {
    base,
    runId,
    reads,
    a,
    serve: (next) => void (director = next),
    fenceOut: (on) => void (fenced = on),
    grow: async () => {
      await base.inbox.push({ runId, input: nudge }, live());
      return (await b.run(runId)).head;
    },
  };
}

test("the executor keeps the last state of a run it drove to rest: its next `run` reads nothing of an unchanged log, and of a log another executor appended to only the events after the head it kept [executor.keeps.state]", async () => {
  const { a, runId, reads, grow } = await rested();
  const kept = await a.run(runId);
  expect(kept.status).toBe("idle");
  expect(reads).toEqual([]);
  expect(await grow()).toBeGreaterThan(kept.head);
  expect((await a.run(runId)).status).toBe("idle");
  expect(reads[0]).toBe(kept.head + 1);
  expect(reads).not.toContain(1);
});

test("a run the executor finds busy keeps the state it kept of it: the run after reads on from the head it kept [executor.keeps.state.busy]", async () => {
  const { a, base, runId, reads, grow } = await rested();
  const { head } = await a.run(runId);
  await grow();
  const held = await base.lease.acquire(
    { runId, executorId: "exec-c", ttlMs: 1_000 },
    live(),
  );
  if (!held.ok) throw new Error("lease not acquired");
  expect((await a.run(runId)).status).toBe("busy");
  await base.lease.release({ runId, lease: held.lease }, live());
  reads.length = 0;
  expect((await a.run(runId)).status).toBe("idle");
  expect(reads[0]).toBe(head + 1);
  expect(reads).not.toContain(1);
});

test("the kept state is dropped when the run ends: the next `run` reads its log from seq 1 [executor.keeps.state.dropped]", async () => {
  const { a, base, runId, reads } = await rested(ends);
  await base.inbox.push({ runId, input: nudge }, live());
  expect((await a.run(runId)).status).toBe("done");
  reads.length = 0;
  expect((await a.run(runId)).status).toBe("done");
  expect(reads[0]).toBe(1);
});

test("the kept state is dropped when the run's director is unresolved: once it resolves again the next `run` reads the log from seq 1 [executor.keeps.state.dropped]", async () => {
  const { a, runId, reads, serve } = await rested();
  serve();
  expect((await a.run(runId)).status).toBe("unresolved");
  expect(reads).toEqual([]);
  serve(idle);
  expect((await a.run(runId)).status).toBe("idle");
  expect(reads[0]).toBe(1);
});

test("the kept state is dropped when the fence finds a newer lease current: the run is `lost` and the next `run` reads the log from seq 1 [executor.keeps.state.dropped]", async () => {
  const { a, runId, reads, fenceOut } = await rested();
  fenceOut(true);
  expect((await a.run(runId)).status).toBe("lost");
  expect(reads).toEqual([]);
  fenceOut(false);
  // The lease it lost is not its own to release, so the run may be busy yet.
  await a.run(runId);
  expect(reads[0]).toBe(1);
});

test("a kept state is folded again from seq 1, with `moduleFold`, when the run's director now carries other modules than it was folded with [executor.modules.refold][exec.resolve]", async () => {
  const { a, runId, reads, serve } = await rested();
  const notes = defineModule({ name: "notes" });
  const withNotes = { ...idle, modules: [notes] };
  serve(withNotes);
  expect((await a.run(runId)).status).toBe("idle");
  expect(reads[0]).toBe(1);
  reads.length = 0;
  // Folded with these modules now: nothing is read again.
  expect((await a.run(runId)).status).toBe("idle");
  expect(reads).toEqual([]);
});
