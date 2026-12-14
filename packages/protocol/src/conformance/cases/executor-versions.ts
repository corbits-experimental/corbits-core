import {
  defineModule,
  directorRegistry,
  joinBytes,
  startRun,
  writeBlob,
  type Blobs,
  type Director,
  type Event,
  type ExecutorFactory,
  type LogStore,
  type RunId,
} from "../../index.ts";
import { bodyOf, SALT_BYTES } from "../../internal/blobs/stored.ts";
import { equal, like } from "./assert.ts";
import {
  counterIds,
  scriptedDirector,
  type ExecutorFixture,
  type Stores,
} from "./executor-support.ts";
import { fresh, live, type Case } from "./support.ts";

// Which version of a director a run is decided by, and what an executor
// that cannot read the run does.

type ExecutorCase = Case<ExecutorFactory, ExecutorFixture>;

const REF = "test/versioned";
const done = (output: string): Director["decide"] => {
  const complete = { type: "complete" as const, output: { ref: output } };
  return (_state, cause) => (cause.type === "started" ? [complete] : []);
};
const v1: Director = { ref: REF, hash: "hash-v1", decide: done("v1") };
const v2: Director = { ref: REF, hash: "hash-v2", decide: done("v2") };

async function started(stores: Stores, directorHash?: string): Promise<RunId> {
  const runId = fresh("run");
  const trigger = { type: "manual", payload: null };
  const hash = directorHash === undefined ? {} : { directorHash };
  const node = { ports: stores, executorId: "hub", ids: counterIds("hub") };
  await startRun(node, { runId, directorRef: REF, trigger, ...hash });
  return runId;
}

function executor(
  make: ExecutorFactory,
  ports: Stores & Record<string, unknown>,
  directors: readonly Director[],
  previous: readonly Director[] = [],
) {
  return make({
    executorId: "exec-v",
    ports,
    directors: directorRegistry(directors, previous),
    ids: counterIds("exec-v"),
    leaseTtlMs: 1_000,
  });
}

const decided = async (stores: Stores, runId: RunId) =>
  (await stores.logStore.read({ runId }, live())).map((e) => [e.kind, e.data]);

// Nobody else may take the lease when the executor took none; taken, it is
// given back for the case's next executor.
async function leaseFree(stores: Stores, runId: RunId): Promise<boolean> {
  const req = { runId, executorId: "other", ttlMs: 1_000 };
  const held = await stores.lease.acquire(req, live());
  if (!held.ok) return false;
  await stores.lease.release({ runId, lease: held.lease }, live());
  return true;
}

// A blob store in a map, so a case can hold a run's blobs back and then
// put them.
// `held` maps each name to the bytes stored under it, whatever the run.
export function mapBlobs(): Blobs & { readonly held: Map<string, Uint8Array> } {
  const held = new Map<string, Uint8Array>();
  const clear = (): Promise<void> => Promise.resolve(held.clear());
  return {
    held,
    put: async (req) => {
      const chunks: Uint8Array[] = [];
      const put = await writeBlob(req, (chunk) => void chunks.push(chunk));
      held.set(put.blob, joinBytes(chunks));
      return put;
    },
    get: (req) => {
      const stored = held.get(req.blob);
      return Promise.resolve(stored && bodyOf(stored, req));
    },
    stat: ({ ids }) =>
      Promise.resolve(
        ids.map((id) => {
          const stored = held.get(id);
          return stored && stored.length - SALT_BYTES;
        }),
      ),
    delete: clear,
    close: clear,
  };
}

// A run started with its trigger's payload in `blobs` (every payload spills).
async function spilled(stores: Stores, blobs: Blobs): Promise<RunId> {
  const runId = fresh("run");
  const trigger = { type: "manual", payload: "the whole request" };
  const node = {
    ports: { ...stores, blobs },
    executorId: "hub",
    ids: counterIds("hub"),
    spill: { over: 0 },
  };
  await startRun(node, { runId, directorRef: REF, trigger });
  return runId;
}

const paymentsAt = (version: number) =>
  defineModule({ name: "payments", version });

export const versionCases: readonly ExecutorCase[] = [
  {
    name: "a run started under a hash is decided by that version where it is held, and taken over by the current one where it is not",
    rules: ["director-version.pick#held", "director-version.pick#not-held"],
    run: async (make, fixture) => {
      const stores = await fixture.stores();
      const pinned = await started(stores, v1.hash);
      await executor(make, stores, [v2], [v1]).run(pinned);
      like(
        await decided(stores, pinned),
        [
          ["run.started", { directorHash: v1.hash }],
          ["director.resolved", { directorHash: v1.hash }],
          ["run.completed", { output: { ref: "v1" } }],
        ],
        "held",
      );
      const moved = await started(stores, v1.hash);
      await executor(make, stores, [v2]).run(moved);
      like(
        await decided(stores, moved),
        [
          ["run.started", { directorHash: v1.hash }],
          ["director.resolved", { directorHash: v2.hash }],
          ["run.completed", { output: { ref: "v2" } }],
        ],
        "taken over",
      );
    },
  },
  {
    name: "a director whose module does not read a version the run declares is refused `module-version`, with nothing written and no lease taken",
    rules: ["module-version.refused"],
    run: async (make, fixture) => {
      const stores = await fixture.stores();
      const runId = await started(stores);
      const parked = { ...scriptedDirector({}, REF), modules: [paymentsAt(1)] };
      await executor(make, stores, [parked]).run(runId);
      const moved = { ...v2, modules: [paymentsAt(2)] };
      equal(
        await executor(make, stores, [moved]).run(runId),
        {
          status: "refused",
          head: 2,
          refusal: {
            code: "module-version",
            message: `director "${REF}" carries payments@2, which reads 2, and the run was written under payments@1; add reads: [1] to payments`,
          },
        },
        "result",
      );
      equal((await decided(stores, runId)).length, 2, "nothing written");
      equal(await leaseFree(stores, runId), true, "no lease taken");
    },
  },
  {
    name: "a log in a format the executor does not read is refused unsupported-format, with nothing written and no lease taken",
    rules: ["format.unknown.executor", "exec.cycle.format"],
    run: async (make, fixture) => {
      const stores = await fixture.stores();
      const runId = await started(stores);
      // A store shared with a newer writer, whose events say format 2.
      const read: LogStore["read"] = async (req, signal) =>
        (await stores.logStore.read(req, signal)).map(
          (e) => Object.assign({}, e, { v: 2 }) as unknown as Event,
        );
      const logStore = { ...stores.logStore, read };
      equal(
        await executor(make, { ...stores, logStore }, [v1]).run(runId),
        {
          status: "refused",
          head: 0,
          refusal: {
            code: "unsupported-format",
            message: "seq 1: format 2, and this reader reads up to 1",
          },
        },
        "result",
      );
      equal((await decided(stores, runId)).length, 1, "nothing written");
      equal(await leaseFree(stores, runId), true, "no lease taken");
    },
  },
  {
    name: "a run that has not ended whose log names a value the executor's blob store does not hold, or that it has no blob store for, is refused blobs-absent, the message naming the value's seq, path and blob, with nothing written and no lease taken, and runs once the blob is there",
    rules: [
      "reading.absent.not-driven",
      "exec.cycle.blobs-absent",
      "exec.cycle.blobs-absent.message",
    ],
    run: async (make, fixture) => {
      const stores = await fixture.stores();
      const origin = mapBlobs();
      const runId = await spilled(stores, origin);
      const [blob] = origin.held.keys();
      const elsewhere = mapBlobs();
      const result = await executor(make, { ...stores, blobs: elsewhere }, [
        v1,
      ]).run(runId);
      const refusal = {
        code: "blobs-absent",
        message: `run ${runId} names values its blob store does not hold: seq 1 /trigger/payload ${String(blob)}`,
      };
      equal(result, { status: "refused", head: 0, refusal }, "result");
      const bare = await executor(make, stores, [v1]).run(runId);
      equal(bare.refusal, refusal, "with no blob store");
      equal((await decided(stores, runId)).length, 1, "nothing written");
      equal(await leaseFree(stores, runId), true, "no lease taken");
      for (const [id, bytes] of origin.held) elsewhere.held.set(id, bytes);
      const ports = { ...stores, blobs: elsewhere };
      equal(
        (await executor(make, ports, [v1]).run(runId)).status,
        "done",
        "with the blob",
      );
      like(
        (await decided(stores, runId)).at(-1),
        ["run.completed", { output: { ref: "v1" } }],
        "decided",
      );
    },
  },
  {
    name: "an ended run whose blobs were deleted reads as it is",
    rules: ["exec.cycle.absent.ended"],
    run: async (make, fixture) => {
      const stores = await fixture.stores();
      const blobs = mapBlobs();
      const runId = await spilled(stores, blobs);
      const ports = { ...stores, blobs };
      await executor(make, ports, [v1]).run(runId);
      await blobs.delete({ runId });
      equal(
        (await executor(make, ports, [v1]).run(runId)).status,
        "done",
        "erased",
      );
    },
  },
  {
    name: "having fenced, the executor reads on from the state it read before: what a newer writer appended meanwhile in a format it does not read is refused unsupported-format, its lease freed",
    rules: ["exec.fence.reads-on"],
    run: async (make, fixture) => {
      const stores = await fixture.stores();
      const runId = await started(stores);
      const [first] = await stores.logStore.read({ runId }, live());
      const newer = Object.assign({}, first, { seq: 2, v: 2 }) as Event;
      let fenced = false;
      const logStore: LogStore = {
        ...stores.logStore,
        append: (req, signal) => {
          fenced ||= req.events.length === 0;
          return stores.logStore.append(req, signal);
        },
        head: async (req, signal) =>
          (await stores.logStore.head(req, signal)) + (fenced ? 1 : 0),
        read: (req, signal) =>
          fenced && (req.fromSeq ?? 1) > 1
            ? Promise.resolve([newer])
            : stores.logStore.read(req, signal),
      };
      equal(
        await executor(make, { ...stores, logStore }, [v1]).run(runId),
        {
          status: "refused",
          head: 1,
          refusal: {
            code: "unsupported-format",
            message: "seq 2: format 2, and this reader reads up to 1",
          },
        },
        "result",
      );
      equal(await leaseFree(stores, runId), true, "lease freed");
    },
  },
];
