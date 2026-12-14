import { migrateOnce, type Sql } from "@corbits-experimental/core-adapter-kit";
import {
  abortable,
  byteStream,
  deleting,
  joinBytes,
  RunClosedError,
  SALT_BYTES,
  storedSpan,
  writeBlob,
  type BlobBody,
  type Blobs,
  type GetBlobRequest,
  type PutBlobRequest,
  type PutBlobResult,
} from "@corbits-experimental/core-protocol";

export interface BlobsPostgresOptions {
  sql: Sql;
}

// This adapter's own tables. `blobs_closed` holds every run closed, for the
// database's life; a database made before it gains it on first use.
const SCHEMA = `CREATE TABLE IF NOT EXISTS blobs (
  run_id TEXT NOT NULL, id TEXT NOT NULL, bytes BYTEA NOT NULL,
  PRIMARY KEY (run_id, id));
CREATE TABLE IF NOT EXISTS blobs_closed (run_id TEXT PRIMARY KEY)`;
// This adapter's migration lock; other postgres adapters take their own.
const MIGRATION_LOCK = 7_402_116;

// The part of a blob a get asks for, read with its size first.
async function part(
  sql: Sql,
  req: GetBlobRequest,
): Promise<BlobBody | undefined> {
  const [held] = await sql<{ size: number }[]>`
    SELECT octet_length(bytes) AS size FROM blobs
    WHERE run_id = ${req.runId} AND id = ${req.blob}`;
  if (held === undefined) return;
  const size = held.size - SALT_BYTES;
  const { start, end } = storedSpan(size, req);
  const [row] = await sql<{ bytes: Buffer }[]>`
    SELECT substring(bytes FROM ${start + 1} FOR ${end - start}) AS bytes
    FROM blobs WHERE run_id = ${req.runId} AND id = ${req.blob}`;
  const bytes = new Uint8Array(row?.bytes ?? Buffer.alloc(0));
  return { size, bytes: byteStream(bytes) };
}

async function closed(sql: Sql, runId: string): Promise<boolean> {
  const rows = await sql`SELECT 1 FROM blobs_closed WHERE run_id = ${runId}`;
  return rows.length > 0;
}

// Checked, written, then checked again: a close commits its mark before it
// deletes, so a put whose row the delete did not see finds the mark here
// and takes its blob back.
async function put(
  sql: Sql,
  req: PutBlobRequest,
  signal?: AbortSignal,
): Promise<PutBlobResult> {
  const { runId } = req;
  if (await closed(sql, runId)) throw new RunClosedError(runId);
  const chunks: Uint8Array[] = [];
  const write = (chunk: Uint8Array): void => void chunks.push(chunk);
  const written = await writeBlob(req, write, signal);
  const bytes = Buffer.from(joinBytes(chunks));
  const row = { run_id: runId, id: written.blob, bytes };
  await sql`INSERT INTO blobs ${sql(row)} ON CONFLICT DO NOTHING`;
  if (!(await closed(sql, runId))) return written;
  await sql`DELETE FROM blobs WHERE run_id = ${runId} AND id = ${written.blob}`;
  throw new RunClosedError(runId);
}

// The tables are created on first use. A put is held whole until its bytes
// are, then written as one row; a get reads only the part it asks for.
export function createBlobsPostgres(options: BlobsPostgresOptions): Blobs {
  const { sql } = options;
  const ready = migrateOnce(sql, MIGRATION_LOCK, SCHEMA);
  return {
    put: (req, signal) =>
      abortable(signal, async () => {
        await ready();
        return await put(sql, req, signal);
      }),
    get: (req, signal) =>
      abortable(signal, async () => {
        await ready();
        return await part(sql, req);
      }),
    stat: ({ runId, ids }, signal) =>
      abortable(signal, async () => {
        await ready();
        const rows = await sql<{ id: string; size: number }[]>`
          SELECT id, octet_length(bytes) AS size FROM blobs
          WHERE run_id = ${runId} AND id = ANY(${[...ids]})`;
        const held = new Map(rows.map((row) => [row.id, row.size]));
        return ids.map((id) => {
          const size = held.get(id);
          return size === undefined ? undefined : size - SALT_BYTES;
        });
      }),
    delete: (req, signal) =>
      abortable(signal, async () => {
        const asked = deleting(req);
        const { runId } = req;
        await ready();
        await ("all" in asked
          ? sql`DELETE FROM blobs WHERE run_id = ${runId}`
          : "only" in asked
            ? sql`DELETE FROM blobs WHERE run_id = ${runId} AND id = ANY(${[...asked.only]})`
            : sql`DELETE FROM blobs WHERE run_id = ${runId} AND NOT (id = ANY(${[...asked.except]}))`);
      }),
    // The mark is committed on its own, before the delete.
    close: ({ runId }, signal) =>
      abortable(signal, async () => {
        await ready();
        await sql`
          INSERT INTO blobs_closed (run_id) VALUES (${runId})
          ON CONFLICT DO NOTHING`;
        await sql`DELETE FROM blobs WHERE run_id = ${runId}`;
      }),
  };
}
