import { Database } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Clock } from "@corbits-experimental/core-protocol";
import {
  inboxCases,
  inboxClockCases,
  inboxNodeCases,
  inboxSharedCases,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { createInboxSqlite } from "./index.ts";

const root = await mkdtemp(join(tmpdir(), "inbox-sqlite-"));
afterAll(() => rm(root, { recursive: true, force: true }));

let files = 0;

// Each handle its own connection to one file, opened as an app opens one:
// WAL so readers run beside the writer, and a busy timeout so a second
// connection waits for the write lock.
conformance(
  "inbox-sqlite",
  () => {
    files += 1;
    const path = join(root, `${String(files)}.db`);
    const opened: Database[] = [];
    const handle = (): ReturnType<typeof createInboxSqlite> => {
      const database = new Database(path, { create: true });
      database.run("PRAGMA journal_mode = WAL");
      database.run("PRAGMA busy_timeout = 5000");
      opened.push(database);
      return createInboxSqlite({ database });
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
  [...inboxCases, ...inboxNodeCases, ...inboxSharedCases],
);

// When a delayed input falls due, by the clock the inbox is given.
conformance(
  "inbox-sqlite at a clock",
  () =>
    Promise.resolve({
      port: (clock: Clock) =>
        createInboxSqlite({ database: new Database(":memory:"), clock }),
    }),
  inboxClockCases,
);

test("inbox-sqlite creates its own `inbox` table, with a `due` column, in the database the app builds and never closes it [adapter.sql.tables][adapter.convention.app-owned]", () => {
  const database = new Database(":memory:");
  createInboxSqlite({ database });
  const tables = "SELECT name FROM sqlite_master WHERE type = 'table'";
  expect(database.query(tables).all()).toEqual([
    { name: "inbox" },
    { name: "inbox_closed" },
  ]);
  const columns = database.query("SELECT name FROM pragma_table_info('inbox')");
  expect(columns.all()).toContainEqual({ name: "due" });
  database.close();
});
