import { StepFailed } from "../../durable.ts";
import { Failed } from "../failed.ts";
import type { Flowing, Made } from "./made.ts";

/** One thing a workflow waits for: `yield* step`. */
export class Step<out T> {
  declare private readonly gives: T;
  constructor(
    private readonly made: Made,
    name: string,
    readonly raw: { [Symbol.iterator](): Flowing<unknown> },
    private readonly reads: (v: unknown) => unknown = (v) => v,
  ) {
    made.make(this, name);
  }

  *[Symbol.iterator](): Flowing<T> {
    this.made.use(this);
    this.made.check();
    let gave: unknown;
    try {
      gave = yield* this.raw;
    } catch (error) {
      throw error instanceof StepFailed ? new Failed(error.failure) : error;
    }
    return this.reads(gave) as T;
  }
}
