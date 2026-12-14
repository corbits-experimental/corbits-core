import { expect, test } from "bun:test";
import {
  FORMAT,
  followEvents,
  forkRun,
  moduleFold,
  parseEvent,
  readState,
  runState,
  runStates,
  UnsupportedFormat,
  verifyLog,
  type Event,
  type LogStore,
} from "../index.ts";

// What the format takes of a value is in conformance/parse/; what is left
// here is what no row can carry: a number's spelling in JSON text, which a
// row loses once it is read, the folds' thrown class, and the readers that
// read a store.

const envelope = {
  v: FORMAT,
  runId: "r",
  id: "e1",
  at: "2026-12-09T10:00:00.000Z",
  actor: { executorId: "x", lease: 1 },
};
const started = {
  ...envelope,
  seq: 1,
  kind: "run.started",
  data: { directorRef: "d", trigger: { type: "manual", payload: null } },
} as Event;
const newer = { ...started, v: 2 } as unknown as Event;
const failure = {
  code: "unsupported-format",
  message: "seq 1: format 2, and this reader reads up to 1",
};

// A reader takes any JSON number with an integral value where an integer
// is required.
test("an integer written with a fraction or an exponent is read as that integer", () => {
  const text = JSON.stringify(started)
    .replace('"v":1', '"v":1.0')
    .replace('"seq":1', '"seq":1e0');
  expect(text).toContain('"seq":1e0');
  expect(parseEvent(JSON.parse(text))).toEqual({ ok: true, value: started });
});

// A store holding a newer writer's events, as one shared with a newer fleet
// would.
const store = {
  read: () => Promise.resolve([newer]),
  head: () => Promise.resolve(1),
} as unknown as LogStore;

// What `readRun` answers is in reads/read-run.jsonl; `forkRun` reads a
// store, and `verifyLog` gives the message as its verdict's reason, which
// the verify rows leave out.
test("`forkRun` answers the `unsupported-format` refusal as its refusal, and `verifyLog` its message as its verdict's reason at that seq [format.unknown.readers]", async () => {
  const node = {
    ports: {
      logStore: store,
      lease: undefined as never,
      inbox: undefined as never,
    },
    executorId: "h",
  };
  expect(await forkRun(node, { from: "r", through: 1 })).toEqual({
    ok: false,
    error: failure,
  });
  expect(await verifyLog([newer], { schemes: [] })).toEqual({
    ok: false,
    seq: 1,
    reason: failure.message,
  });
});

const thrown = async (read: () => unknown): Promise<unknown> => {
  try {
    await read();
  } catch (error) {
    return error instanceof UnsupportedFormat ? error.failure : error;
  }
  return undefined;
};

test("a fold (`runState`, `moduleFold`, `readState`, `runStates`) and `followEvents` throw the `unsupported-format` refusal as `UnsupportedFormat`, whose `failure` it is [format.unknown.thrown]", async () => {
  expect(await thrown(() => runState.fold([newer]))).toEqual(failure);
  expect(await thrown(() => moduleFold([]).fold([newer]))).toEqual(failure);
  expect(await thrown(() => readState(store, { runId: "r" }))).toEqual(failure);
  expect(await thrown(() => runStates(store).state("r"))).toEqual(failure);
  const followed = followEvents(store, { runId: "r" }, () => Promise.resolve());
  const iterator = followed[Symbol.asyncIterator]();
  expect(await thrown(() => iterator.next())).toEqual(failure);
});

// A log `followEvents` reads, with every call it makes noted.
function following(kinds: string[]) {
  const calls: string[] = [];
  const log: Event[] = [];
  const add = (...more: string[]): void => {
    for (const kind of more) {
      const seq = log.length + 1;
      log.push({ ...envelope, id: `e${String(seq)}`, seq, kind } as Event);
    }
  };
  add(...kinds);
  const reader: Pick<LogStore, "read" | "head" | "listRuns"> = {
    read: ({ fromSeq = 1, limit = Infinity }) => {
      calls.push(`read ${String(fromSeq)} ${String(limit)}`);
      return Promise.resolve(log.slice(fromSeq - 1, fromSeq - 1 + limit));
    },
    head: () => Promise.resolve(log.length),
    listRuns: () => Promise.resolve({ runIds: [] }),
  };
  return { reader, calls, add };
}

const never = (): Promise<void> => Promise.withResolvers<void>().promise;
// What a follower with nothing to read does: it reads, arms `wait`, checks
// the head and reads again.
const cycle = (seq: number): string[] => {
  const read = `read ${String(seq)} Infinity`;
  return [read, "wait", "head", read];
};

async function seqsOf(events: AsyncIterable<Event>): Promise<number[]> {
  const seqs = [];
  for await (const event of events) seqs.push(event.seq);
  return seqs;
}

test("`followEvents` yields the events from `fromSeq` (1 unless given) in pages of `limit`, then each as it is appended, and ends after the terminal event, an outcome logged after it not yielded [log.read.follow.pages][log.read.follow.ends]", async () => {
  const { reader, calls, add } = following(["run.started", "checkpoint"]);
  const wait = (): Promise<void> => {
    add("checkpoint", "run.completed", "outcome.tools.call");
    return Promise.resolve();
  };
  const all = followEvents(reader, { runId: "r", limit: 2 }, wait);
  expect(await seqsOf(all)).toEqual([1, 2, 3, 4]);
  expect(calls).toEqual(["read 1 2", "read 3 2", "read 3 2"]);
  const later = followEvents(reader, { runId: "r", fromSeq: 3 }, wait);
  expect(await seqsOf(later)).toEqual([3, 4]);
});

test("`followEvents` ends, rather than fails, once `signal` has fired, which it checks between reads [log.read.follow.ends]", async () => {
  const { reader } = following(["run.started", "checkpoint"]);
  const stop = new AbortController();
  const seqs = [];
  for await (const event of followEvents(
    reader,
    { runId: "r" },
    never,
    stop.signal,
  )) {
    seqs.push(event.seq);
    stop.abort();
  }
  expect(seqs).toEqual([1]);
});

test("when `followEvents` has read everything it calls `wait` and reads again once it resolves, and it arms `wait` before it checks the head, so an append between the two is read without waiting [log.read.follow.wait][log.read.follow.armed]", async () => {
  const { reader, calls, add } = following([]);
  const head = (): Promise<number> => {
    // The first append lands after `wait` is armed and before the head is
    // read; that `wait` never resolves.
    if (calls.filter((call) => call === "wait").length === 1)
      add("run.started");
    calls.push("head");
    return reader.head({ runId: "r" });
  };
  const wait = (): Promise<void> => {
    calls.push("wait");
    if (calls.filter((call) => call === "wait").length === 1) return never();
    add("run.completed");
    return Promise.resolve();
  };
  const events = followEvents({ ...reader, head }, { runId: "r" }, wait);
  expect(await seqsOf(events)).toEqual([1, 2]);
  expect(calls).toEqual([...cycle(1), ...cycle(2)]);
});
