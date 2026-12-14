// A list a fold only ever appends to, appended in constant time: the states
// folded from one another share one array and each knows how much of it is
// its own, as `IdSet` shares its ids. A fold that departs from a list
// another fold already extended copies the part it shares.
export class AppendList<T> {
  readonly #shared: T[];
  readonly #size: number;
  #items: readonly T[] | undefined;

  private constructor(shared: T[], size: number) {
    this.#shared = shared;
    this.#size = size;
  }

  static empty<T>(): AppendList<T> {
    return new AppendList<T>([], 0);
  }

  with(item: T): AppendList<T> {
    const size = this.#size;
    if (this.#shared.length === size) {
      this.#shared.push(item);
      return new AppendList(this.#shared, size + 1);
    }
    return new AppendList([...this.#shared.slice(0, size), item], size + 1);
  }

  // Its items as an array, made once for this list.
  items(): readonly T[] {
    this.#items ??= this.#shared.slice(0, this.#size);
    return this.#items;
  }
}
