import type { Env } from "@corbits-experimental/core-adapter-kit";
import type { HubPorts } from "@corbits-experimental/core-hub";
import { BLOBS } from "./blobs.ts";
import { DB_INBOXES, DB_LEASES, DB_LOG_STORES } from "./databases.ts";
import { FILE_INBOXES, FILE_LEASES, FILE_LOG_STORES } from "./files.ts";
import { sharedFrom, type Choices } from "./shared.ts";

// The lease, inbox and blob store of the log store's family, when not
// chosen apart.
const FAMILY: Readonly<Record<string, string>> = { jsonl: "fs" };

// The hub's four ports from the environment, opened on `stack`, which
// closes them. LOG_STORE, LEASE, INBOX and BLOBS each pick an adapter; they
// mix freely, since a log store fences on the tokens it is sent and never
// reads lease storage. LEASE, INBOX and BLOBS default to
// LOG_STORE's family, so a durable log keeps its bytes durably too.
export function storesFrom(env: Env, stack: AsyncDisposableStack): HubPorts {
  const shared = sharedFrom(env, stack);
  const logStore = env["LOG_STORE"] ?? "memory";
  const family = FAMILY[logStore] ?? logStore;
  const pick = <P>(name: string, choices: Choices<P>, fallback: string): P => {
    const build = choices[env[name] ?? fallback];
    if (!build) {
      throw new Error(`${name} must be ${Object.keys(choices).join(", ")}`);
    }
    return build(shared);
  };
  return {
    logStore: pick(
      "LOG_STORE",
      { ...FILE_LOG_STORES, ...DB_LOG_STORES },
      logStore,
    ),
    lease: pick("LEASE", { ...FILE_LEASES, ...DB_LEASES }, family),
    inbox: pick("INBOX", { ...FILE_INBOXES, ...DB_INBOXES }, family),
    blobs: pick("BLOBS", BLOBS, family),
  };
}
