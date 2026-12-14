import { join } from "node:path";
import {
  runDirs,
  listenByPolling,
  nextLease,
  readJson,
  withLock,
  writeAtomic,
} from "@corbits-experimental/core-adapter-kit";
import {
  abortable,
  type Abandoned,
  type AbandonedRequest,
  type AcquireRequest,
  type AcquireResult,
  type Clock,
  type ExecutorId,
  type Holder,
  type Lease,
  type ReleaseRequest,
  type ReleaseResult,
  type RenewRequest,
  type RenewResult,
  type RunId,
} from "@corbits-experimental/core-protocol";

export interface LeaseFsOptions {
  dir: string;
  clock?: Clock;
}

// `<dir>/<runId>/lease.json`. Kept after release (without a holder) so the
// counter survives and the next lease is still greater than every one
// handed out. `retired`: the run was deleted, and its lease is given to no
// one again.
interface LeaseFile {
  lease: number;
  executorId?: ExecutorId;
  expiresAt: string;
  retired?: true;
}

// How often `listen` tells the node to look again: another process may
// write the store, and no write here tells it.
const LISTEN_MS = 250;

const FILE = "lease.json";
const LOCK = "lease.lock";

// A released lease is one that expired at the epoch; one released
// unfinished expired when it was released, so it is abandoned until the
// next acquire, as one that ran out is.
const RELEASED = new Date(0).toISOString();
const save = (path: string, lease: LeaseFile): Promise<void> =>
  writeAtomic(path, JSON.stringify(lease));

// The runs under `dir`, or `runId` alone.
const runsIn = (dir: string, runId?: RunId): Promise<RunId[]> =>
  runId === undefined ? runDirs(dir) : Promise.resolve([runId]);

// Every run whose lease expired after the epoch and by `now`, the longest
// ago first.
async function abandoned(
  dir: string,
  { limit, runId }: AbandonedRequest,
  now: number,
): Promise<Abandoned[]> {
  const leases = await Promise.all(
    (await runsIn(dir, runId)).map(async (id) => {
      const file = await readJson<LeaseFile>(join(dir, id, FILE));
      if (file === undefined || file.retired) return [];
      const at = Date.parse(file.expiresAt);
      return at > 0 && at <= now
        ? [{ runId: id, lease: file.lease, waitedMs: now - at }]
        : [];
    }),
  );
  return leases
    .flat()
    .toSorted((a, b) => b.waitedMs - a.waitedMs)
    .slice(0, limit);
}

// Runs `body` on a run's lease file under its lock. Protocol ids are
// [A-Za-z0-9_-] only, so a run id is a safe file name.
function lockedIn(dir: string) {
  return <T>(
    runId: string,
    body: (path: string, lease: LeaseFile | undefined) => Promise<T>,
  ): Promise<T> =>
    withLock(join(dir, runId), LOCK, async () => {
      const path = join(dir, runId, FILE);
      return body(path, await readJson<LeaseFile>(path));
    });
}

// The live lease a file holds at `now`: one held, and not run out.
function holderAt(
  file: LeaseFile | undefined,
  now: number,
): Holder | undefined {
  if (file?.executorId === undefined) return undefined;
  const { executorId, lease, expiresAt } = file;
  return Date.parse(expiresAt) > now
    ? { executorId, lease, expiresAt }
    : undefined;
}

// A lease that is not the run's last is stale: it changes nothing and
// says so. The last one retires however it stands, and releases once.
async function released(
  path: string,
  file: LeaseFile | undefined,
  req: ReleaseRequest,
  now: number,
): Promise<ReleaseResult> {
  if (file?.lease !== req.lease) return { ok: false, error: "LeaseLost" };
  const { lease } = file;
  if (req.retire === true) {
    await save(path, { lease, expiresAt: RELEASED, retired: true });
    return { ok: true };
  }
  if (file.executorId === undefined) return { ok: true };
  const at = req.unfinished ? new Date(now).toISOString() : RELEASED;
  await save(path, { lease, expiresAt: at });
  return { ok: true };
}

// Each operation is a read-modify-write of lease.json under an O_EXCL lock
// file. O_EXCL on lease.json alone cannot hand over an expired lease: the
// file outlives its holder, and replacing it must be conditional on what it
// holds, which only a lock makes atomic across processes.
export function createLeaseFs(options: LeaseFsOptions): Lease {
  const { dir, clock = (): Date => new Date() } = options;
  const now = (): number => clock().getTime();
  const locked = lockedIn(dir);
  const acquire = (req: AcquireRequest): Promise<AcquireResult> =>
    locked(req.runId, async (path, file) => {
      if (file?.retired) return { ok: false, retired: true };
      const heldBy = holderAt(file, now())?.executorId;
      if (heldBy !== undefined) return { ok: false, heldBy };
      const lease = nextLease(file?.lease);
      const expiresAt = new Date(now() + req.ttlMs).toISOString();
      await save(path, { lease, executorId: req.executorId, expiresAt });
      return { ok: true, lease, expiresAt };
    });

  const renew = (req: RenewRequest): Promise<RenewResult> =>
    locked(req.runId, async (path, file) => {
      if (file === undefined || holderAt(file, now())?.lease !== req.lease) {
        return { ok: false, error: "LeaseLost" };
      }
      const expiresAt = new Date(now() + req.ttlMs).toISOString();
      await save(path, { ...file, expiresAt });
      return { ok: true, expiresAt };
    });

  const release = (req: ReleaseRequest): Promise<ReleaseResult> =>
    locked(req.runId, (path, file) => released(path, file, req, now()));

  return {
    acquire: (req, signal) => abortable(signal, () => acquire(req)),
    renew: (req, signal) => abortable(signal, () => renew(req)),
    release: (req, signal) => abortable(signal, () => release(req)),
    abandoned: (req, signal) =>
      abortable(signal, () => abandoned(dir, req, now())),
    holder: ({ runId }, signal) =>
      abortable(signal, async () =>
        holderAt(await readJson<LeaseFile>(join(dir, runId, FILE)), now()),
      ),
    listen: listenByPolling(LISTEN_MS),
  };
}
