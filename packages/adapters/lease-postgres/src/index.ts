import {
  listenByPolling,
  migrateOnce,
  releasedExpiry,
  RETIRED_EXPIRY,
  type Sql,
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
  type RunId,
} from "@corbits-experimental/core-protocol";

export interface LeasePostgresOptions {
  sql: Sql;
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
  run_id TEXT PRIMARY KEY, lease BIGINT NOT NULL, executor_id TEXT,
  expires_at BIGINT NOT NULL);
CREATE INDEX IF NOT EXISTS leases_abandoned ON leases (expires_at)
  WHERE expires_at > 0`;
// This adapter's migration lock; other postgres adapters take their own.
const MIGRATION_LOCK = 7_402_114;

// The update applies only to a free or expired row, and the row lock it
// takes makes the check and the grant one step, so expiry hands over
// atomically and no lease is handed out twice.
async function acquire(
  sql: Sql,
  now: number,
  req: AcquireRequest,
): Promise<AcquireResult> {
  const expires = now + req.ttlMs;
  const [granted] = await sql<{ lease: number }[]>`
    INSERT INTO leases (run_id, lease, executor_id, expires_at)
    VALUES (${req.runId}, 1, ${req.executorId}, ${expires})
    ON CONFLICT (run_id) DO UPDATE SET lease = leases.lease + 1,
      executor_id = excluded.executor_id, expires_at = excluded.expires_at
    WHERE leases.expires_at <> ${RETIRED_EXPIRY}
      AND (leases.executor_id IS NULL OR leases.expires_at <= ${now})
    RETURNING lease::integer AS lease`;
  if (granted !== undefined) {
    const { lease } = granted;
    return { ok: true, lease, expiresAt: new Date(expires).toISOString() };
  }
  const [row] = await sql<{ executor_id: string | null; retired: boolean }[]>`
    SELECT executor_id, expires_at = ${RETIRED_EXPIRY} AS retired FROM leases
    WHERE run_id = ${req.runId} AND (expires_at > ${now} OR expires_at = ${RETIRED_EXPIRY})`;
  if (row?.retired === true) return { ok: false, retired: true };
  const heldBy = row?.executor_id ?? undefined;
  // Released or expired between the two statements: try again.
  if (heldBy === undefined) return acquire(sql, now, req);
  return { ok: false, heldBy };
}

async function renew(
  sql: Sql,
  now: number,
  req: RenewRequest,
): Promise<RenewResult> {
  const expires = now + req.ttlMs;
  const renewed = await sql`
    UPDATE leases SET expires_at = ${expires}
    WHERE run_id = ${req.runId} AND lease = ${req.lease}
      AND executor_id IS NOT NULL AND expires_at > ${now}`;
  return renewed.count === 1
    ? { ok: true, expiresAt: new Date(expires).toISOString() }
    : { ok: false, error: "LeaseLost" };
}

// A lease that is not the run's last is stale: it changes nothing and says
// so. The last one retires however it stands, and releases once.
async function release(
  sql: Sql,
  now: number,
  req: ReleaseRequest,
): Promise<ReleaseResult> {
  const expires = releasedExpiry(req, now);
  const held = req.retire === true ? sql`` : sql`AND executor_id IS NOT NULL`;
  const changed = await sql`
    UPDATE leases SET executor_id = NULL, expires_at = ${expires}
    WHERE run_id = ${req.runId} AND lease = ${req.lease} ${held}`;
  if (changed.count === 1) return { ok: true };
  const [row] = await sql<{ lease: number }[]>`
    SELECT lease::integer AS lease FROM leases WHERE run_id = ${req.runId}`;
  return row?.lease === req.lease
    ? { ok: true }
    : { ok: false, error: "LeaseLost" };
}

async function holder(
  sql: Sql,
  now: number,
  runId: RunId,
): Promise<Holder | undefined> {
  const [row] = await sql<
    { executor_id: string; lease: number; expires_at: string }[]
  >`
    SELECT executor_id, lease::integer AS lease, expires_at::text AS expires_at
    FROM leases WHERE run_id = ${runId}
      AND executor_id IS NOT NULL AND expires_at > ${now}`;
  if (row === undefined) return undefined;
  const expiresAt = new Date(Number(row.expires_at)).toISOString();
  return { executorId: row.executor_id, lease: row.lease, expiresAt };
}

async function abandoned(
  sql: Sql,
  now: number,
  { limit, runId }: AbandonedRequest,
): Promise<Abandoned[]> {
  const only = runId === undefined ? sql`` : sql`AND run_id = ${runId}`;
  const rows = await sql<{ run_id: RunId; lease: number; waited: string }[]>`
    SELECT run_id, lease::integer AS lease,
      (${now}::bigint - expires_at)::text AS waited
    FROM leases WHERE expires_at > 0 AND expires_at <= ${now} ${only}
    ORDER BY expires_at LIMIT ${limit}`;
  return rows.map((row) => ({
    runId: row.run_id,
    lease: row.lease,
    waitedMs: Number(row.waited),
  }));
}

// The table is created on first use. Times are the injected clock's
// milliseconds, so expiry follows the same clock in tests and production.
export function createLeasePostgres(options: LeasePostgresOptions): Lease {
  const { sql, clock = (): Date => new Date() } = options;
  const now = (): number => clock().getTime();
  const migrated = migrateOnce(sql, MIGRATION_LOCK, SCHEMA);
  const ready = <T>(
    signal: AbortSignal | undefined,
    body: () => Promise<T>,
  ): Promise<T> =>
    abortable(signal, async () => {
      await migrated();
      return body();
    });
  return {
    acquire: (req, signal) => ready(signal, () => acquire(sql, now(), req)),
    renew: (req, signal) => ready(signal, () => renew(sql, now(), req)),
    release: (req, signal) => ready(signal, () => release(sql, now(), req)),
    abandoned: (req, signal) => ready(signal, () => abandoned(sql, now(), req)),
    holder: ({ runId }, signal) =>
      ready(signal, () => holder(sql, now(), runId)),
    listen: listenByPolling(LISTEN_MS),
  };
}
