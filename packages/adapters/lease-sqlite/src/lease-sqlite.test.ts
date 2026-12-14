import { Database } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Clock } from "@corbits-experimental/core-protocol";
import {
  leaseCases,
  leaseNodeCases,
  leaseClockCases,
  leaseSharedCases,
  live,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { createLeaseSqlite } from "./index.ts";

const root = await mkdtemp(join(tmpdir(), "lease-sqlite-"));
afterAll(() => rm(root, { recursive: true, force: true }));

let files = 0;

// Connections to a fresh file, opened as an app opens one: WAL so readers
// run beside the writer, and a busy timeout so a second connection waits
// for the write lock. All are closed with the case.
function connections(): { open(): Database; close(): Promise<void> } {
  files += 1;
  const path = join(root, `${String(files)}.db`);
  const opened: Database[] = [];
  return {
    open: () => {
      const database = new Database(path, { create: true });
      database.run("PRAGMA journal_mode = WAL");
      database.run("PRAGMA busy_timeout = 5000");
      opened.push(database);
      return database;
    },
    close: () => {
      for (const database of opened) database.close();
      return Promise.resolve();
    },
  };
}

conformance(
  "lease-sqlite",
  () => {
    const { open, close } = connections();
    return Promise.resolve({
      port: createLeaseSqlite({ database: open() }),
      another: () => Promise.resolve(createLeaseSqlite({ database: open() })),
      dispose: close,
    });
  },
  [...leaseCases, ...leaseNodeCases, ...leaseSharedCases],
);

conformance(
  "lease-sqlite at a clock",
  () => {
    const { open, close } = connections();
    return Promise.resolve({
      port: (clock: Clock) => createLeaseSqlite({ database: open(), clock }),
      dispose: close,
    });
  },
  leaseClockCases,
);

test("lease-sqlite creates its own `leases` table in the database the app builds and never closes it; it keeps a released lease's expiry at the epoch, or at the release's time when it is released `unfinished` [adapter.sql.tables][adapter.convention.app-owned][adapter.lease.expiry]", async () => {
  const database = new Database(":memory:");
  const lease = createLeaseSqlite({ database, clock: () => new Date(5_000) });
  const tables = "SELECT name FROM sqlite_master WHERE type = 'table'";
  expect(database.query(tables).all()).toEqual([{ name: "leases" }]);
  await lease.acquire({ runId: "clean", executorId: "a", ttlMs: 9 }, live());
  await lease.acquire({ runId: "left", executorId: "a", ttlMs: 9 }, live());
  await lease.release({ runId: "clean", lease: 1 }, live());
  await lease.release({ runId: "left", lease: 1, unfinished: true }, live());
  const rows = "SELECT run_id, expires_at FROM leases ORDER BY run_id";
  expect(database.query(rows).all()).toEqual([
    { run_id: "clean", expires_at: 0 },
    { run_id: "left", expires_at: 5_000 },
  ]);
  database.close();
});
