import type { ChildView, Director } from "@corbits-experimental/core-protocol";

// What a workflow step and an agent's tool share of the runs they start:
// a director held, whose definition the parent carries, or a child named by
// its address, which whoever serves it runs.

// Where a spawn goes, and the version it runs under when the parent fixes
// one.
export interface Address {
  readonly ref: string;
  readonly hash?: string;
  readonly pool?: string;
}

export function isHeld(child: object): child is Director {
  return "decide" in child && typeof child.decide === "function";
}

// The access word of a spawn: `director:<ref>`, and `@<pool>` when it names
// one.
export function spawnWord(address: Address): string {
  const pool = address.pool === undefined ? "" : `@${address.pool}`;
  return `director:${address.ref}${pool}`;
}

// The address a child was started at, as its `child.spawned` recorded it.
export function addressOfChild(child: ChildView): Address {
  const { directorRef: ref, directorHash: hash, pool } = child;
  return {
    ref,
    ...(hash === undefined ? {} : { hash }),
    ...(pool === undefined ? {} : { pool }),
  };
}
