// mulberry32: the same numbers for a seed on every machine.
export function random(seed: number): () => number {
  let state = seed;
  return () => {
    // Kept to 32 bits, as the reference implementation keeps it.
    state = Math.imul(1, state + 0x6d2b79f5);
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

// The choices a generator makes, all from one seed.
export class Dice {
  readonly #next: () => number;

  constructor(seed: number) {
    this.#next = random(seed);
  }

  // A whole number from 0, less than `n`.
  int(n: number): number {
    return Math.floor(this.#next() * n);
  }

  may(chance: number): boolean {
    return this.#next() < chance;
  }

  pick<T>(all: readonly T[]): T {
    return all[this.int(all.length)]!;
  }

  // `value` by that chance, else nothing to spread.
  maybe<T extends object>(chance: number, value: () => T): Partial<T> {
    return this.may(chance) ? value() : {};
  }

  // One to `most` things.
  some<T>(most: number, make: () => T): T[] {
    return Array.from({ length: 1 + this.int(most) }, make);
  }
}
