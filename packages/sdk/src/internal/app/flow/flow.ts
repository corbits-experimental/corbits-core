import type { OpHandle } from "@corbits-experimental/core-protocol";
import type { Tool } from "../tool.ts";
import type { Typed } from "../typed.ts";
import { Effect } from "./effect.ts";
import { allOf, raceOf, type All, type Race } from "./group.ts";
import type { Callable, Ending, InOf, Listed, OutOf } from "./listed.ts";
import { lowered, type EffectOptions, type With } from "./options.ts";
import { Waits } from "./waits.ts";

/** What a workflow does things with. A helper that takes a plain `Flow` may call anything, and is checked as it runs. */
export class Flow<in U = never> extends Waits {
  declare private readonly may: (one: U) => void;

  /** Waits for all, at most `concurrency` at once: a list gives a list, an object an object. `tolerate`: how many may fail, each giving `null`. */
  get all(): All {
    return allOf(this.parts.engine, this.parts.made);
  }

  /** The first to settle; the others are let go. */
  get race(): Race {
    return raceOf(this.parts.engine, this.parts.made);
  }

  /** Calls a tool, or a module's op. */
  call<W extends Callable, R = OutOf<W>>(
    what: W & Listed<U, W>,
    input: With<InOf<W>>,
    options: EffectOptions<NoInfer<R>> = {},
  ): Effect<NoInfer<R>> {
    const { made, engine } = this.parts;
    const one = what as Callable;
    const { name, idempotent } = one;
    this.carried("module" in one ? one.module : one, name);
    const atRisk = idempotent ? undefined : name;
    const { given, options: o } = lowered(
      made,
      { ...options, idempotent } as EffectOptions<never>,
      input,
    );
    if ("module" in one) {
      const op = one as unknown as OpHandle<unknown, unknown>;
      return new Effect(made, name, engine.op(op, given, o), { atRisk });
    }
    const { read: reads } = one as Tool;
    const raw = engine.call(name, given as object, o);
    return new Effect(made, name, raw, { reads, atRisk });
  }

  /** Runs an agent or another workflow and gives what it gave. */
  child<D extends Typed<unknown, unknown>, R = OutOf<D>>(
    child: D & Listed<U, D> & Ending<D>,
    input: With<InOf<D>>,
    options: EffectOptions<NoInfer<R>> = {},
  ): Effect<NoInfer<R>> {
    const { made, engine } = this.parts;
    // The very version this workflow was written with: a run under way keeps its children's too.
    const { ref, hash } = child;
    this.carried(child, ref);
    child.fit?.(input);
    const { given, options: o } = lowered(
      made,
      options as EffectOptions<never>,
      input,
    );
    const raw = engine.child({ ref, hash }, given, o);
    return new Effect(made, ref, raw, {
      reads: (v) => (child.read ? child.read(v) : v),
    });
  }

  private carried(what: unknown, name: string): void {
    const { uses, made, of } = this.parts;
    if (uses.has(what)) return;
    made.wrong(
      "not-in-uses",
      `workflow ${of} uses ${name} and does not say so: add it to uses`,
    );
  }
}
