import type { Step as EngineStep } from "../../durable.ts";
import type { Failed } from "../failed.ts";
import type { Flowing } from "./made.ts";

interface Box {
  readonly kept: unknown[];
  waiting: number;
  asked?: Flowing<unknown> | undefined;
}
/** How one waits for what comes: how the engine is asked for the next, which is its own, and how long it waits. */
export interface Wanted {
  readonly ask: () => EngineStep<unknown>;
  readonly isMine: (v: unknown) => boolean;
  readonly limit: EngineStep<unknown> | undefined;
  readonly late: () => Failed;
}

/** What came for a run and nobody has taken, by its kind. All who wait for one kind share one step of the
 * engine: whoever is run when it settles puts what came in the box, and each takes the first that is its own. */
export class Mail {
  private readonly boxes = new Map<string, Box>();
  /** Something was put in a box that another may be waiting for. */
  isNew = false;

  *take(kind: string, wanted: Wanted): Flowing<unknown> {
    const box = this.boxes.get(kind) ?? { kept: [], waiting: 0 };
    this.boxes.set(kind, box);
    const clock = wanted.limit?.[Symbol.iterator]();
    box.waiting += 1;
    try {
      return yield* this.wait(box, wanted, clock);
    } finally {
      clock?.return(null);
      box.waiting -= 1;
      if (box.waiting === 0) {
        box.asked?.return(null);
        box.asked = undefined;
      }
    }
  }

  private *wait(
    box: Box,
    { ask, isMine, late }: Wanted,
    clock: Flowing<unknown> | undefined,
  ): Flowing<unknown> {
    for (;;) {
      const at = box.kept.findIndex((one) => isMine(one));
      if (at !== -1) return box.kept.splice(at, 1)[0];
      if (clock?.next().done) throw late();
      box.asked ??= ask()[Symbol.iterator]() as Flowing<unknown>;
      const { done, value } = box.asked.next();
      if (done) {
        box.asked = undefined;
        box.kept.push(value);
        this.isNew ||= !isMine(value) && box.waiting > 1;
      } else {
        yield;
      }
    }
  }
}
