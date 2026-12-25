import type {
  ChildView,
  DecisionData,
  Director,
} from "@corbits-experimental/core-protocol";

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

// The address of a ref, without a half it has none of.
export function addressOf(
  ref: string,
  hash: string | undefined,
  pool?: string,
): Address {
  return {
    ref,
    ...(hash === undefined ? {} : { hash }),
    ...(pool === undefined ? {} : { pool }),
  };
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
export const addressOfChild = (child: ChildView): Address =>
  addressOf(child.directorRef, child.directorHash, child.pool);

// What the `child.spawned` of a child started at `address` holds.
// `scheduleToStartMs`: how long it may wait for an executor.
export function spawned(
  stepId: string,
  childRunId: string,
  { ref, hash, pool }: Address,
  input: { ref: string },
  scheduleToStartMs?: number,
): DecisionData<"child.spawned"> {
  return {
    stepId,
    childRunId,
    directorRef: ref,
    ...(hash === undefined ? {} : { directorHash: hash }),
    ...(pool === undefined ? {} : { pool }),
    ...(scheduleToStartMs === undefined ? {} : { scheduleToStartMs }),
    input,
  };
}
