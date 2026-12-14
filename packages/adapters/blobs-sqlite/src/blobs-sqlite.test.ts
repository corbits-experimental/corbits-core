import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { byteStream } from "@corbits-experimental/core-protocol";
import {
  blobsCases,
  blobsNodeCases,
  blobsSharedCases,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { createBlobsSqlite } from "./index.ts";

// A second handle is a second store on the same connection.
conformance(
  "blobs-sqlite [adapter.blobs.passes][adapter.blobs.write-blob]",
  () => {
    const database = new Database(":memory:");
    return Promise.resolve({
      port: createBlobsSqlite({ database }),
      another: () => Promise.resolve(createBlobsSqlite({ database })),
      dispose: () => {
        database.close();
        return Promise.resolve();
      },
    });
  },
  [...blobsCases, ...blobsNodeCases, ...blobsSharedCases],
);

test("blobs-sqlite creates its own `blobs(run_id, id, bytes)` table, keyed by run and name, in the database the app builds; a put takes the whole blob, then inserts one row, so a put that fails leaves no row [adapter.blobs.sqlite.table][adapter.blobs.sqlite.put][adapter.sql.tables]", async () => {
  const database = new Database(":memory:");
  const blobs = createBlobsSqlite({ database });
  const columns = database.query("SELECT name, pk FROM pragma_table_info(?)");
  expect(columns.all("blobs")).toEqual([
    { name: "run_id", pk: 1 },
    { name: "id", pk: 2 },
    { name: "bytes", pk: 0 },
  ]);
  const tables = "SELECT name FROM sqlite_master WHERE type = 'table'";
  expect(database.query(tables).all()).toEqual([
    { name: "blobs" },
    { name: "blobs_closed" },
  ]);
  const short = { runId: "run", size: 2, bytes: byteStream(Uint8Array.of(7)) };
  await expect(blobs.put(short)).rejects.toThrow("stated 2 bytes");
  const rows = database.query("SELECT run_id, id FROM blobs");
  expect(rows.all()).toEqual([]);
  const bytes = byteStream(Uint8Array.of(7));
  const { blob } = await blobs.put({ runId: "run", size: 1, bytes });
  expect(rows.all()).toEqual([{ run_id: "run", id: blob }]);
  database.close();
});
