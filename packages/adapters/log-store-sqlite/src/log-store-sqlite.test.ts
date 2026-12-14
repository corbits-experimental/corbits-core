import { Database } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type NewEvent } from "@corbits-experimental/core-protocol";
import {
  live,
  logStoreCases,
  logStoreNodeCases,
  logStoreSharedCases,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { createLogStoreSqlite } from "./index.ts";

const root = await mkdtemp(join(tmpdir(), "log-store-sqlite-"));
afterAll(() => rm(root, { recursive: true, force: true }));

let files = 0;

// Each handle its own connection to one file, opened as an app opens one:
// WAL so readers run beside the writer, and a busy timeout so a second
// connection waits for the write lock.
conformance(
  "log-store-sqlite",
  () => {
    files += 1;
    const path = join(root, `${String(files)}.db`);
    const opened: Database[] = [];
    const handle = (): ReturnType<typeof createLogStoreSqlite> => {
      const database = new Database(path, { create: true });
      database.run("PRAGMA journal_mode = WAL");
      database.run("PRAGMA busy_timeout = 5000");
      opened.push(database);
      return createLogStoreSqlite({ database });
    };
    return Promise.resolve({
      port: handle(),
      another: () => Promise.resolve(handle()),
      dispose: () => {
        for (const database of opened) database.close();
        return Promise.resolve();
      },
    });
  },
  [...logStoreCases, ...logStoreNodeCases, ...logStoreSharedCases],
);

test("log-store-sqlite creates its own tables in the database the app builds, `events`, `log_heads` for a run's token, and `log_runs` with `log_labels` for its number, whether it has ended and its labels; `delete` removes the run's rows, and the database is never closed [adapter.log-store.backing][adapter.log-store.token][adapter.log-store.rev][adapter.log-store.delete][adapter.sql.tables][adapter.convention.app-owned]", async () => {
  const database = new Database(":memory:");
  const store = createLogStoreSqlite({ database });
  const all = (sql: string): unknown[] => database.query(sql).all();
  const tables = "SELECT name FROM sqlite_master WHERE type = 'table'";
  const names = ["events", "log_heads", "log_labels", "log_runs"];
  expect(all(`${tables} ORDER BY name`)).toEqual(
    names.map((name) => ({ name })),
  );
  const trigger = { type: "manual", payload: null };
  const data = { directorRef: "d", trigger, labels: { tenant: "t" } };
  const actor = { executorId: "x", lease: 3 };
  const at = "2026-11-24T10:00:00.000Z";
  const first = { v: 1, runId: "run", id: "s", at, actor, data };
  const events = [{ ...first, kind: "run.started" } as NewEvent];
  await store.append(
    { runId: "run", expectedSeq: 0, lease: 3, events },
    live(),
  );
  expect(all("SELECT * FROM log_heads")).toEqual([{ run_id: "run", lease: 3 }]);
  expect(all("SELECT * FROM log_runs")).toEqual([
    { run_id: "run", rev: 1, ended: 0 },
  ]);
  expect(all("SELECT name, value FROM log_labels")).toEqual([
    { name: "tenant", value: "t" },
  ]);
  await store.delete({ runId: "run" }, live());
  const left = ["events", "log_heads", "log_runs", "log_labels"].flatMap(
    (table) => all(`SELECT * FROM ${table}`),
  );
  expect(left).toEqual([]);
  database.close();
});
