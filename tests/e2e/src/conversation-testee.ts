// The reference stdio testee for the whole conversation corpus (the
// contract in @corbits-experimental/core-protocol's conformance/stepped/wire.ts):
// the in-memory stores and driven ports (testee.ts) for the rows of a
// port, the reference node wired to the in-memory stores (node-testee.ts)
// for the rows of port `node`, and the TypeScript hub behind a localhost
// socket for the rows of port `hub`, and the testees of conversations/ for
// the sidecar, its adapter, a hub's client, a module's adapter and the local runtime, one row's
// target open at a time.
// `bun run conformance:rows --conversations` and the Go runner spawn it.
// Usage: bun tests/e2e/src/conversation-testee.ts

import {
  portsTestee,
  serveTestee,
  withNode,
  type ConversationTestee,
} from "@corbits-experimental/core-protocol/conformance";
import { hubTestee, typescriptHub } from "@corbits-experimental/core-tests-hub";
import { createInterface } from "node:readline";
import { clientTestee } from "./conversations/client-testee.ts";
import { launcherTestee } from "./conversations/launcher-testee.ts";
import { moduleTestee } from "./conversations/module-testee.ts";
import { runtimeTestee } from "./conversations/runtime-testee.ts";
import { sidecarTestee } from "./conversations/sidecar-testee.ts";
import { memoryNode } from "./node-testee.ts";
import { REFERENCE_PORTS } from "./testee.ts";

const IMPLEMENTATION = "typescript-reference-memory";

type Target = Omit<ConversationTestee, "hello">;

// The ports whose rows this repository plays on testees of its own
// (conversations/).
const OWN: Readonly<Record<string, () => Target>> = {
  sidecar: sidecarTestee,
  "sidecar-adapter": launcherTestee,
  client: clientTestee,
  module: moduleTestee,
  runtime: runtimeTestee,
};

// The stores' testee, the hub's and those, as one: `open` picks by the
// row's port.
function everyPort(): ConversationTestee {
  const stores = portsTestee(REFERENCE_PORTS, IMPLEMENTATION);
  const hub = hubTestee(typescriptHub(true), IMPLEMENTATION);
  let current: Target = stores;
  const targetOf = (port: string): Target =>
    port === "hub" ? hub : (OWN[port]?.() ?? stores);
  return {
    hello: async () => {
      const [a, b] = await Promise.all([stores.hello(), hub.hello()]);
      const offers = [...new Set([...a.offers, ...b.offers])];
      return {
        implementation: IMPLEMENTATION,
        ports: [...a.ports, ...b.ports, ...Object.keys(OWN)],
        offers,
      };
    },
    open: (port, clock) => {
      current = targetOf(port);
      return current.open(port, clock);
    },
    another: (handle) => current.another(handle),
    call: (...args) => current.call(...args),
    feed: (...args) => current.feed(...args),
    cancel: (started) => current.cancel(started),
    advance: (ms) => current.advance(ms),
    now: () => current.now(),
    close: () => current.close(),
  };
}

// Every target of the corpus, as one testee.
export function referenceConversations(): ConversationTestee {
  return withNode(everyPort(), memoryNode());
}

if (import.meta.main) {
  await serveTestee(
    referenceConversations(),
    createInterface({ input: process.stdin }),
    (line) => process.stdout.write(line),
  );
}
