// The reference stdio testee for the whole conversation corpus (the
// contract in @corbits-experimental/core-protocol's conformance/stepped/wire.ts):
// the in-memory stores and driven ports (testee.ts) for the rows of a
// port, the reference node wired to the in-memory stores (node-testee.ts)
// for the rows of port `node`, and the TypeScript hub behind a localhost
// socket for the rows of port `hub`, one row's target open at a time.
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
import { memoryNode } from "./node-testee.ts";
import { REFERENCE_PORTS } from "./testee.ts";

const IMPLEMENTATION = "typescript-reference-memory";

// The stores' testee and the hub's, as one: `open` picks by the row's port.
function storesAndHub(): ConversationTestee {
  const stores = portsTestee(REFERENCE_PORTS, IMPLEMENTATION);
  const hub = hubTestee(typescriptHub(true), IMPLEMENTATION);
  let current = stores;
  return {
    hello: async () => {
      const [a, b] = await Promise.all([stores.hello(), hub.hello()]);
      const offers = [...new Set([...a.offers, ...b.offers])];
      return {
        implementation: IMPLEMENTATION,
        ports: [...a.ports, ...b.ports],
        offers,
      };
    },
    open: (port, clock) => {
      current = port === "hub" ? hub : stores;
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
  return withNode(storesAndHub(), memoryNode());
}

if (import.meta.main) {
  await serveTestee(
    referenceConversations(),
    createInterface({ input: process.stdin }),
    (line) => process.stdout.write(line),
  );
}
