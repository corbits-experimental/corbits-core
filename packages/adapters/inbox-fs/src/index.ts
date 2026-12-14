import { mkdir, readdir, readFile, rm, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import {
  ifExists,
  runDirs,
  listenByPolling,
  pollUntil,
  writeAtomic,
} from "@corbits-experimental/core-adapter-kit";
import {
  abortable,
  type Clock,
  type Inbox,
  type NewInput,
  type PushRequest,
  type PushResult,
  runClosed,
  type RunId,
  type Waiting,
  type WaitingRequest,
  withinBytes,
} from "@corbits-experimental/core-protocol";

export interface InboxFsOptions {
  dir: string;
  // When a delayed input falls due; the system clock unless given.
  clock?: Clock;
}

// An empty waiting pull re-reads the directory this often; a push from
// another process has no cheaper portable way to wake it, nor a delayed
// input falling due.
const POLL_MS = 50;

// How often `listen` tells the node to look again: another process may
// write the store, and no write here tells it.
const LISTEN_MS = 250;

// Input ids are free-form strings, so a file names one by its hash.
const hashOf = (inputId: string): string =>
  new Bun.CryptoHasher("sha256").update(inputId).digest("hex");

const HASH_LENGTH = 64;
const hashOfFile = (name: string): string =>
  name.slice(-HASH_LENGTH - ".json".length, -".json".length);

// Names sort in push order: the milliseconds of the push, then a counter
// that breaks ties within this process. Then the milliseconds it falls due
// (the push's, or `notBefore`'s), which a pull filters on.
let pushes = 0;
const MS = 15;
const padded = (ms: number): string => String(ms).padStart(MS, "0");
function fileName(inputId: string, pushed: number, due: number): string {
  pushes += 1;
  const count = String(pushes).padStart(9, "0");
  return `${padded(pushed)}-${count}-${padded(due)}-${hashOf(inputId)}.json`;
}

const DUE_AT = MS + 1 + 9 + 1;
const dueOf = (name: string): number => Number(name.slice(DUE_AT, DUE_AT + MS));

async function names(inbox: string): Promise<string[]> {
  const all = (await ifExists(readdir(inbox))) ?? [];
  return all.filter((name) => name.endsWith(".json")).toSorted();
}

// Written atomically, so a pull never reads half an input.
async function write(
  inbox: string,
  input: NewInput,
  { pushed, due }: { pushed: number; due: number },
): Promise<void> {
  await mkdir(inbox, { recursive: true });
  const hash = hashOf(input.data.inputId);
  if ((await names(inbox)).some((name) => hashOfFile(name) === hash)) return;
  const path = join(inbox, fileName(input.data.inputId, pushed, due));
  await writeAtomic(path, JSON.stringify(input));
}

// The inputs due by `now`. A file acked between the listing and the read is
// skipped, not an error.
async function list(
  inbox: string,
  max: number,
  now: number,
): Promise<NewInput[]> {
  const due = (await names(inbox)).filter((name) => dueOf(name) <= now);
  const read = await Promise.all(
    due
      .slice(0, max)
      .map((name) => ifExists(readFile(join(inbox, name), "utf8"))),
  );
  return read.flatMap((text) =>
    text === undefined ? [] : [JSON.parse(text) as NewInput],
  );
}

async function remove(inbox: string, inputIds: string[]): Promise<void> {
  const hashes = new Set(inputIds.map((id) => hashOf(id)));
  const acked = (await names(inbox)).filter((name) =>
    hashes.has(hashOfFile(name)),
  );
  await Promise.all(acked.map((name) => ifExists(unlink(join(inbox, name)))));
}

// The run directories under `dir`, or `runId`'s alone.
const runsIn = (dir: string, runId?: RunId): Promise<RunId[]> =>
  runId === undefined ? runDirs(dir) : Promise.resolve([runId]);

// Every run with an input due by `now`, the one due earliest first.
async function waiting(
  dir: string,
  { limit, runId }: WaitingRequest,
  now: number,
): Promise<Waiting[]> {
  const firsts = await Promise.all(
    (await runsIn(dir, runId)).map(async (id) => {
      const dues = (await names(join(dir, id, "inbox"))).map((name) =>
        dueOf(name),
      );
      const first = Math.min(...dues);
      return first <= now ? [{ runId: id, waitedMs: now - first }] : [];
    }),
  );
  return firsts
    .flat()
    .toSorted((a, b) => b.waitedMs - a.waitedMs)
    .slice(0, limit);
}

// Whether `<dir>/<runId>/inbox.closed` is there: a run closed for good.
const isClosed = async (marker: string): Promise<boolean> =>
  (await ifExists(stat(marker))) !== undefined;

// Written, then checked: a close writes its marker before it removes the
// folder, so a push the removal did not see finds the marker here and
// takes its input back.
async function push(
  inbox: string,
  marker: string,
  { runId, input, notBefore }: PushRequest,
  pushed: number,
): Promise<PushResult> {
  const refused = { ok: false as const, error: runClosed(runId) };
  if (await isClosed(marker)) return refused;
  const due = notBefore === undefined ? pushed : Date.parse(notBefore);
  await write(inbox, input, { pushed, due });
  if (!(await isClosed(marker))) return { ok: true };
  await remove(inbox, [input.data.inputId]);
  return refused;
}

// `<dir>/<runId>/inbox/`, one file per unacked input; ack deletes the file.
// Re-pushing an input id that is still queued is a no-op (best effort: two
// racing pushes of one id may both land, which the executor's dedup absorbs).
// A closed run's marker, `<dir>/<runId>/inbox.closed`, outlives the folder.
export function createInboxFs(options: InboxFsOptions): Inbox {
  const { dir, clock = (): Date => new Date() } = options;
  const now = (): number => clock().getTime();
  const inboxOf = (runId: RunId): string => join(dir, runId, "inbox");
  const markerOf = (runId: RunId): string => join(dir, runId, "inbox.closed");
  return {
    push: (req, signal) =>
      abortable(signal, () =>
        push(inboxOf(req.runId), markerOf(req.runId), req, now()),
      ),
    pull: ({ runId, max, waitMs = 0, maxBytes }, signal) =>
      abortable(signal, async () =>
        withinBytes(
          await pollUntil(
            () => list(inboxOf(runId), max, now()),
            { waitMs, everyMs: POLL_MS },
            signal,
          ),
          maxBytes,
        ),
      ),
    ack: ({ runId, inputIds }, signal) =>
      abortable(signal, () => remove(inboxOf(runId), inputIds)),
    waiting: (req, signal) => abortable(signal, () => waiting(dir, req, now())),
    listen: listenByPolling(LISTEN_MS),
    delete: ({ runId }, signal) =>
      abortable(signal, () =>
        rm(inboxOf(runId), { recursive: true, force: true }),
      ),
    close: ({ runId }, signal) =>
      abortable(signal, async () => {
        await mkdir(join(dir, runId), { recursive: true });
        await writeAtomic(markerOf(runId), "");
        await rm(inboxOf(runId), { recursive: true, force: true });
      }),
  };
}
