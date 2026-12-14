import { afterAll, expect, test } from "bun:test";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type LogStore,
  type NewEvent,
} from "@corbits-experimental/core-protocol";
import {
  live,
  logStoreCases,
  logStoreNodeCases,
  logStoreSharedCases,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { createLogStoreJsonl } from "./index.ts";

const root = await mkdtemp(join(tmpdir(), "log-store-jsonl-"));
afterAll(() => rm(root, { recursive: true, force: true }));

let dirs = 0;
const freshDir = (): string => {
  dirs += 1;
  return join(root, String(dirs));
};

conformance(
  "log-store-jsonl",
  () => {
    const dir = freshDir();
    return Promise.resolve({
      port: createLogStoreJsonl({ dir }),
      another: () => Promise.resolve(createLogStoreJsonl({ dir })),
    });
  },
  [...logStoreCases, ...logStoreNodeCases, ...logStoreSharedCases],
);

const runId = "run-a_b";

function event(id: string, lease: number): NewEvent {
  return {
    v: 1,
    runId,
    id,
    at: "2026-11-24T10:00:00.000Z",
    actor: { executorId: "x", lease },
    kind: "checkpoint",
    data: { message: id },
  };
}

function append(
  store: LogStore,
  expectedSeq: number,
  lease: number,
  ids: string[],
): ReturnType<LogStore["append"]> {
  const events = ids.map((id) => event(id, lease));
  return store.append({ runId, expectedSeq, lease, events }, live());
}

const json = async (path: string): Promise<unknown> =>
  JSON.parse(await readFile(path, "utf8")) as unknown;

test("an uncommitted tail is never read and is cut by the next append [adapter.log-store.jsonl.read][adapter.log-store.jsonl.bytes]", async () => {
  const dir = freshDir();
  const store = createLogStoreJsonl({ dir });
  await append(store, 0, 1, ["a"]);
  const log = join(dir, runId);
  const committed = (await stat(join(log, "log.jsonl"))).size;
  expect(await json(join(log, "head.json"))).toMatchObject({
    bytes: committed,
  });
  await appendFile(join(log, "log.jsonl"), '{"torn":');
  expect(await store.read({ runId }, live())).toHaveLength(1);
  await append(store, 1, 1, ["b"]);
  expect((await store.read({ runId }, live())).map((e) => e.seq)).toEqual([
    1, 2,
  ]);
});

test("a retried terminal append still answers once the run has ended [adapter.log-store.jsonl.forgets]", async () => {
  const store = createLogStoreJsonl({ dir: freshDir() });
  const lease = 1;
  const ended: NewEvent = {
    ...event("end", 1),
    kind: "run.cancelled",
    data: {},
  } as NewEvent;
  const req = { runId, expectedSeq: 1, lease, events: [ended] };
  await append(store, 0, 1, ["a"]);
  expect(await store.append(req, live())).toEqual({ ok: true, head: 2 });
  expect(await store.append(req, live())).toEqual({ ok: true, head: 2 });
  expect(await append(store, 2, 1, ["end"])).toEqual({
    ok: false,
    error: "DuplicateEvent",
  });
});

test("a stray file or directory beside the runs is not listed as one", async () => {
  const dir = freshDir();
  const store = createLogStoreJsonl({ dir });
  await append(store, 0, 1, ["a"]);
  await writeFile(join(dir, ".DS_Store"), "");
  await mkdir(join(dir, "not a run"));
  expect((await store.listRuns({}, live())).runIds).toEqual([runId]);
});

test("log-store-jsonl keeps a run in `<dir>/<runId>/log.jsonl` and `head.json`, which holds the head, the committed bytes and the run's current token as `lease` [adapter.log-store.backing][adapter.log-store.token]", async () => {
  const dir = freshDir();
  await append(createLogStoreJsonl({ dir }), 0, 3, ["a"]);
  const files = await readdir(join(dir, runId));
  expect(files).toEqual(expect.arrayContaining(["head.json", "log.jsonl"]));
  const bytes = (await stat(join(dir, runId, "log.jsonl"))).size;
  const head = await json(join(dir, runId, "head.json"));
  expect(head).toMatchObject({ head: 1, bytes, lease: 3 });
});

test("log-store-jsonl numbers every append that adds events from the one counter of `<dir>/rev.json`, and keeps a run's latest number as `rev`, whether it has ended as `ended` and its run.started `labels` in head.json [adapter.log-store.rev]", async () => {
  const dir = freshDir();
  const store = createLogStoreJsonl({ dir });
  const trigger = { type: "manual", payload: null };
  const data = { directorRef: "d", trigger, labels: { tenant: "t" } };
  const first = { ...event("s", 1), kind: "run.started", data } as NewEvent;
  const other = { ...event("o", 1), runId: "other" };
  const last = { ...event("end", 1), kind: "run.cancelled", data: {} };
  const one = { runId, lease: 1 };
  await store.append({ ...one, expectedSeq: 0, events: [first] }, live());
  const second = { runId: "other", expectedSeq: 0, lease: 1, events: [other] };
  await store.append(second, live());
  expect(await json(join(dir, runId, "head.json"))).toMatchObject({ rev: 1 });
  const ending = { ...one, expectedSeq: 1, events: [last as NewEvent] };
  await store.append(ending, live());
  expect(await json(join(dir, "rev.json"))).toEqual({ rev: 3 });
  expect(await json(join(dir, "other", "head.json"))).toMatchObject({ rev: 2 });
  const head = await json(join(dir, runId, "head.json"));
  expect(head).toMatchObject({ rev: 3, ended: true, labels: { tenant: "t" } });
});

test("log-store-jsonl's `delete` removes the run's directory [adapter.log-store.delete]", async () => {
  const dir = freshDir();
  const store = createLogStoreJsonl({ dir });
  await append(store, 0, 1, ["a"]);
  await store.delete({ runId }, live());
  expect(await readdir(dir)).not.toContain(runId);
});
