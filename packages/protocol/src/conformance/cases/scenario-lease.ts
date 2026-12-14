import type { Holder, Lease } from "../../index.ts";
import type { Ledger } from "./scenario-ledger.ts";

// The lease of a scenario's run,
// answering at once: handed out in turn, the next above every lease in the
// log it starts from. `expire` lets it go from its holder, whose renewals
// are then refused, as a lease that ran out would be.

export type WorldLease = Lease & { expire(): void };

interface LeaseWorld {
  activity: number;
  readonly releases: { executor: string; unfinished: boolean }[];
  readonly ledger: Ledger;
}

export function worldLease(
  world: LeaseWorld,
  last: number,
  clock: () => Date,
): WorldLease {
  let next = last;
  let holder: Holder | undefined;
  const holders = new Map<number, string>();
  const settled = <T>(value: T): Promise<T> => {
    world.activity += 1;
    return Promise.resolve(value);
  };
  return {
    acquire: ({ executorId, ttlMs }) => {
      if (holder) return settled({ ok: false, heldBy: holder.executorId });
      next += 1;
      const expiresAt = new Date(clock().getTime() + ttlMs).toISOString();
      holder = { executorId, lease: next, expiresAt };
      holders.set(next, executorId);
      world.ledger.grant(executorId, next);
      return settled({ ok: true, lease: next, expiresAt });
    },
    renew: ({ lease, ttlMs }) => {
      if (holder?.lease !== lease) {
        return settled({ ok: false, error: "LeaseLost" });
      }
      const expiresAt = new Date(clock().getTime() + ttlMs).toISOString();
      holder = { ...holder, expiresAt };
      return settled({ ok: true, expiresAt });
    },
    release: ({ lease, unfinished }) => {
      const executor = holders.get(lease) ?? String(lease);
      world.releases.push({ executor, unfinished: unfinished === true });
      if (holder?.lease === lease) holder = undefined;
      return settled(
        lease === next ? { ok: true } : { ok: false, error: "LeaseLost" },
      );
    },
    holder: () => settled(holder),
    // Only a node listens.
    listen: () => Promise.reject(new Error("unused")),
    abandoned: () => settled([]),
    expire: (): void => {
      holder = undefined;
    },
  };
}
