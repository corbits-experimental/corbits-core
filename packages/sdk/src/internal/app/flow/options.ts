import type {
  Retry as EngineRetry,
  Step as EngineStep,
} from "../../durable.ts";
import { ms, type Duration } from "../json.ts";
import type { Effect } from "./effect.ts";
import { serving } from "../serving.ts";
import type { Made } from "./made.ts";

export interface Retry {
  readonly attempts: number;
  readonly backoff: Duration;
  /** Codes that alone are tried again. */
  readonly only?: readonly string[];
  /** Codes that never are. */
  readonly unless?: readonly string[];
}
export interface StepOptions {
  /** What the log and `run.gate` know it by, where the name of what it calls does not say enough. */
  readonly name?: string;
  readonly timeout?: Duration;
}

declare const LATER: unique symbol;
/** What a step will have given, in the undo written down as it begins: place it whole, as one argument. */
export interface Later<out T> {
  readonly [LATER]: T;
}
/** A step cut off may have given nothing anybody knows, and its undo is then sent without it. */
interface MakeItOptional {
  readonly "an undo may be sent without this: make the key optional in the tool's input": never;
}
export type With<I> = unknown extends I
  ? I
  : I extends object
    ? {
        [K in keyof I]:
          | I[K]
          | (Record<never, never> extends Pick<I, K>
              ? Later<NonNullable<I[K]>>
              : MakeItOptional);
      }
    : I;
export interface EffectOptions<R> extends StepOptions {
  readonly retry?: Retry;
  /** What takes it back, if the workflow fails or is stopped later. A crash in the middle of it has it done again. */
  readonly undo?: (gave: Later<R>) => Effect<unknown>;
}

const later: object = new Proxy(Object.freeze({}), {
  get: () => {
    throw new TypeError(
      "what a step gives is not known when its undo is written down: place it whole, as one argument",
    );
  },
});

const LOST: EngineRetry = {
  attempts: 3,
  backoffMs: 1000,
  only: ["interrupted"],
};
const lowerRetry = ({ backoff, ...rest }: Retry): EngineRetry => ({
  ...rest,
  backoffMs: ms(backoff),
});

/** An input without the argument that stands for what the step gives, and the name of that one. */
function apart(input: unknown): { given: unknown; as?: string } {
  if (typeof input !== "object" || input === null) return { given: input };
  const entries = Object.entries(input);
  const as = entries.find(([, v]) => v === later)?.[0];
  if (as === undefined) return { given: input };
  return { given: Object.fromEntries(entries.filter(([k]) => k !== as)), as };
}

/** What a step is given and how it is made, in the engine's words. */
export function lowered(
  made: Made,
  options: EffectOptions<never> & { readonly idempotent?: boolean },
  input?: unknown,
): { given: unknown; options: object } {
  const { name, timeout, retry, undo, idempotent } = options;
  const lost = idempotent ? LOST : undefined;
  const again = retry ? lowerRetry(retry) : lost;
  const { given, as } = apart(input);
  const back = undo?.(later as Later<never>);
  if (back) made.use(back);
  if (back?.atRisk !== undefined) {
    serving()?.warn(
      `undo:${back.atRisk}`,
      `${back.atRisk} is used as an undo, and a crash in the middle of one has it done again: see that doing it twice does no harm, and say so with idempotent: true`,
    );
  }
  return {
    given,
    options: {
      ...(name ? { name } : {}),
      ...(timeout ? { timeoutMs: ms(timeout) } : {}),
      ...(again ? { retry: again } : {}),
      ...(idempotent ? { idempotent } : {}),
      ...(back ? { undo: back.raw as EngineStep<unknown> } : {}),
      ...(as === undefined ? {} : { outputAs: as }),
    },
  };
}
