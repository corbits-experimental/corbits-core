import { Database } from "bun:sqlite";
import { realpathSync } from "node:fs";
import { createBlobsSqlite } from "@corbits-experimental/core-adapter-blobs-sqlite";
import { createInboxSqlite } from "@corbits-experimental/core-adapter-inbox-sqlite";
import { createLeaseSqlite } from "@corbits-experimental/core-adapter-lease-sqlite";
import { createLogStoreSqlite } from "@corbits-experimental/core-adapter-log-store-sqlite";
import type { Stores } from "./internal/app/runtime/stores.ts";
import { leftBehind } from "./internal/app/runtime/left-behind.ts";

const BUSY = "PRAGMA busy_timeout = 5000";
// Kept here, or a lock that nobody refers to would be let go.
const locks = new Set<Database>();

function isAlone(lock: Database): boolean {
  try {
    lock.run("BEGIN EXCLUSIVE");
    return true;
  } catch (error) {
    if ((error as { code?: string }).code === "SQLITE_BUSY") return false;
    throw error;
  }
}

/** Says that this process has the file open, by a lock on a file beside it, which the system takes away with the process, however it ends. `left` are the leases of dead ones: those in the file, where no other process has it open. */
function opened({ filename }: Database, leases: () => Held[]): Opened {
  if (filename === "" || filename === ":memory:") {
    return { left: [], close: () => {} };
  }
  // By whatever link it was opened, it is the same file.
  const lock = new Database(`${realpathSync(filename)}-open`);
  const left = isAlone(lock) ? leases() : undefined;
  if (left) lock.run("COMMIT");
  lock.run(BUSY);
  lock.run("BEGIN");
  lock.run("SELECT count(*) FROM sqlite_master");
  locks.add(lock);
  const close = (): void => {
    locks.delete(lock);
    lock.close();
  };
  return { left, close };
}
interface Held {
  readonly run: string;
  readonly lease: number;
}
interface Opened {
  readonly left: readonly Held[] | undefined;
  readonly close: () => void;
}

/** All four stores in one SQLite file. A database that is open already keeps its own settings, and stays its owner's to close. */
export function sqlite(file: string | Database): Stores & Disposable {
  const isOurs = typeof file === "string";
  const database = isOurs ? new Database(file) : file;
  if (isOurs) {
    // Another process may write to the file at the same moment.
    database.run(BUSY);
    // What is erased is gone from the file.
    database.run("PRAGMA secure_delete = ON");
  }
  const lease = createLeaseSqlite({ database });
  const { left, close } = opened(database, () =>
    database
      .query<Held, []>(
        "SELECT run_id AS run, lease FROM leases WHERE executor_id IS NOT NULL",
      )
      .all(),
  );
  leftBehind.set(lease, (executorId) => {
    const now = Date.now();
    const free = database.query(
      "UPDATE leases SET expires_at = ? WHERE run_id = ? AND lease = ? AND executor_id = ? AND expires_at > ?",
    );
    for (const one of left ?? []) {
      free.run(now, one.run, one.lease, executorId, now);
    }
    return left !== undefined;
  });
  return {
    logStore: createLogStoreSqlite({ database }),
    lease,
    inbox: createInboxSqlite({ database }),
    blobs: createBlobsSqlite({ database }),
    [Symbol.dispose]: () => {
      close();
      if (isOurs) database.close();
    },
  };
}
