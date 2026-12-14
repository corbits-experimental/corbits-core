import type { Database } from "bun:sqlite";
import {
  listenByPolling,
  nextLease,
  releasedExpiry,
  RETIRED_EXPIRY,
} from "@corbits-experimental/core-adapter-kit";
import {
  abortable,
  type Abandoned,
  type AbandonedRequest,
  type AcquireRequest,
  type AcquireResult,
  type Clock,
  type Holder,
  type Lease,
  type ReleaseRequest,
  type ReleaseResult,
  type RenewRequest,
  type RenewResult,
} from "@corbits-experimental/core-protocol";

export interface LeaseSqliteOptions {
  database: Database;
  clock?: Clock;
}

// How often `listen` tells the node to look again: another process may
// write the store, and no write here tells it.
const LISTEN_MS = 250;

// This adapter's own table. A row outlives its holder (executor_id NULL
// after release) so the next lease is still greater than every one this run
// has handed out. A release sets `expires_at` to the kit's
// `releasedExpiry`, so the abandoned runs are exactly those whose
// `expires_at` has passed and is above 0, which the partial index serves.
const SCHEMA = `CREATE TABLE IF NOT EXISTS leases (
  run_id TEXT PRIMARY KEY, lease INTEGER NOT NULL, executor_id TEXT,
  expires_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS leases_abandoned ON leases (expires_at)
  WHERE expires_at > 0`;

interface Row {
  lease: number;
  executor_id: string | null;
  expires_at: number;
}

function statements(db: Database) {
  db.run(SCHEMA);
  return {
    get: db.query<Row, [string]>(
      "SELECT lease, executor_id, expires_at FROM leases WHERE run_id = ?",
    ),
    grant: db.query<never, [string, number, string, number]>(
      `INSERT INTO leases (run_id, lease, executor_id, expires_at)
       VALUES (?, ?, ?, ?) ON CONFLICT (run_id) DO UPDATE SET
       lease = excluded.lease, executor_id = excluded.executor_id,
       expires_at = excluded.expires_at`,
    ),
    extend: db.query<never, [number, string, number, number]>(
      `UPDATE leases SET expires_at = ?
       WHERE run_id = ? AND lease = ?
       AND executor_id IS NOT NULL AND expires_at > ?`,
    ),
    free: db.query<never, [number, string, number]>(
      `UPDATE leases SET executor_id = NULL, expires_at = ?
       WHERE run_id = ? AND lease = ?
       AND executor_id IS NOT NULL`,
    ),
    retire: db.query<never, [number, string, number]>(
      `UPDATE leases SET executor_id = NULL, expires_at = ?
       WHERE run_id = ? AND lease = ?`,
    ),
    abandoned: db.query<AbandonedRow, [number, number, number]>(
      `SELECT run_id, lease, ? - expires_at AS waited FROM leases
       WHERE expires_at > 0 AND expires_at <= ?
       ORDER BY expires_at LIMIT ?`,
    ),
    abandonedRun: db.query<AbandonedRow, [number, string, number]>(
      `SELECT run_id, lease, ? - expires_at AS waited FROM leases
       WHERE run_id = ? AND expires_at > 0 AND expires_at <= ?`,
    ),
  };
}

interface AbandonedRow {
  run_id: string;
  lease: number;
  waited: number;
}

const asAbandoned = (row: AbandonedRow): Abandoned => ({
  runId: row.run_id,
  lease: row.lease,
  waitedMs: row.waited,
});

function abandoned(
  q: Statements,
  now: number,
  { limit, runId }: AbandonedRequest,
): Abandoned[] {
  const rows =
    runId === undefined
      ? q.abandoned.all(now, now, limit)
      : q.abandonedRun.all(now, runId, now);
  return rows.map((row) => asAbandoned(row));
}

type Statements = ReturnType<typeof statements>;

function acquire(
  q: Statements,
  now: number,
  req: AcquireRequest,
): AcquireResult {
  const row = q.get.get(req.runId);
  if (row?.expires_at === RETIRED_EXPIRY) return { ok: false, retired: true };
  const heldBy = row?.executor_id ?? undefined;
  if (row !== null && heldBy !== undefined && row.expires_at > now) {
    return { ok: false, heldBy };
  }
  const lease = nextLease(row?.lease);
  const expires = now + req.ttlMs;
  q.grant.run(req.runId, lease, req.executorId, expires);
  return { ok: true, lease, expiresAt: new Date(expires).toISOString() };
}

function holder(row: Row | null, now: number): Holder | undefined {
  if (row === null || row.executor_id === null || row.expires_at <= now) {
    return undefined;
  }
  const expiresAt = new Date(row.expires_at).toISOString();
  return { executorId: row.executor_id, lease: row.lease, expiresAt };
}

// A lease that is not the run's last is stale: it changes nothing and says
// so. The last one retires however it stands, and releases once.
function release(
  q: Statements,
  now: number,
  req: ReleaseRequest,
): ReleaseResult {
  const expires = releasedExpiry(req, now);
  const how = req.retire === true ? q.retire : q.free;
  if (how.run(expires, req.runId, req.lease).changes === 1) return { ok: true };
  return q.get.get(req.runId)?.lease === req.lease
    ? { ok: true }
    : { ok: false, error: "LeaseLost" };
}

function renew(q: Statements, now: number, req: RenewRequest): RenewResult {
  const expires = now + req.ttlMs;
  const { changes } = q.extend.run(expires, req.runId, req.lease, now);
  return changes === 1
    ? { ok: true, expiresAt: new Date(expires).toISOString() }
    : { ok: false, error: "LeaseLost" };
}

// Acquire is one IMMEDIATE transaction, so the check and the grant hold the
// database's write lock together, across connections and processes.
export function createLeaseSqlite(options: LeaseSqliteOptions): Lease {
  const { database: db, clock = (): Date => new Date() } = options;
  const now = (): number => clock().getTime();
  const q = statements(db);
  const grant = db.transaction((req: AcquireRequest) => acquire(q, now(), req));
  return {
    acquire: (req, signal) => abortable(signal, () => grant.immediate(req)),
    renew: (req, signal) => abortable(signal, () => renew(q, now(), req)),
    release: (req, signal) => abortable(signal, () => release(q, now(), req)),
    abandoned: (req, signal) =>
      abortable(signal, () => abandoned(q, now(), req)),
    holder: ({ runId }, signal) =>
      abortable(signal, () => holder(q.get.get(runId), now())),
    listen: listenByPolling(LISTEN_MS),
  };
}
