import {
  isName,
  nameRefusal,
  type Director,
  type Failure,
} from "@corbits-experimental/core-protocol";
import { isHeld, type Address } from "../decision/children.ts";
import { evaluate, type Selector, type SelectorContext } from "./selectors.ts";

// A child named by its address and not held: whoever serves its ref, in its
// pool, runs it, so it stays out of `Director.directors`.
// `ref` is a name, or a selector read as the step starts; `refs`, the names
// such a selector may read with nothing asked of access. `hash` pins a
// literal ref's version.
export interface NamedChild {
  readonly ref: string | Selector;
  readonly hash?: string;
  readonly refs?: readonly string[];
}

// What a run or a loop starts: a director the workflow holds, or a child by
// name.
export type Child = Director | NamedChild;

// Where the child runs: a pool by name, or a selector read as the step
// starts, with `pools` the names it may read with nothing asked of access;
// and how long it may wait for an executor before the node fails it
// (`scheduleToStartMs`), every attempt or iteration anew.
export interface Placed {
  readonly pool?: string | Selector;
  readonly pools?: readonly string[];
  readonly scheduleToStartMs?: number;
}

// The selectors an address reads, which the step comes after like any
// other it reads.
export function addressSelectors(child: Child, placed: Placed): Selector[] {
  const ref = isHeld(child) ? undefined : child.ref;
  return [ref, placed.pool].filter(
    (s): s is Selector => s !== undefined && typeof s !== "string",
  );
}

// Why a declared set is no list of names, or undefined.
function setProblem(
  field: string,
  names: readonly string[],
): string | undefined {
  if (!Array.isArray(names) || names.length === 0) {
    return `${field} must list one name at least`;
  }
  const bad = names.find((name) => typeof name !== "string" || !isName(name));
  const why = bad === undefined ? undefined : nameRefusal(String(bad));
  return why && `${field}: ${why.message}`;
}

// Why one half of an address cannot be: a literal that is no name, or a
// declared set beside a literal, which would declare nothing.
function halfProblem(
  field: "ref" | "pool",
  value: string | Selector | undefined,
  declared: readonly string[] | undefined,
): string | undefined {
  const set = field === "ref" ? "refs" : "pools";
  if (typeof value === "string") {
    const why = nameRefusal(value);
    if (why) return `${field}: ${why.message}`;
    return declared === undefined
      ? undefined
      : `${set} declares what a selector ${field} may read; a ${field} written as a name needs none`;
  }
  if (value === undefined) {
    return declared === undefined
      ? undefined
      : `${set} needs a ${field} to declare`;
  }
  return declared === undefined ? undefined : setProblem(set, declared);
}

// Why a step's address cannot be, or undefined; said when the workflow is
// defined.
export function addressProblem(
  child: Child,
  placed: Placed,
): string | undefined {
  const pool = halfProblem("pool", placed.pool, placed.pools);
  if (isHeld(child) || pool !== undefined) return pool;
  if (typeof child.ref !== "string" && child.hash !== undefined) {
    return "a hash pins a ref written as a name; a selector ref has none";
  }
  return halfProblem("ref", child.ref, child.refs);
}

type Half =
  | { readonly ok: true; readonly value: string; readonly fixed: boolean }
  | { readonly ok: false; readonly error: Failure };

// One half of an address as the step starts: a literal, fixed by the
// definition; a selector's name, fixed when it is among those declared,
// refused when declared and not among them, and otherwise left for access
// to decide.
function chosen(
  stepId: string,
  field: "ref" | "pool",
  value: string | Selector,
  declared: readonly string[] | undefined,
  ctx: SelectorContext,
): Half {
  if (typeof value === "string") return { ok: true, value, fixed: true };
  const read = evaluate(value, ctx);
  const fail = (message: string, code = "invalid-input"): Half => ({
    ok: false,
    error: { message: `step ${stepId}: ${message}`, code },
  });
  if (!read.ok) return fail(`its ${field} did not resolve: ${read.message}`);
  const name = typeof read.value === "string" ? read.value : "";
  if (!isName(name)) {
    return fail(
      `its ${field} must be a name, got ${JSON.stringify(read.value)}`,
    );
  }
  if (declared === undefined) return { ok: true, value: name, fixed: false };
  if (declared.includes(name)) return { ok: true, value: name, fixed: true };
  return fail(
    `its ${field} ${name} is not one it declares (${declared.join(", ")})`,
    `${field}-not-declared`,
  );
}

export type Resolved =
  | { readonly ok: true; readonly address: Address; readonly fixed: boolean }
  | { readonly ok: false; readonly error: Failure };

// The address a step spawns to as it starts, and whether the definition
// fixed it: a literal, or a value among those declared. One it did not fix
// is asked of access first.
export function resolveAddress(
  stepId: string,
  child: Child,
  placed: Placed,
  ctx: SelectorContext,
): Resolved {
  const ref = isHeld(child)
    ? ({ ok: true, value: child.ref, fixed: true } as const)
    : chosen(stepId, "ref", child.ref, child.refs, ctx);
  if (!ref.ok) return ref;
  const pool =
    placed.pool === undefined
      ? undefined
      : chosen(stepId, "pool", placed.pool, placed.pools, ctx);
  if (pool && !pool.ok) return pool;
  const { hash } = child;
  return {
    ok: true,
    address: {
      ref: ref.value,
      ...(hash === undefined ? {} : { hash }),
      ...(pool === undefined ? {} : { pool: pool.value }),
    },
    fixed: ref.fixed && (pool?.fixed ?? true),
  };
}
