import type { Duration } from "../json.ts";
import type { Shape } from "../shape.ts";
import type { AnyStep, Whole } from "./ref.ts";

/** How often a step is tried. A plan tries again whatever the code: a step that must not says so with `retryable: false`. */
export interface Tries {
  readonly attempts: number;
  readonly backoff: Duration;
  readonly only?: undefined;
  readonly unless?: undefined;
}
/** How long a step may take, and how often it is tried. */
export interface Limits {
  readonly timeout?: Duration;
  readonly retry?: Tries;
}
/** When a step runs, and what runs once it has failed. */
export interface Placed {
  readonly after?: readonly AnyStep[];
  readonly when?: Whole<boolean>;
  /** The step that goes on in its place once this one has failed for good. */
  readonly onFailure?: string;
  /** The step that cleans up once this one has failed for good; the run still fails. */
  readonly compensate?: string;
}
/** Where a child runs, and by when somebody there has to have begun it. */
export interface Where {
  readonly pool?: string | Whole<string>;
  /** The pools a `pool` that is read may name with nobody asked; without it access is. */
  readonly pools?: readonly string[];
  readonly startWithin?: Duration;
}
export type Timed = Omit<Limits, "retry">;
export type Shaped = { readonly output?: Shape };

/** Names an option that a step of this kind does not take. */
export type Only<O, Allowed> = {
  readonly [
    K in Exclude<keyof O, keyof Allowed>
  ]: "this step takes no such option";
};
