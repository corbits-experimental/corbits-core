// The store families the stores matrix runs on that keep a database:
// sqlite on a temp file, and postgres at a caller's URL. Each builds its
// driver itself, as an app would.

import { Database } from "bun:sqlite";
import { join } from "node:path";
import { createInboxPostgres } from "@corbits-experimental/core-adapter-inbox-postgres";
import { createInboxSqlite } from "@corbits-experimental/core-adapter-inbox-sqlite";
import { createLeasePostgres } from "@corbits-experimental/core-adapter-lease-postgres";
import { createLeaseSqlite } from "@corbits-experimental/core-adapter-lease-sqlite";
import { createLogStorePostgres } from "@corbits-experimental/core-adapter-log-store-postgres";
import { createLogStoreSqlite } from "@corbits-experimental/core-adapter-log-store-sqlite";
import postgres from "postgres";
import { tempDir, type Family } from "./store-families.ts";

export const sqlite: Family = {
  name: "sqlite",
  open: async () => {
    const { dir, remove } = await tempDir();
    const opened: Database[] = [];
    return {
      connect: () => {
        const database = new Database(join(dir, "runs.db"), { create: true });
        database.run("PRAGMA journal_mode = WAL");
        database.run("PRAGMA busy_timeout = 5000");
        opened.push(database);
        return {
          logStore: createLogStoreSqlite({ database }),
          lease: createLeaseSqlite({ database }),
          inbox: createInboxSqlite({ database }),
        };
      },
      dispose: async () => {
        for (const database of opened) database.close();
        await remove();
      },
    };
  },
};

// Runs are named by fresh uuids, so a shared database needs no cleanup
// between tests.
export function postgresFamily(url: string): Family {
  return {
    name: "postgres",
    open: () => {
      const opened: postgres.Sql[] = [];
      return Promise.resolve({
        connect: () => {
          const sql = postgres(url, { onnotice: () => {} });
          opened.push(sql);
          return {
            logStore: createLogStorePostgres({ sql }),
            lease: createLeasePostgres({ sql }),
            inbox: createInboxPostgres({ sql }),
          };
        },
        dispose: async () => {
          await Promise.all(opened.map((sql) => sql.end()));
        },
      });
    },
  };
}
