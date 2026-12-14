// The input and intent ids a run has used. A log only grows, so the states
// folded from one another share one list of ids and each knows how much of
// it is its own: adding an id is constant time, however many the run holds,
// and no state is changed by a fold that continues it. A fold that departs
// from a list another fold already extended copies the part it shares.
interface Shared {
  readonly order: string[];
  readonly at: Map<string, number>;
}

export class IdSet {
  readonly #shared: Shared;
  readonly #size: number;

  private constructor(shared: Shared, size: number) {
    this.#shared = shared;
    this.#size = size;
  }

  static empty(): IdSet {
    return new IdSet({ order: [], at: new Map() }, 0);
  }

  has(id: string): boolean {
    const index = this.#shared.at.get(id);
    return index !== undefined && index < this.#size;
  }

  with(id: string): IdSet {
    if (this.has(id)) return this;
    const { order, at } = this.#shared;
    const size = this.#size;
    // The same id at the same place: another fold of the same log got here
    // first (a director's draft, then the executor's batch).
    if (order[size] === id) return new IdSet(this.#shared, size + 1);
    if (order.length === size) {
      order.push(id);
      at.set(id, size);
      return new IdSet(this.#shared, size + 1);
    }
    const kept = order.slice(0, size);
    const forked = { order: kept, at: new Map(kept.map((k, i) => [k, i])) };
    return new IdSet(forked, size).with(id);
  }

  // As a record of ids, the form a state is served and recorded in.
  toJSON(): Record<string, true> {
    const ids = this.#shared.order.slice(0, this.#size);
    return Object.fromEntries(ids.map((id) => [id, true] as const));
  }
}
