import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { required, type Env } from "@corbits-experimental/core-adapter-kit";
import postgres from "postgres";

// What the adapters chosen may share: one directory, one database file and
// one connection pool, each opened only if some port picks it and closed
// with the hub.
export interface Shared {
  dir(): string;
  sqlite(): Database;
  postgres(): postgres.Sql;
}

// The adapters one environment variable chooses among, by name.
export type Choices<P> = Readonly<Record<string, (shared: Shared) => P>>;

export function sharedFrom(env: Env, stack: AsyncDisposableStack): Shared {
  let sqlite: Database | undefined;
  let pool: postgres.Sql | undefined;
  return {
    dir: () => required(env, "DATA_DIR"),
    sqlite: () =>
      (sqlite ??= stack.use(sqliteAt(required(env, "SQLITE_PATH")))),
    postgres: () =>
      (pool ??= stack.use(postgresAt(required(env, "DATABASE_URL")))),
  };
}

// The one database the sqlite adapters share; each creates and owns its own
// tables. Its parent directory is created when missing, so SQLITE_PATH may
// name a directory the deployment has not made yet. WAL lets readers run
// beside the single writer; the busy timeout makes a second process wait for
// the write lock instead of failing at once.
function sqliteAt(path: string): Database & Disposable {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const database = new Database(path, { create: true });
  database.run("PRAGMA journal_mode = WAL");
  database.run("PRAGMA busy_timeout = 5000");
  return Object.assign(database, {
    [Symbol.dispose]: () => {
      database.close();
    },
  });
}

// The one connection pool the postgres adapters share; each creates and
// owns its own tables.
function postgresAt(url: string): postgres.Sql & AsyncDisposable {
  const sql = postgres(url, { onnotice: () => {} });
  return Object.assign(sql, { [Symbol.asyncDispose]: () => sql.end() });
}
