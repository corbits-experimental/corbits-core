import { expect, test } from "bun:test";
import { createExecutor } from "@corbits-experimental/core-executor";
import {
  createBlobsMemory,
  type Director,
  type Inbox,
  type LogStore,
  type NewInput,
} from "@corbits-experimental/core-protocol";
import {
  listTools,
  live,
  nodeStart,
  ok,
  scriptedDirector,
} from "@corbits-experimental/core-protocol/conformance";
import { memoryStores, setup } from "./harness.ts";

const noTools = { "tools.list": ok({ tools: [] }) };

// Everything after the open is folded from what the executor appends, never
// read back: a run's cost grows with its log, not with the log's square.
test("an executor reads a run's log once, however many causes it decides [exec.cycle.read]", async () => {
  const calls = 200;
  const director: Director = {
    ref: "looping",
    hash: "looping-1",
    decide: (_state, cause) => {
      const done =
        cause.type === "outcome"
          ? Number(cause.intent.data.intentId.slice(1)) + 1
          : 0;
      return done === calls
        ? [{ type: "complete" }]
        : [listTools(`i${String(done)}`)];
    },
  };
  const base = memoryStores();
  let read = 0;
  const logStore: LogStore = {
    ...base.logStore,
    read: async (req, signal) => {
      const events = await base.logStore.read(req, signal);
      read += events.length;
      return events;
    },
  };
  const { start, events } = await setup(noTools, director, {
    stores: { ...base, logStore },
  });
  expect((await start()).status).toBe("done");
  expect(read).toBe(1);
  expect(await events()).toHaveLength(3 + 2 * calls);
});

test("an executor reads a run's state from its log, and its next run of the run starts from the state it kept, reading none of the log again [exec.cycle.read]", async () => {
  const base = memoryStores();
  const reads: number[] = [];
  const logStore: LogStore = {
    ...base.logStore,
    read: (req, signal) => {
      reads.push(req.fromSeq ?? 1);
      return base.logStore.read(req, signal);
    },
  };
  const waiting: Director = { ref: "waiting", hash: "w", decide: () => [] };
  const { start, executor, runId } = await setup({}, waiting, {
    stores: { ...base, logStore },
  });
  expect(await start()).toEqual({ status: "idle", head: 2 });
  expect(reads[0]).toBe(1);
  reads.length = 0;
  expect(await executor.run(runId)).toEqual({ status: "idle", head: 2 });
  expect(reads).toEqual([]);
});

test("a waiting pull that fails while a call is in flight is tried again after 1 s, and the call is still recorded [executor.inbox.retry]", async () => {
  const base = memoryStores();
  let failures = 0;
  const waited: number[] = [];
  const inbox: Inbox = {
    ...base.inbox,
    pull: (req, signal) => {
      if (req.waitMs !== undefined) waited.push(performance.now());
      if (req.waitMs !== undefined && failures === 0) {
        failures += 1;
        return Promise.reject(new Error("long poll dropped"));
      }
      return base.inbox.pull(req, signal);
    },
  };
  const director = scriptedDirector({
    started: [listTools("slow")],
    slow: [{ type: "complete" }],
  });
  const { start, kinds } = await setup(
    {
      "tools.list": async () => {
        await Bun.sleep(1_100);
        return { ok: true, output: { tools: [] } };
      },
    },
    director,
    { stores: { ...base, inbox } },
  );
  expect((await start()).status).toBe("done");
  expect(failures).toBe(1);
  const [failed = 0, again = 0] = waited;
  expect(again - failed).toBeGreaterThanOrEqual(990);
  expect(again - failed).toBeLessThan(1_100);
  expect((await kinds()).slice(-2)).toEqual([
    "outcome.tools.list",
    "run.completed",
  ]);
});

// `base`'s inbox, with each pull's request and how many inputs it answered
// (none when the pull was cut short).
function notingPulls(base: Inbox) {
  const pulls: { max: number; waitMs: number | undefined; took: number }[] = [];
  const inbox: Inbox = {
    ...base,
    pull: async (req, signal) => {
      const pull = { max: req.max, waitMs: req.waitMs, took: 0 };
      pulls.push(pull);
      const took = await base.pull(req, signal);
      pull.took = took.length;
      return took;
    },
  };
  return { inbox, pulls };
}

const signalInput = (inputId: string, signalName = "n"): NewInput => ({
  kind: "input.signal",
  data: { inputId, signalName, signalId: inputId, payload: {} },
});

test("while a call is in flight the executor makes one pull, with `waitMs` of 30 s, and the call settling ends that wait at once: it polls on no interval [executor.inbox.wait]", async () => {
  const base = memoryStores();
  const { inbox, pulls } = notingPulls(base.inbox);
  const director = scriptedDirector({
    started: [listTools("slow")],
    slow: [{ type: "complete" }],
  });
  const { start } = await setup(
    {
      "tools.list": async () => {
        await Bun.sleep(100);
        return { ok: true, output: { tools: [] } };
      },
    },
    director,
    { stores: { ...base, inbox } },
  );
  const began = performance.now();
  expect((await start()).status).toBe("done");
  expect(performance.now() - began).toBeLessThan(5_000);
  expect(pulls.filter((p) => p.waitMs !== undefined)).toEqual([
    { max: 32, waitMs: 30_000, took: 0 },
  ]);
});

test("the executor pulls at most 32 inputs at once: of 40 queued it takes 32, then 8 [executor.inbox.batch]", async () => {
  const base = memoryStores();
  const { inbox, pulls } = notingPulls(base.inbox);
  const { runId, start, kinds } = await setup(
    {},
    scriptedDirector({ started: [] }),
    { stores: { ...base, inbox } },
  );
  const queued = Array.from({ length: 40 }, (_, i) =>
    signalInput(`in${String(i)}`),
  );
  await Promise.all(
    queued.map((input) => base.inbox.push({ runId, input }, live())),
  );
  expect((await start()).status).toBe("idle");
  expect(pulls.map((p) => p.max)).toEqual([32, 32, 32]);
  expect(pulls.map((p) => p.took)).toEqual([32, 8, 0]);
  expect((await kinds()).filter((k) => k === "input.signal")).toHaveLength(40);
});

test("an executor given no `clock` and no `ids` stamps what it appends with the time now and gives each event a UUID of its own [executor.defaults.clock-ids]", async () => {
  const stores = memoryStores();
  const director = scriptedDirector({ started: [{ type: "complete" }] });
  const executor = createExecutor({
    executorId: "exec-a",
    ports: stores,
    directors: () => Promise.resolve(director),
  });
  await nodeStart(stores, director.ref, "run-defaults");
  const before = Date.now();
  expect((await executor.run("run-defaults")).status).toBe("done");
  const after = Date.now();
  const [, ...appended] = await stores.logStore.read({ runId: "run-defaults" });
  expect(appended.map((e) => e.kind)).toEqual([
    "director.resolved",
    "run.completed",
  ]);
  for (const { id, at } of appended) {
    expect(id).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u);
    expect(Date.parse(at)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(at)).toBeLessThanOrEqual(after);
  }
  expect(new Set(appended.map((e) => e.id)).size).toBe(appended.length);
});

test("a pulled input too large for an event even with every payload spilled is recorded `input.refused` with code `too-large`, and acked [executor.too-large.input]", async () => {
  const stores = { ...memoryStores(), blobs: createBlobsMemory() };
  const { runId, start, events } = await setup(
    {},
    scriptedDirector({ started: [] }),
    { stores },
  );
  await stores.inbox.push(
    { runId, input: signalInput("big", "n".repeat(300_000)) },
    live(),
  );
  expect((await start()).status).toBe("idle");
  const refused = (await events()).find((e) => e.kind === "input.refused");
  expect(refused?.data).toMatchObject({
    inputId: "big",
    kind: "input.signal",
    code: "too-large",
    message: expect.stringContaining("over the 262144 an event may be"),
  });
  expect(await stores.inbox.pull({ runId, max: 32 }, live())).toEqual([]);
});
