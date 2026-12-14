import type { Database } from "bun:sqlite";
import {
  endsRun,
  parsedAppend,
  runsPage,
  sequenced,
  startedLabels,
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

export interface LogStoreSqliteOptions {
  database: Database;
}

// This store's own tables. `log_heads.lease` is the greatest lease it has
// accepted per run, by an append or a fencing append.
// `log_runs` lists each run with events: `rev`, the number of the latest
// append to it across the store, orders the listing, and `ended` says its
// log holds a terminal event. `log_labels` holds the labels of each run's
// `run.started`.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS events (
  run_id TEXT NOT NULL, seq INTEGER NOT NULL, id TEXT NOT NULL,
  at TEXT NOT NULL, json TEXT NOT NULL,
  UNIQUE (run_id, seq), UNIQUE (run_id, id));
CREATE TABLE IF NOT EXISTS log_heads (
  run_id TEXT PRIMARY KEY, lease INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS log_runs (
  run_id TEXT PRIMARY KEY, rev INTEGER NOT NULL UNIQUE,
  ended INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS log_labels (
  run_id TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL,
  PRIMARY KEY (name, value, run_id));
`;

// sqlite reads LIMIT -1 as no limit.
const noLimit = (limit: number): number =>
  Number.isFinite(limit) ? limit : -1;

function statements(db: Database) {
  return {
    head: db.query<{ head: number }, [string]>(
      "SELECT COALESCE(MAX(seq), 0) AS head FROM events WHERE run_id = ?",
    ),
    placed: db.query<{ id: string; seq: number }, [string, string]>(
      `SELECT id, seq FROM events
       WHERE run_id = ? AND id IN (SELECT value FROM json_each(?))`,
    ),
    lease: db.query<{ lease: number }, [string]>(
      "SELECT lease FROM log_heads WHERE run_id = ?",
    ),
    insert: db.query<never, [string, number, string, string, string]>(
      "INSERT INTO events (run_id, seq, id, at, json) VALUES (?, ?, ?, ?, ?)",
    ),
    accept: db.query<never, [string, number]>(
      `INSERT INTO log_heads (run_id, lease) VALUES (?, ?)
       ON CONFLICT (run_id) DO UPDATE SET lease = excluded.lease`,
    ),
    read: db.query<{ json: string }, [string, number, number]>(
      "SELECT json FROM events WHERE run_id = ? AND seq >= ? ORDER BY seq LIMIT ?",
    ),
    // Under the append's write lock, so revs are taken in commit order.
    touch: db.query<never, [string, number]>(
      `INSERT INTO log_runs (run_id, rev, ended)
       VALUES (?, (SELECT COALESCE(MAX(rev), 0) + 1 FROM log_runs), ?)
       ON CONFLICT (run_id) DO UPDATE SET rev = excluded.rev,
       ended = MAX(ended, excluded.ended)`,
    ),
    label: db.query<never, [string, string, string]>(
      "INSERT OR IGNORE INTO log_labels (run_id, name, value) VALUES (?, ?, ?)",
    ),
  };
}

type Statements = ReturnType<typeof statements>;

function appendIn(q: Statements, req: AppendRequest): AppendResult {
  const { runId, lease, events } = req;
  const ids = JSON.stringify(events.map((e) => e.id));
  const placed = new Map(q.placed.all(runId, ids).map((r) => [r.id, r.seq]));
  const head = q.head.get(runId)?.head ?? 0;
  const current = q.lease.get(runId)?.lease;
  const verdict = appendVerdict({ placed, head, current }, req);
  if (verdict !== "write") return verdict;
  for (const event of sequenced(events, head)) {
    q.insert.run(runId, event.seq, event.id, event.at, JSON.stringify(event));
  }
  const labels = Object.entries(startedLabels(events, head) ?? {});
  for (const [name, value] of labels) q.label.run(runId, name, value);
  q.accept.run(runId, lease);
  if (events.length > 0) q.touch.run(runId, endsRun(events) ? 1 : 0);
  return { ok: true, head: head + events.length };
}

// The page `req` asks for, in `rev` order from its cursor, which is the
// `rev` of the last run it listed.
function listIn(db: Database, req: ListRunsRequest): ListRunsResult {
  const { cursor, limit = Infinity, live, newest, labels = {} } = req;
  const where = ["1 = 1"];
  const params: (string | number)[] = [];
  if (cursor !== undefined) {
    where.push(newest ? "r.rev < ?" : "r.rev > ?");
    params.push(Number(cursor));
  }
  if (live) where.push("r.ended = 0");
  for (const [name, value] of Object.entries(labels)) {
    where.push(`r.run_id IN (SELECT run_id FROM log_labels
      WHERE name = ? AND value = ?)`);
    params.push(name, value);
  }
  const rows = db
    .query<{ run_id: string; rev: number }, (string | number)[]>(
      `SELECT r.run_id, r.rev FROM log_runs r WHERE ${where.join(" AND ")}
       ORDER BY r.rev ${newest ? "DESC" : "ASC"} LIMIT ?`,
    )
    .all(...params, noLimit(limit));
  return runsPage(
    rows.map((row) => row.run_id),
    rows.at(-1)?.rev,
  );
}

// Every append is one IMMEDIATE transaction, which takes the database's
// write lock up front, so check and write cannot interleave with another
// appender in this process or any other.
export function createLogStoreSqlite(options: LogStoreSqliteOptions): LogStore {
  const db = options.database;
  db.run(SCHEMA);
  const q = statements(db);
  const append = db.transaction((req: AppendRequest) => appendIn(q, req));
  const remove = db.transaction((runId: RunId) => {
    for (const table of ["events", "log_heads", "log_runs", "log_labels"]) {
      db.run(`DELETE FROM ${table} WHERE run_id = ?`, [runId]);
    }
  });
  const read = (runId: RunId, fromSeq: number, limit: number): Event[] =>
    q.read
      .all(runId, fromSeq, noLimit(limit))
      .map((row) => JSON.parse(row.json) as Event);

  return {
    append: (req, signal) =>
      abortable(signal, () => append.immediate(parsedAppend(req))),
    read: ({ runId, fromSeq = 1, limit = Infinity, maxBytes }, signal) =>
      abortable(signal, () =>
        withinBytes(read(runId, fromSeq, limit), maxBytes),
      ),
    head: ({ runId }, signal) =>
      abortable(signal, () => q.head.get(runId)?.head ?? 0),
    listRuns: (req, signal) => abortable(signal, () => listIn(db, req)),
    delete: ({ runId }, signal) =>
      abortable(signal, () => {
        remove.immediate(runId);
      }),
  };
}
