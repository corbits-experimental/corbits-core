import type { Made } from "./made.ts";
import { Step } from "./step.ts";

/** A step with an effect: it can have an undo, and be one. */
export class Effect<out T> extends Step<T> {
  declare private readonly effect: true;
  /** What a crash may have it do twice, where that may do harm. */
  readonly atRisk?: string;

  constructor(
    made: Made,
    name: string,
    raw: Step<T>["raw"],
    {
      reads,
      atRisk,
    }: { reads?: (v: unknown) => unknown; atRisk?: string | undefined } = {},
  ) {
    super(made, name, raw, reads);
    if (atRisk !== undefined) this.atRisk = atRisk;
  }
}
