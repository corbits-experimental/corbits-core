import type { OpHandle } from "@corbits-experimental/core-protocol";
import type { Asked, What } from "./format.ts";
import { together, type Waitable } from "./group.ts";
import { Step, type Flowing, type Host, type Options } from "./step.ts";

type Prompted = Extract<What, { readonly prompt: unknown }>["prompt"];
const AGAIN = { idempotent: true } as const;

type Given<W> = W extends Waitable<infer T> ? T : never;

export class Flow {
  constructor(private readonly host: Host) {}

  get runId(): string {
    return this.host.runId;
  }

  step<T>(name: string, asked: Asked, options?: Options): Step<T> {
    return new Step<T>(this.host, name, asked, options);
  }

  call<T = unknown>(tool: string, args: object, options?: Options): Step<T> {
    return this.step(tool, { call: { tool, with: args } }, options);
  }

  // A model's answer is asked for again when the first is lost: asking has no
  // effect but its price.
  prompt(asked: Prompted, options?: Options): Step<string> {
    return this.step("prompt", { prompt: asked }, { ...AGAIN, ...options });
  }

  op<I, O>(op: OpHandle<I, O>, input: I, options?: Options): Step<O> {
    const asked = { module: op.module.name, op: op.name, with: input };
    const again = op.idempotent ? AGAIN : {};
    return this.step(op.name, { op: asked }, { ...again, ...options });
  }

  // Takes back what a step the function no longer waits for did, and waits
  // for that: null where nothing is owed.
  undo<T = unknown>(step: Step<unknown> | string, options?: Options): Step<T> {
    const id = typeof step === "string" ? step : step.id;
    if (id === undefined) throw new TypeError("the step was never begun");
    return this.step(`undoing-${id}`, { undo: { step: id } }, options);
  }

  child<T = unknown>(
    director: { readonly ref: string; readonly hash?: string },
    input: unknown,
    options?: Options,
  ): Step<T> {
    const { ref, hash } = director;
    const pinned = hash === undefined ? {} : { hash };
    const child = { director: ref, ...pinned, with: input };
    return this.step(ref, { child }, options);
  }

  sleep(ms: number): Step<null> {
    return this.step("sleep", { sleep: { ms } });
  }

  now(): Step<string> {
    return this.step("now", { now: {} });
  }

  *all<const W extends readonly Waitable<unknown>[]>(
    all: W,
    most = Infinity,
  ): Flowing<{ -readonly [K in keyof W]: Given<W[K]> }> {
    if (all.length === 0) return [] as never;
    return (yield* together<unknown[]>(this.host, all, most, (gave, ended) =>
      ended === gave.length ? gave.map((one) => one!.value) : undefined,
    )) as never;
  }

  // An object puts whole numbers first whatever order they are written in, so
  // racers named so would not begin in the order named: give those as pairs.
  *race<W extends Readonly<Record<string, Waitable<unknown>>>>(
    racers: W,
  ): Flowing<{ [K in keyof W]: { winner: K; value: Given<W[K]> } }[keyof W]> {
    if (Object.keys(racers).some((name) => /^\d+$/u.test(name))) {
      throw new TypeError("name a racer with a word, not a whole number");
    }
    return (yield* this.raceOf(Object.entries(racers))) as never;
  }

  *raceOf<T>(
    racers: readonly (readonly [name: string, racer: Waitable<T>])[],
  ): Flowing<{ winner: string; value: T }> {
    const all = racers.map(([, racer]) => racer);
    return yield* together(this.host, all, Infinity, (gave) => {
      const at = gave.findIndex((one) => one !== undefined);
      if (at < 0) return;
      return { winner: racers[at]![0], value: gave[at]!.value as T };
    });
  }
}
