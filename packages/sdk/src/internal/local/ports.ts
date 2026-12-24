import { createCryptoWebcrypto } from "@corbits-experimental/core-adapter-crypto-webcrypto";
import { createIsolationInprocess } from "@corbits-experimental/core-adapter-isolation-inprocess";
import { createMessagingMemory } from "@corbits-experimental/core-adapter-messaging-memory";
import {
  withErasure,
  type SpillOptions,
} from "@corbits-experimental/core-protocol";
import { takeBack } from "../app/left-behind.ts";
import type { Node } from "../app/node/serve.ts";
import type { RuntimeOptions } from "../app/runtime/options.ts";
import { secretsOf } from "./secrets.ts";
import type { LocalPorts, Stores } from "./stores.ts";

export type Wired = RuntimeOptions & { readonly stores: Stores };

// The stores, what `node` answers each run with, and the adapters given, a
// module's under its name; the rest by default, in this process. `secrets`
// configures its default, so beside the port it is a mistake, refused rather
// than ignored.
export function wirePorts(options: Wired, node: Node): LocalPorts {
  const { stores, secrets } = options;
  const adapters = (options.adapters ?? {}) as Partial<LocalPorts>;
  if (secrets && adapters.secrets) {
    throw new TypeError("runtime: give secrets or adapters.secrets, not both");
  }
  const { logStore, lease, inbox, blobs } = stores;
  return {
    ...adapters,
    ...node.ports,
    messaging: adapters.messaging ?? createMessagingMemory(),
    secrets: adapters.secrets ?? secretsOf(secrets ?? {}),
    isolation:
      adapters.isolation ??
      createIsolationInprocess({
        crypto: createCryptoWebcrypto(),
        tools: ({ runId }) => node.toolsOf(runId),
      }),
    logStore,
    lease,
    inbox,
    // Read through the run's records, so an erased blob reads absent
    // before it is deleted.
    blobs: withErasure(blobs, logStore),
  };
}

// What the options say of the executor and the log together.
export function agreed(
  options: Wired,
  serving: Node,
): { readonly executorId: string; readonly spill?: SpillOptions } {
  if (options.erasable && options.spill) {
    throw new TypeError("runtime: give erasable, or a spill of your own");
  }
  if (options.lease && options.executor) {
    throw new TypeError(
      "runtime: give lease, or an executor that keeps its own",
    );
  }
  const { executorId = `local-${crypto.randomUUID()}` } = options.reclaim
    ? takeBack(options, serving.warn)
    : options;
  const spill = options.erasable ? { over: 0 } : options.spill;
  return { executorId, ...(spill === undefined ? {} : { spill }) };
}
