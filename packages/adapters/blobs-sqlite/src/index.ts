import type { Database } from "bun:sqlite";
import {
  abortable,
  byteStream,
  deleting,
  joinBytes,
  RunClosedError,
  SALT_BYTES,
  storedSpan,
  writeBlob,
  type Blobs,
} from "@corbits-experimental/core-protocol";

export interface BlobsSqliteOptions {
  database: Database;
}

// This adapter's own table, beside a sqlite log store's in the same file or
// in one of its own. `blobs_closed` holds every run closed, for the
// database's life; a database made before it gains it on open.
const SCHEMA = `CREATE TABLE IF NOT EXISTS blobs (
  run_id TEXT NOT NULL, id TEXT NOT NULL, bytes BLOB NOT NULL,
  PRIMARY KEY (run_id, id));
CREATE TABLE IF NOT EXISTS blobs_closed (run_id TEXT PRIMARY KEY)`;

// The statements the store runs, prepared once.
function statements(db: Database) {
  db.run(SCHEMA);
  const size = db.query<{ size: number }, [string, string]>(
    "SELECT length(bytes) AS size FROM blobs WHERE run_id = ? AND id = ?",
  );
  const removeOne = db.query<never, [string, string]>(
    "DELETE FROM blobs WHERE run_id = ? AND id = ?",
  );
  const remove = db.query<never, [string]>(
    "DELETE FROM blobs WHERE run_id = ?",
  );
  const mark = db.query<never, [string]>(
    "INSERT OR IGNORE INTO blobs_closed (run_id) VALUES (?)",
  );
  const closed = db.query<{ run_id: string }, [string]>(
    "SELECT run_id FROM blobs_closed WHERE run_id = ?",
  );
  return {
    // One statement, so no close comes between the check and the insert.
    insert: db.query<never, [string, string, Uint8Array, string]>(
      `INSERT OR IGNORE INTO blobs (run_id, id, bytes) SELECT ?, ?, ?
       WHERE NOT EXISTS (SELECT 1 FROM blobs_closed WHERE run_id = ?)`,
    ),
    isClosed: (runId: string): boolean => closed.get(runId) !== null,
    close: db.transaction((runId: string) => {
      mark.run(runId);
      remove.run(runId);
    }),
    part: db.query<
      { bytes: Uint8Array | null },
      [number, number, string, string]
    >(
      "SELECT substr(bytes, ?, ?) AS bytes FROM blobs WHERE run_id = ? AND id = ?",
    ),
    sizeOf: (runId: string, id: string): number | undefined => {
      const row = size.get(runId, id);
      return row === null ? undefined : row.size - SALT_BYTES;
    },
    remove,
    removeOthers: db.query<never, [string, string]>(
      "DELETE FROM blobs WHERE run_id = ? AND id NOT IN (SELECT value FROM json_each(?))",
    ),
    removeSome: db.transaction((runId: string, ids: readonly string[]) => {
      for (const id of ids) removeOne.run(runId, id);
    }),
  };
}

// A put is held whole until its bytes are, then written as one row unless
// the run is closed; a get reads only the part it asks for.
export function createBlobsSqlite(options: BlobsSqliteOptions): Blobs {
  const q = statements(options.database);
  const { insert, part, sizeOf, remove, removeSome, removeOthers } = q;
  return {
    put: (req, signal) =>
      abortable(signal, async () => {
        const { runId } = req;
        if (q.isClosed(runId)) throw new RunClosedError(runId);
        const chunks: Uint8Array[] = [];
        const write = (chunk: Uint8Array): void => void chunks.push(chunk);
        const put = await writeBlob(req, write, signal);
        const { changes } = insert.run(
          runId,
          put.blob,
          joinBytes(chunks),
          runId,
        );
        if (changes === 0 && q.isClosed(runId)) throw new RunClosedError(runId);
        return put;
      }),
    get: (req, signal) =>
      abortable(signal, () => {
        const held = sizeOf(req.runId, req.blob);
        if (held === undefined) return;
        const { start, end } = storedSpan(held, req);
        const row = part.get(start + 1, end - start, req.runId, req.blob);
        const bytes = new Uint8Array(row?.bytes ?? new Uint8Array());
        return { size: held, bytes: byteStream(bytes) };
      }),
    stat: ({ runId, ids }, signal) =>
      abortable(signal, () => ids.map((id) => sizeOf(runId, id))),
    delete: (req, signal) =>
      abortable(signal, () => {
        const asked = deleting(req);
        if ("all" in asked) remove.run(req.runId);
        else if ("only" in asked) removeSome.immediate(req.runId, asked.only);
        else removeOthers.run(req.runId, JSON.stringify([...asked.except]));
      }),
    close: ({ runId }, signal) =>
      abortable(signal, () => {
        q.close.immediate(runId);
      }),
  };
}
