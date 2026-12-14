import type { Database } from "bun:sqlite";
import {
  listenByPolling,
  pollUntil,
} from "@corbits-experimental/core-adapter-kit";
import {
  abortable,
  type Clock,
  type Inbox,
  type NewInput,
  type PushResult,
  runClosed,
  type RunId,
  type Waiting,
  type WaitingRequest,
  withinBytes,
} from "@corbits-experimental/core-protocol";

export interface InboxSqliteOptions {
  database: Database;
  // When a delayed input falls due; the system clock unless given.
  clock?: Clock;
}

// An empty waiting pull re-reads the table this often: a push from another
// connection to the database has no way to wake it, nor a delayed input
// falling due.
const POLL_MS = 50;

// How often `listen` tells the node to look again: another process may
// write the store, and no write here tells it.
const LISTEN_MS = 250;

// Push order is rowid order; `due` is when an input may be delivered, in
// the clock's milliseconds: its push, or its `notBefore`. Ack deletes the
// row, so an id pushed again after it is queued anew; one
// still queued is ignored. `inbox_closed` holds every run closed, for the
// database's life; a database made before it gains it on open.
const SCHEMA = `CREATE TABLE IF NOT EXISTS inbox (
  run_id TEXT NOT NULL, input_id TEXT NOT NULL, json TEXT NOT NULL,
  due INTEGER NOT NULL,
  PRIMARY KEY (run_id, input_id));
CREATE INDEX IF NOT EXISTS inbox_due ON inbox (due);
CREATE TABLE IF NOT EXISTS inbox_closed (run_id TEXT PRIMARY KEY)`;

function statements(db: Database) {
  db.run(SCHEMA);
  return {
    // One statement, so no close comes between the check and the insert.
    insert: db.query<never, [string, string, string, number, string]>(
      `INSERT OR IGNORE INTO inbox (run_id, input_id, json, due)
       SELECT ?, ?, ?, ? WHERE NOT EXISTS
       (SELECT 1 FROM inbox_closed WHERE run_id = ?)`,
    ),
    closed: db.query<{ run_id: string }, [string]>(
      `SELECT run_id FROM inbox_closed WHERE run_id = ?`,
    ),
    close: db.query<never, [string]>(
      `INSERT OR IGNORE INTO inbox_closed (run_id) VALUES (?)`,
    ),
    due: db.query<{ json: string }, [string, number, number]>(
      `SELECT json FROM inbox WHERE run_id = ? AND due <= ?
       ORDER BY rowid LIMIT ?`,
    ),
    acknowledge: db.query<never, [string, string]>(
      `DELETE FROM inbox
       WHERE run_id = ? AND input_id IN (SELECT value FROM json_each(?))`,
    ),
    drop: db.query<never, [string]>(`DELETE FROM inbox WHERE run_id = ?`),
    waiting: db.query<WaitingRow, [number, number, number]>(
      `SELECT run_id, ? - MIN(due) AS waited FROM inbox WHERE due <= ?
       GROUP BY run_id ORDER BY MIN(due), MIN(rowid) LIMIT ?`,
    ),
    waitingRun: db.query<WaitingRow, [number, string, number]>(
      `SELECT run_id, ? - MIN(due) AS waited FROM inbox
       WHERE run_id = ? AND due <= ? GROUP BY run_id`,
    ),
  };
}

interface WaitingRow {
  run_id: string;
  waited: number;
}

function waiting(
  q: ReturnType<typeof statements>,
  now: number,
  { limit, runId }: WaitingRequest,
): Waiting[] {
  const rows =
    runId === undefined
      ? q.waiting.all(now, now, limit)
      : q.waitingRun.all(now, runId, now);
  return rows.map((row) => ({ runId: row.run_id, waitedMs: row.waited }));
}

export function createInboxSqlite(options: InboxSqliteOptions): Inbox {
  const { database, clock = (): Date => new Date() } = options;
  const now = (): number => clock().getTime();
  const q = statements(database);
  const list = (runId: RunId, max: number): NewInput[] =>
    q.due.all(runId, now(), max).map((row) => JSON.parse(row.json) as NewInput);
  const close = database.transaction((runId: RunId) => {
    q.close.run(runId);
    q.drop.run(runId);
  });

  return {
    push: ({ runId, input, notBefore }, signal) =>
      abortable(signal, (): PushResult => {
        const due = notBefore === undefined ? now() : Date.parse(notBefore);
        const json = JSON.stringify(input);
        const { inputId } = input.data;
        const { changes } = q.insert.run(runId, inputId, json, due, runId);
        if (changes === 0 && q.closed.get(runId) !== null) {
          return { ok: false, error: runClosed(runId) };
        }
        return { ok: true };
      }),
    pull: ({ runId, max, waitMs = 0, maxBytes }, signal) =>
      abortable(signal, async () =>
        withinBytes(
          await pollUntil(
            () => list(runId, max),
            { waitMs, everyMs: POLL_MS },
            signal,
          ),
          maxBytes,
        ),
      ),
    ack: ({ runId, inputIds }, signal) =>
      abortable(signal, () => {
        q.acknowledge.run(runId, JSON.stringify(inputIds));
      }),
    waiting: (req, signal) => abortable(signal, () => waiting(q, now(), req)),
    listen: listenByPolling(LISTEN_MS),
    delete: ({ runId }, signal) =>
      abortable(signal, () => {
        q.drop.run(runId);
      }),
    close: ({ runId }, signal) =>
      abortable(signal, () => {
        close.immediate(runId);
      }),
  };
}
