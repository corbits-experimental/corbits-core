// The hub, as its own process: its log store, lease, inbox and blobs in one
// SQLite file under the data directory, so the hub, like every other
// process of the demo, can be killed and started again with nothing lost.
//
//   COMPANION_DATA=<dir> bun demos/companion/mind/hub.ts
//
// It prints `hub <endpoint>` once it listens, on a port of its own unless
// PORT names one.
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { createBlobsSqlite } from "@corbits-experimental/core-adapter-blobs-sqlite";
import { createInboxSqlite } from "@corbits-experimental/core-adapter-inbox-sqlite";
import { createLeaseSqlite } from "@corbits-experimental/core-adapter-lease-sqlite";
import { createLogStoreSqlite } from "@corbits-experimental/core-adapter-log-store-sqlite";
import { createHub } from "@corbits-experimental/core-hub";
import {
  BODIES,
  BODY_REFS,
  bodyPool,
  KEEPER,
  LABELS,
  MIND_POOL,
  MIND_REF,
  PERSON,
  TASK_REF,
} from "./config.ts";
import { MINDS, readCredentials } from "./credentials.ts";

const dataDir = process.env["COMPANION_DATA"];
if (dataDir === undefined) throw new Error("COMPANION_DATA is not set");
const credentials = readCredentials(dataDir);

const database = new Database(join(dataDir, "hub.db"), { create: true });
const hub = createHub({
  ports: {
    logStore: createLogStoreSqlite({ database }),
    lease: createLeaseSqlite({ database }),
    inbox: createInboxSqlite({ database }),
    blobs: createBlobsSqlite({ database }),
  },
  tokens: {
    operator: [
      { id: "operator", token: credentials.operator },
      // A body's principal token acts as the person, and only on the
      // companion's runs.
      ...BODIES.map((body) => ({
        id: PERSON,
        token: credentials.bodies[body].principal,
        scope: { ...LABELS },
      })),
      // The keeper erases the person's recordings, and only on the
      // companion's runs: erasing is an operator's act.
      {
        id: KEEPER,
        token: credentials.keeper,
        scope: { ...LABELS },
        erase: true,
      },
    ],
    executor: [
      ...MINDS.map((id) => ({
        id,
        token: credentials.minds[id],
        serves: [MIND_REF, TASK_REF],
        spawns: [...BODY_REFS, TASK_REF],
        pools: [MIND_POOL],
      })),
      ...BODIES.map((body) => ({
        id: `body-${body}`,
        token: credentials.bodies[body].executor,
        serves: [...BODY_REFS],
        pools: [bodyPool(body)],
      })),
    ],
  },
});

// Loopback unless COMPANION_HOST says otherwise: a Core2 on the LAN needs
// 0.0.0.0, which serves the hub on every interface. The endpoint printed
// stays loopback, which the laptop's own processes use either way.
const server = Bun.serve({
  port: Number(process.env["PORT"] ?? 0),
  hostname: process.env["COMPANION_HOST"] ?? "127.0.0.1",
  idleTimeout: 60,
  fetch: (request) => hub.fetch(request),
});
console.log(`hub http://127.0.0.1:${String(server.port)}`);

async function stop(): Promise<void> {
  await server.stop(true);
  await hub[Symbol.asyncDispose]();
  database.close();
  process.exit(0);
}
process.on("SIGTERM", () => void stop());
process.on("SIGINT", () => void stop());
