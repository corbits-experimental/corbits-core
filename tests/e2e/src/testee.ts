// The reference's ports for conversations (rules `port.suites.*`): the in-memory
// stores and the driven ports of testee-driven.ts, one port per row, which
// the stdio testee (conversation-testee.ts) serves.

import { createBlobsMemory } from "@corbits-experimental/core-protocol";
import { type Target } from "@corbits-experimental/core-protocol/conformance";
import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import { createLeaseMemory } from "@corbits-experimental/core-adapter-lease-memory";
import { createLogStoreMemory } from "@corbits-experimental/core-adapter-log-store-memory";
import { DRIVEN_PORTS } from "./testee-driven.ts";

// One backing per `make`; `another` is a second handle on it, which for an
// in-memory adapter is the same object.
function shared(make: () => unknown): Target {
  return {
    make: () => {
      const port = make();
      return Promise.resolve({ port, another: () => Promise.resolve(port) });
    },
  };
}

// A store on the rows' injected clock, when the row gives one.
function clocked(make: (clock?: () => Date) => unknown): Target {
  return {
    make: (clock) => {
      const port = make(clock);
      return Promise.resolve({ port, another: () => Promise.resolve(port) });
    },
    clocked: true,
  };
}

export const REFERENCE_PORTS: Readonly<Record<string, Target>> = {
  "log-store": shared(() => createLogStoreMemory()),
  blobs: shared(() => createBlobsMemory()),
  lease: clocked((clock) => createLeaseMemory(clock ? { clock } : {})),
  inbox: clocked((clock) => createInboxMemory(clock ? { clock } : {})),
  ...DRIVEN_PORTS,
};
