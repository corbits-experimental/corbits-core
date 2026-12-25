import { ms } from "../json.ts";
import { pure, type Shape } from "../shape.ts";
import type { Limits, Placed, Where } from "./options.ts";
import { lowered } from "./refs.ts";

/** What a step's options are in the words of a stored workflow. */
export type Lowered = Readonly<Record<string, unknown>>;

export function limitsOf(
  where: string,
  { timeout, retry }: Limits = {},
): { timeoutMs?: number; retry?: { attempts: number; backoffMs: number } } {
  const { only, unless } = (retry ?? {}) as {
    only?: unknown;
    unless?: unknown;
  };
  if (only !== undefined || unless !== undefined) {
    throw new TypeError(
      `${where}: a plan has no retry.only and no retry.unless, since a stored workflow has none: throw new Failed({ .., retryable: false }) in the tool for what must not be tried again`,
    );
  }
  return {
    ...(timeout ? { timeoutMs: ms(timeout) } : {}),
    ...(retry
      ? { retry: { attempts: retry.attempts, backoffMs: ms(retry.backoff) } }
      : {}),
  };
}

export interface AnyRounds {
  while(r: never): boolean;
  carry?(r: never): unknown;
  readonly maxIterations: number;
}
export const roundsOf = (
  where: string,
  { while: goes, carry, maxIterations }: AnyRounds,
): Lowered => ({
  while: pure(`${where}: while`, goes),
  maxIterations,
  ...(carry ? { carry: pure(`${where}: carry`, carry) } : {}),
});

export const takesOf = (
  where: string,
  takes?: (...given: never[]) => unknown,
): Lowered => (takes ? { where: pure(`${where}: where`, takes) } : {});

export const poolOf = ({ pool, pools, startWithin }: Where): Lowered => ({
  ...(pool === undefined
    ? {}
    : { pool: typeof pool === "string" ? pool : lowered(pool) }),
  ...(pools ? { pools } : {}),
  ...(startWithin ? { scheduleToStartMs: ms(startWithin) } : {}),
});

/** All but `after`, which only the plan that holds the other steps can write down. */
export const placedOf = (
  where: string,
  o: Placed & Limits & { readonly output?: Shape },
): Lowered => ({
  ...(o.when ? { when: lowered(o.when) } : {}),
  ...(o.onFailure === undefined ? {} : { onFailure: o.onFailure }),
  ...(o.compensate === undefined ? {} : { compensate: o.compensate }),
  ...(o.output ? { returns: o.output } : {}),
  ...limitsOf(where, o),
});
