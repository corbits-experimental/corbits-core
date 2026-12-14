import { open, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  endsRun,
  eventsFrom,
  runDirs,
  parsedAppend,
  readJson,
  runsPage,
  sequenced,
  startedLabels,
  withLock,
  writeAtomic,
} from "@corbits-experimental/core-adapter-kit";
import {
  abortable,
  appendVerdict,
  hasLabels,
  parseLog,
  type AppendRequest,
  type AppendResult,
  type Event,
  type ListRunsRequest,
  type ListRunsResult,
  type LogStore,
  type RunId,
  withinBytes,
} from "@corbits-experimental/core-protocol";

export interface LogStoreJsonlOptions {
  dir: string;
}

// The commit record. Lines of log.jsonl past `bytes` are a batch whose
// append did not finish; readers ignore them and the next append truncates
// them, so a batch is visible whole or not at all.
interface Head {
  head: number;
  bytes: number;
  // The greatest lease this store has accepted for the run, by an append
  // or a fencing append.
  lease?: number | undefined;
  // Set once the log holds a terminal event, so `live` listing reads it here.
  ended?: true;
  // The number of the latest append to the run across the store, which
  // orders the listing, and the labels of its `run.started`.
  rev?: number;
  labels?: Readonly<Record<string, string>>;
}

// The seq of each committed event id this store has read of a run, and how
// far into log.jsonl that reading went. Appends only add committed bytes, so
// an append reads just the bytes another writer committed since.
interface Seen {
  placed: Map<string, number>;
  bytes: number;
}

const HEAD = "head.json";
const LOG = "log.jsonl";
// The store's count of appends, and the lock held while one is taken and
// its run's head written, or while the heads are listed: so a listing sees
// every append numbered below the last it lists.
const REV = "rev.json";
const REV_LOCK = "rev.lock";

const readHead = async (run: string): Promise<Head> =>
  (await readJson<Head>(join(run, HEAD))) ?? { head: 0, bytes: 0 };

// A log file this store wrote holds only events; anything else means the
// file was changed under it, which no read should pass on.
function parseLines(text: string): Event[] {
  const parsed = parseLog(text);
  if (!parsed.ok) throw new Error(`log.jsonl: ${parsed.issues.join("; ")}`);
  return parsed.value;
}

async function readCommitted(
  run: string,
  from: number,
  to: number,
): Promise<Event[]> {
  if (to <= from) return [];
  const log = await open(join(run, LOG), "r");
  try {
    const buffer = Buffer.alloc(to - from);
    await log.read(buffer, 0, buffer.length, from);
    return parseLines(buffer.toString("utf8"));
  } finally {
    await log.close();
  }
}

async function write(run: string, head: Head, text: string): Promise<number> {
  const log = await open(join(run, LOG), "a");
  try {
    await log.truncate(head.bytes);
    await log.write(text);
    await log.sync();
  } finally {
    await log.close();
  }
  return head.bytes + Buffer.byteLength(text);
}

// Every run with events, read from its head.
async function heads(dir: string): Promise<{ runId: RunId; head: Head }[]> {
  const names = await runDirs(dir);
  const read = await Promise.all(
    names.map(async (runId) => {
      const head = await readJson<Head>(join(dir, runId, HEAD));
      return head && head.head > 0 ? [{ runId, head }] : [];
    }),
  );
  return read.flat();
}

// Brings what this store has seen of a run up to the committed head by
// reading only the bytes committed since it last looked.
async function catchUp(
  run: string,
  known: Seen | undefined,
  head: Head,
): Promise<Seen> {
  const placed = known?.placed ?? new Map<string, number>();
  const tail = await readCommitted(run, known?.bytes ?? 0, head.bytes);
  for (const event of tail) placed.set(event.id, event.seq);
  return { placed, bytes: head.bytes };
}

// Under the run's append lock. Answers with the result and what the store
// has now seen of the run.
async function appendLocked(
  run: string,
  known: Seen | undefined,
  req: AppendRequest,
): Promise<{ result: AppendResult; seen: Seen }> {
  const { expectedSeq = 0, lease, events } = req;
  const head = await readHead(run);
  const seen = await catchUp(run, known, head);
  const state = { placed: seen.placed, head: head.head, current: head.lease };
  const verdict = appendVerdict(state, req);
  if (verdict !== "write") return { result: verdict, seen };
  const stored = sequenced(events, expectedSeq);
  const text = stored.map((event) => `${JSON.stringify(event)}\n`).join("");
  const bytes = events.length === 0 ? head.bytes : await write(run, head, text);
  const ended = head.ended === true || endsRun(events);
  const labels = startedLabels(events, expectedSeq) ?? head.labels;
  const next: Head = {
    ...head,
    head: head.head + events.length,
    bytes,
    lease,
    ...(ended ? { ended: true } : {}),
    ...(labels === undefined ? {} : { labels }),
  };
  await writeHead(run, next, events.length > 0);
  for (const { id, seq } of stored) seen.placed.set(id, seq);
  return {
    result: { ok: true, head: next.head },
    seen: { placed: seen.placed, bytes },
  };
}

// An append with events takes the store's next number under its lock and
// writes the head before letting go; a fencing append changes no listing.
async function writeHead(run: string, head: Head, counted: boolean) {
  const save = (next: Head) =>
    writeAtomic(join(run, HEAD), JSON.stringify(next));
  if (!counted) return save(head);
  const dir = dirname(run);
  await withLock(dir, REV_LOCK, async () => {
    const rev =
      ((await readJson<{ rev: number }>(join(dir, REV)))?.rev ?? 0) + 1;
    await writeAtomic(join(dir, REV), JSON.stringify({ rev }));
    await save({ ...head, rev });
  });
}

async function readRun(
  run: string,
  fromSeq: number,
  limit: number,
): Promise<Event[]> {
  const head = await readHead(run);
  if (head.bytes === 0) return [];
  const committed = (await readFile(join(run, LOG))).subarray(0, head.bytes);
  return eventsFrom(parseLines(committed.toString("utf8")), fromSeq, limit);
}

// The page `req` asks for, in the order of each run's last append; the
// cursor is the number of that append for the last run listed.
async function listRuns(
  dir: string,
  req: ListRunsRequest,
): Promise<ListRunsResult> {
  const { cursor, limit = Infinity, live, newest, labels } = req;
  const from = cursor === undefined ? undefined : Number(cursor);
  const all = await withLock(dir, REV_LOCK, () => heads(dir));
  const page = all
    .filter(
      ({ head }) => !(live && head.ended) && hasLabels(head.labels, labels),
    )
    .map(({ runId, head }) => ({ runId, rev: head.rev ?? 0 }))
    .filter(({ rev }) =>
      from === undefined ? true : newest ? rev < from : rev > from,
    )
    .toSorted((a, b) => (newest ? b.rev - a.rev : a.rev - b.rev))
    .slice(0, limit);
  return runsPage(
    page.map(({ runId }) => runId),
    page.at(-1)?.rev,
  );
}

// One directory per run: log.jsonl, head.json and an append.lock held for
// each append. Appends are serialized by that lock; each checks ids against
// what this store has already read of the run plus the committed tail it
// has not, never the whole log.
export function createLogStoreJsonl(options: LogStoreJsonlOptions): LogStore {
  const { dir } = options;
  const seen = new Map<RunId, Seen>();
  // Protocol ids are [A-Za-z0-9_-] only, so a run id is a
  // safe directory name as it stands.
  const run = (runId: RunId): string => join(dir, runId);
  const append = (request: AppendRequest): Promise<AppendResult> => {
    const req = parsedAppend(request);
    return withLock(run(req.runId), "append.lock", async () => {
      const done = await appendLocked(run(req.runId), seen.get(req.runId), req);
      // A run appends nothing after its terminal event, so what this store
      // has seen of it would only be held, never read; a late retry
      // catches up from the file.
      if (done.result.ok && endsRun(req.events)) seen.delete(req.runId);
      else seen.set(req.runId, done.seen);
      return done.result;
    });
  };

  return {
    append: (req, signal) => abortable(signal, () => append(req)),
    read: ({ runId, fromSeq = 1, limit = Infinity, maxBytes }, signal) =>
      abortable(signal, async () =>
        withinBytes(await readRun(run(runId), fromSeq, limit), maxBytes),
      ),
    head: ({ runId }, signal) =>
      abortable(signal, async () => (await readHead(run(runId))).head),
    listRuns: (req, signal) => abortable(signal, () => listRuns(dir, req)),
    // The head first, under the append lock: from then on the run reads as
    // empty and is not listed, whatever is left to remove.
    delete: ({ runId }, signal) =>
      abortable(signal, async () => {
        await withLock(run(runId), "append.lock", async () => {
          await rm(join(run(runId), HEAD), { force: true });
          await rm(join(run(runId), LOG), { force: true });
        });
        seen.delete(runId);
        await rm(run(runId), { recursive: true, force: true });
      }),
  };
}
