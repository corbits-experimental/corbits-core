import { createInboxPostgres } from "@corbits-experimental/core-adapter-inbox-postgres";
import { createInboxSqlite } from "@corbits-experimental/core-adapter-inbox-sqlite";
import { createLeasePostgres } from "@corbits-experimental/core-adapter-lease-postgres";
import { createLeaseSqlite } from "@corbits-experimental/core-adapter-lease-sqlite";
import { createLogStorePostgres } from "@corbits-experimental/core-adapter-log-store-postgres";
import { createLogStoreSqlite } from "@corbits-experimental/core-adapter-log-store-sqlite";
import type { HubPorts } from "@corbits-experimental/core-hub";
import type { Choices } from "./shared.ts";

// The adapters on the shared sqlite database or postgres client.

export const DB_LOG_STORES: Choices<HubPorts["logStore"]> = {
  sqlite: (shared) => createLogStoreSqlite({ database: shared.sqlite() }),
  postgres: (shared) => createLogStorePostgres({ sql: shared.postgres() }),
};

export const DB_LEASES: Choices<HubPorts["lease"]> = {
  sqlite: (shared) => createLeaseSqlite({ database: shared.sqlite() }),
  postgres: (shared) => createLeasePostgres({ sql: shared.postgres() }),
};

export const DB_INBOXES: Choices<HubPorts["inbox"]> = {
  sqlite: (shared) => createInboxSqlite({ database: shared.sqlite() }),
  postgres: (shared) => createInboxPostgres({ sql: shared.postgres() }),
};
