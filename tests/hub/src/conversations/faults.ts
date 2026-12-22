// How the stores of a hub conversation misbehave, and the record they keep
// of what the hub asked of them, so a row can say what never reached a store.

import type { Ports } from "@corbits-experimental/core-protocol";
import type { HubPorts } from "@corbits-experimental/core-hub";

// By the call: `ignored` answers as if done and does nothing, as a store
// keeps a dead writer's bytes; `fails-once` rejects the first such call, as
// a node stops part way, and `fails-twice` the first two; `hangs` never
// answers; `{ once, after? }` answers one call with that, the first unless
// it lets `after` go before, the store never asked, as
// one a lease ran out under refuses an append, and `{ every }` each, as a
// store shared with a newer writer answers a read.
export type StoreFault =
  | "ignored"
  | "fails-once"
  | "fails-twice"
  | "hangs"
  | { readonly once: unknown; readonly after?: number }
  | { readonly every: unknown };

// Each fault by its store operation, as `store-calls` names it
// (`blobs.delete`, `log-store.append`).
export type HubFaults = Readonly<Record<string, StoreFault>>;

export type Stores = HubPorts & Pick<Ports, "blobs">;

export const STORES: Readonly<Record<string, keyof Stores>> = {
  "log-store": "logStore",
  lease: "lease",
  inbox: "inbox",
  blobs: "blobs",
};

type Op = (...args: unknown[]) => unknown;

// One call the hub made of a store: its operation and its request, as JSON,
// an append's events by their kinds and a put's bytes left out.
export interface StoreCall {
  readonly call: string;
  readonly with: unknown;
}

function shown(call: string, req: unknown): StoreCall {
  const {
    bytes: _bytes,
    events,
    ...rest
  } = { ...(req as object) } as {
    bytes?: unknown;
    events?: readonly { kind: string }[];
  };
  const kinds = events ? { events: events.map((event) => event.kind) } : {};
  return { call, with: { ...rest, ...kinds } };
}

const stopped = (): Promise<never> =>
  Promise.reject(new Error("the store stopped"));

function faulted(op: Op, fault: StoreFault | undefined): Op {
  if (fault === undefined) return op;
  if (fault === "ignored") return () => Promise.resolve();
  if (fault === "hangs") return () => new Promise(() => {});
  if (typeof fault === "object" && "every" in fault) {
    return () => Promise.resolve(fault.every);
  }
  let before = typeof fault === "object" ? (fault.after ?? 0) : 0;
  let left = fault === "fails-twice" ? 2 : 1;
  return (...args) => {
    if (before > 0 || left === 0) {
      before -= 1;
      return op(...args);
    }
    left -= 1;
    return typeof fault === "object" ? Promise.resolve(fault.once) : stopped();
  };
}

// `stores` as the hub is given them: each call recorded, then as `faults`
// has it go. The rows' own store calls go to `stores` themselves.
export function watched(
  stores: Stores,
  faults: HubFaults,
  record: (call: StoreCall) => void,
): Stores {
  const wrapped = Object.entries(STORES).map(([name, key]) => {
    const store = stores[key] as unknown as Record<string, unknown>;
    const ops = Object.entries(store).map(([method, op]) => {
      if (typeof op !== "function") return [method, op];
      const call = `${name}.${method}`;
      const run = faulted((op as Op).bind(store), faults[call]);
      return [
        method,
        (...args: unknown[]) => {
          record(shown(call, args[0]));
          return run(...args);
        },
      ];
    });
    return [key, Object.fromEntries(ops)];
  });
  return Object.fromEntries(wrapped) as Stores;
}
