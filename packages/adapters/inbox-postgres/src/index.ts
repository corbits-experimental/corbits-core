import {
  listenByPolling,
  migrateOnce,
  pollUntil,
  type Sql,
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

export interface InboxPostgresOptions {
  sql: Sql;
  // When a delayed input falls due; the system clock unless given.
  clock?: Clock;
}

// An empty waiting pull re-reads the table this often. LISTEN/NOTIFY would
// wake it sooner but holds a dedicated connection per waiting pull, and
// could not tell it a delayed input fell due.
const POLL_MS = 100;

// How often `listen` tells the node to look again: another process may
// write the store, and no write here tells it.
const LISTEN_MS = 250;

// Push order is `pos` order; `due` is when an input may be delivered, in
// the clock's milliseconds: its push, or its `notBefore`. Ack deletes the
// row, so an id pushed again after it is queued anew; one
// still queued is ignored. `inbox_closed` holds every run closed, for the
// database's life; a database made before it gains it on first use.
const SCHEMA = `CREATE TABLE IF NOT EXISTS inbox (
  run_id TEXT NOT NULL, input_id TEXT NOT NULL, json TEXT NOT NULL,
  pos BIGSERIAL, due BIGINT NOT NULL,
  PRIMARY KEY (run_id, input_id));
CREATE INDEX IF NOT EXISTS inbox_due ON inbox (due);
CREATE TABLE IF NOT EXISTS inbox_closed (run_id TEXT PRIMARY KEY)`;
// This adapter's migration lock; other postgres adapters take their own.
const MIGRATION_LOCK = 7_402_115;

async function list(
  sql: Sql,
  runId: RunId,
  max: number,
  now: number,
): Promise<NewInput[]> {
  const rows = await sql<{ json: string }[]>`
    SELECT json FROM inbox WHERE run_id = ${runId} AND due <= ${now}
    ORDER BY pos LIMIT ${max}`;
  return rows.map((row) => JSON.parse(row.json) as NewInput);
}

async function waiting(
  sql: Sql,
  { limit, runId }: WaitingRequest,
  now: number,
): Promise<Waiting[]> {
  const only = runId === undefined ? sql`` : sql`AND run_id = ${runId}`;
  const rows = await sql<{ run_id: RunId; waited: string }[]>`
    SELECT run_id, (${now}::bigint - MIN(due))::text AS waited
    FROM inbox WHERE due <= ${now} ${only}
    GROUP BY run_id ORDER BY MIN(due), MIN(pos) LIMIT ${limit}`;
  return rows.map((row) => ({
    runId: row.run_id,
    waitedMs: Number(row.waited),
  }));
}

async function closed(sql: Sql, runId: RunId): Promise<boolean> {
  const rows = await sql`SELECT 1 FROM inbox_closed WHERE run_id = ${runId}`;
  return rows.length > 0;
}

// Written, then checked: a close commits its mark before it deletes, so a
// push whose insert the delete did not see finds the mark here and takes
// its input back.
async function push(
  sql: Sql,
  { runId, input, notBefore }: PushRequest,
  now: number,
): Promise<PushResult> {
  if (await closed(sql, runId)) return { ok: false, error: runClosed(runId) };
  const due = notBefore === undefined ? now : Date.parse(notBefore);
  const { inputId } = input.data;
  await sql`
    INSERT INTO inbox (run_id, input_id, json, due)
    VALUES (${runId}, ${inputId}, ${JSON.stringify(input)}, ${due})
    ON CONFLICT DO NOTHING`;
  if (!(await closed(sql, runId))) return { ok: true };
  await sql`DELETE FROM inbox WHERE run_id = ${runId}`;
  return { ok: false, error: runClosed(runId) };
}

// The tables are created on first use.
export function createInboxPostgres(options: InboxPostgresOptions): Inbox {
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
    push: (req, signal) => ready(signal, () => push(sql, req, now())),
    pull: ({ runId, max, waitMs = 0, maxBytes }, signal) =>
      ready(signal, async () =>
        withinBytes(
          await pollUntil(
            () => list(sql, runId, max, now()),
            { waitMs, everyMs: POLL_MS },
            signal,
          ),
          maxBytes,
        ),
      ),
    ack: ({ runId, inputIds }, signal) =>
      ready(signal, async () => {
        await sql`
          DELETE FROM inbox
          WHERE run_id = ${runId} AND input_id = ANY(${inputIds})`;
      }),
    waiting: (req, signal) => ready(signal, () => waiting(sql, req, now())),
    listen: listenByPolling(LISTEN_MS),
    delete: ({ runId }, signal) =>
      ready(signal, async () => {
        await sql`DELETE FROM inbox WHERE run_id = ${runId}`;
      }),
    // The mark is committed on its own, before the delete.
    close: ({ runId }, signal) =>
      ready(signal, async () => {
        await sql`
          INSERT INTO inbox_closed (run_id) VALUES (${runId})
          ON CONFLICT DO NOTHING`;
        await sql`DELETE FROM inbox WHERE run_id = ${runId}`;
      }),
  };
}
