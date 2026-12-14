import { createBlobsFs } from "@corbits-experimental/core-adapter-blobs-fs";
import { createBlobsPostgres } from "@corbits-experimental/core-adapter-blobs-postgres";
import { createBlobsSqlite } from "@corbits-experimental/core-adapter-blobs-sqlite";
import {
  createBlobsMemory,
  type Blobs,
} from "@corbits-experimental/core-protocol";
import type { Choices } from "./shared.ts";

// The blob stores: in memory, in DATA_DIR, or on the shared sqlite
// database or postgres client.
export const BLOBS: Choices<Blobs> = {
  memory: () => createBlobsMemory(),
  fs: (shared) => createBlobsFs({ dir: shared.dir() }),
  sqlite: (shared) => createBlobsSqlite({ database: shared.sqlite() }),
  postgres: (shared) => createBlobsPostgres({ sql: shared.postgres() }),
};
