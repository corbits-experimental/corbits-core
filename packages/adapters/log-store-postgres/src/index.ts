import {
  endsRun,
  migrateOnce,
  parsedAppend,
  runsPage,
  sequenced,
  startedLabels,
  type Sql,
  type Tx,
} from "@corbits-experimental/core-adapter-kit";
import {
  abortable,
  appendVerdict,
  type AppendRequest,
  type AppendResult,
  type Event,
  type ListRunsRequest,
  type ListRunsResult,
  type LogStore,
  type RunId,
  withinBytes,
} from "@corbits-experimental/core-protocol";

export interface LogStorePostgresOptions {
  sql: Sql;
}

// This store's own tables. `log_heads.lease` is the greatest lease it has
// accepted per run, by an append or a fencing append.
// `log_runs` lists each run with events: `rev`, the number of the latest
// append to it across the store, orders the listing, and `ended` says its
// log holds a terminal event. `log_rev` is the one row those numbers are
// taken from: an append holds its lock until it commits, so appends commit
// in the order of their numbers and a reader following a cursor never
// passes one still to commit. `log_labels` holds the labels of each run's
// `run.started`.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS events (
  run_id TEXT NOT NULL, seq INTEGER NOT NULL, id TEXT NOT NULL,
  at TEXT NOT NULL, json TEXT NOT NULL,
  UNIQUE (run_id, seq), UNIQUE (run_id, id));
CREATE TABLE IF NOT EXISTS log_heads (
  run_id TEXT PRIMARY KEY, lease BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS log_runs (
  run_id TEXT PRIMARY KEY, rev BIGINT NOT NULL UNIQUE,
  ended BOOLEAN NOT NULL DEFAULT FALSE);
CREATE TABLE IF NOT EXISTS log_rev (id INTEGER PRIMARY KEY, rev BIGINT NOT NULL);
INSERT INTO log_rev (id, rev) VALUES (1, 0) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS log_labels (
  run_id TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL,
  PRIMARY KEY (name, value, run_id));
`;
// This adapter's migration lock; other postgres adapters take their own.
const MIGRATION_LOCK = 7_402_113;

async function head(sql: Sql | Tx, runId: RunId): Promise<number> {
  const [row] = await sql<{ head: number }[]>`
    SELECT COALESCE(MAX(seq), 0)::int AS head FROM events
    WHERE run_id = ${runId}`;
  return row?.head ?? 0;
}

async function appendIn(tx: Tx, req: AppendRequest): Promise<AppendResult> {
  const { runId, lease, events } = req;
  // Appends to one run take turns; other runs are not held up.
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${runId}, 0))`;
  const ids = events.map((e) => e.id);
  const rows = await tx<{ id: string; seq: number }[]>`
    SELECT id, seq FROM events WHERE run_id = ${runId} AND id = ANY(${ids})`;
  const [accepted] = await tx<{ lease: number }[]>`
    SELECT lease::integer AS lease FROM log_heads WHERE run_id = ${runId}`;
  const current = await head(tx, runId);
  const placed = new Map(rows.map((row) => [row.id, row.seq]));
  const state = { placed, head: current, current: accepted?.lease };
  const verdict = appendVerdict(state, req);
  if (verdict !== "write") return verdict;
  await tx`
    INSERT INTO log_heads (run_id, lease) VALUES (${runId}, ${lease})
    ON CONFLICT (run_id) DO UPDATE SET lease = excluded.lease`;
  if (events.length > 0) await write(tx, runId, current, events);
  return { ok: true, head: current + events.length };
}

// The events after seq `after`, the run's labels if they start its log, and,
// last so its lock is held as briefly as can be, the run's new number.
async function write(
  tx: Tx,
  runId: RunId,
  after: number,
  events: AppendRequest["events"],
): Promise<void> {
  const rows = sequenced(events, after).map((event) => {
    const { id, at, seq } = event;
    return { run_id: runId, seq, id, at, json: JSON.stringify(event) };
  });
  await tx`INSERT INTO events ${tx(rows)}`;
  const labels = Object.entries(startedLabels(events, after) ?? {}).map(
    ([name, value]) => ({ run_id: runId, name, value }),
  );
  if (labels.length > 0) await tx`INSERT INTO log_labels ${tx(labels)}`;
  const ended = endsRun(events);
  await tx`
    WITH next AS (UPDATE log_rev SET rev = rev + 1 WHERE id = 1 RETURNING rev)
    INSERT INTO log_runs (run_id, rev, ended)
    SELECT ${runId}, rev, ${ended} FROM next
    ON CONFLICT (run_id) DO UPDATE SET rev = excluded.rev,
      ended = log_runs.ended OR excluded.ended`;
}

// The page `req` asks for, in `rev` order from its cursor, which is the
// `rev` of the last run it listed.
async function listIn(sql: Sql, req: ListRunsRequest): Promise<ListRunsResult> {
  const { cursor, limit = Infinity, live, newest, labels = {} } = req;
  const after =
    cursor === undefined
      ? sql``
      : newest
        ? sql`AND rev < ${Number(cursor)}`
        : sql`AND rev > ${Number(cursor)}`;
  const labelled = Object.entries(labels).map(
    ([name, value]) => sql`AND run_id IN (SELECT run_id FROM log_labels
      WHERE name = ${name} AND value = ${value})`,
  );
  // The alias is not `rev`, which ORDER BY would then sort as text.
  const rows = await sql<{ run_id: RunId; at: string }[]>`
    SELECT run_id, rev::text AS at FROM log_runs WHERE TRUE ${after}
    ${live ? sql`AND NOT ended` : sql``}
    ${labelled.reduce((all, part) => sql`${all} ${part}`, sql``)}
    ORDER BY rev ${newest ? sql`DESC` : sql`ASC`}
    ${Number.isFinite(limit) ? sql`LIMIT ${limit}` : sql``}`;
  return runsPage(
    rows.map((row) => row.run_id),
    rows.at(-1)?.at,
  );
}

// Tables are created on first use.
export function createLogStorePostgres(
  options: LogStorePostgresOptions,
): LogStore {
  const { sql } = options;
  const ready = migrateOnce(sql, MIGRATION_LOCK, SCHEMA);
  const read = async (runId: RunId, fromSeq: number, limit: number) => {
    await ready();
    const rows = await sql<{ json: string }[]>`
      SELECT json FROM events WHERE run_id = ${runId} AND seq >= ${fromSeq}
      ORDER BY seq ${Number.isFinite(limit) ? sql`LIMIT ${limit}` : sql``}`;
    return rows.map((row) => JSON.parse(row.json) as Event);
  };
  return {
    append: (req, signal) =>
      abortable(signal, async () => {
        const valid = parsedAppend(req);
        await ready();
        return sql.begin((tx) => appendIn(tx, valid));
      }),
    read: ({ runId, fromSeq = 1, limit = Infinity, maxBytes }, signal) =>
      abortable(signal, async () =>
        withinBytes(await read(runId, fromSeq, limit), maxBytes),
      ),
    head: ({ runId }, signal) =>
      abortable(signal, async () => {
        await ready();
        return head(sql, runId);
      }),
    listRuns: (req, signal) =>
      abortable(signal, async () => {
        await ready();
        return listIn(sql, req);
      }),
    delete: ({ runId }, signal) =>
      abortable(signal, async () => {
        await ready();
        await sql.begin(async (tx) => {
          await tx`DELETE FROM events WHERE run_id = ${runId}`;
          await tx`DELETE FROM log_heads WHERE run_id = ${runId}`;
          await tx`DELETE FROM log_runs WHERE run_id = ${runId}`;
          await tx`DELETE FROM log_labels WHERE run_id = ${runId}`;
        });
      }),
  };
}
