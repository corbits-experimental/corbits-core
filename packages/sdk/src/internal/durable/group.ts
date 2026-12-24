import type { Flowing, Host, Step } from "./step.ts";

export type Waitable<T> = Step<T> | Flowing<T>;
type Running = Iterator<number | void, unknown, void>;

// The branches of a group that have begun and not ended.
class Branches {
  private readonly live = new Map<number, Running>();
  // Those that wait for one step, by that step, and the others.
  private readonly waiting = new Map<number, number>();
  private readonly others = new Set<number>();
  private heard: number;
  private begun = 0;

  constructor(
    private readonly host: Host,
    private readonly all: readonly Waitable<unknown>[],
    private readonly most: number,
  ) {
    this.heard = host.answered.length;
  }

  // Those with something to hear and those that fill the places free, in
  // the order named. A branch that waits for one step is run on only when
  // that has its answer, so a group of many is not gone through at each.
  ready(): number[] {
    const { host, live, all, waiting } = this;
    const ready = new Set(this.others);
    for (; this.heard < host.answered.length; this.heard += 1) {
      const at = waiting.get(host.answered[this.heard]!);
      if (at !== undefined) ready.add(at);
    }
    while (live.size < this.most && this.begun < all.length) {
      live.set(this.begun, all[this.begun]![Symbol.iterator]());
      ready.add(this.begun);
      this.begun += 1;
    }
    return [...ready].toSorted((a, b) => a - b);
  }

  // Runs a branch to its next wait, or gives what it ended with.
  run(at: number): { value: unknown } | undefined {
    const { done, value } = this.live.get(at)!.next();
    this.others.delete(at);
    if (done === true) {
      this.live.delete(at);
      return { value };
    }
    if (typeof value === "number") this.waiting.set(value, at);
    else this.others.add(at);
    return undefined;
  }

  letGo(): void {
    for (const flow of this.live.values()) {
      this.host.closing(() => flow.return?.());
    }
  }
}

// Runs each branch in the order named to its next wait, then fills the
// places freed, round after round until none ends a branch. What is left
// when `done` has enough, or a branch fails, is let go.
export function* together<R>(
  host: Host,
  all: readonly Waitable<unknown>[],
  most: number,
  done: (
    gave: readonly ({ value: unknown } | undefined)[],
    ended: number,
  ) => R | undefined,
): Flowing<R> {
  const { length } = all;
  const gave = Array.from<{ value: unknown } | undefined>({ length });
  const branches = new Branches(host, all, most);
  let ended = 0;
  try {
    for (;;) {
      const before = ended;
      for (const at of branches.ready()) {
        gave[at] = branches.run(at);
        if (gave[at] === undefined) continue;
        ended += 1;
        const enough = done(gave, ended);
        if (enough !== undefined) return enough;
      }
      if (ended === before) yield;
    }
  } finally {
    branches.letGo();
  }
}
