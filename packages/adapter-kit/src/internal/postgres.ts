// Types only, so loading the kit never loads the driver; whoever builds the
// client (an app, a test) imports it.
import type postgres from "postgres";

export type Sql = postgres.Sql;
export type Tx = postgres.TransactionSql;

// Runs `ddl` under a transaction-scoped advisory lock. Concurrent CREATE
// TABLE IF NOT EXISTS for the same table can still collide in the catalog,
// so every migration of one adapter's tables takes that adapter's own
// `lockId`; adapters with distinct tables need distinct ids.
async function migrate(sql: Sql, lockId: number, ddl: string): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(${lockId})`;
    await tx.unsafe(ddl);
  });
}

// Runs `migrate` once per adapter instance, on first use.
export function migrateOnce(
  sql: Sql,
  lockId: number,
  ddl: string,
): () => Promise<void> {
  let migrated: Promise<void> | undefined;
  return () => (migrated ??= migrate(sql, lockId, ddl));
}
