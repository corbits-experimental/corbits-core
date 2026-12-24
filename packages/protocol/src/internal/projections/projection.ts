import type { AnyIntentEvent, Event } from "../events/schema.ts";

// A pure fold of a run's events into a view. `fold` starts
// from `from` (a view already folded to some head) or from `init()`, and
// never changes the view it is given.
export interface Projection<V> {
  init(): V;
  reduce(view: V, event: Event): V;
  fold(events: readonly Event[], from?: V): V;
}

// One view during a fold: `view` as it stands, and `edit()`, the copy a
// reducer changes in place. The copy is made at most once per fold, so a
// fold over n events is linear however large the view grows, and the view
// a caller passed in is never touched.
export class Cell<V, M extends V> {
  #view: V;
  #owned = false;
  readonly #copy: (view: V) => M;

  constructor(view: V, copy: (view: V) => M) {
    this.#view = view;
    this.#copy = copy;
  }

  get view(): V {
    return this.#view;
  }

  edit(): M {
    if (!this.#owned) {
      this.#view = this.#copy(this.#view);
      this.#owned = true;
    }
    return this.#view as M;
  }

  // Replaces the view outright with one this fold built.
  set(view: M): void {
    this.#view = view;
    this.#owned = true;
  }
}

// How one view folds: its empty form, a copy a fold may change, and a step
// that reads `cell.view` and changes only what `cell.edit()` returns. An
// outcome's step is given the intent it answers, which was in flight.
export interface Reducer<V, M extends V = V> {
  init(): V;
  copy(view: V): M;
  step(cell: Cell<V, M>, event: Event, intent?: AnyIntentEvent): void;
}

export type Writable<T> = { -readonly [K in keyof T]: T[K] };

export function shallow<T extends object>(view: T): Writable<T> {
  return { ...view };
}

// A view keyed by ids an author chose. It has no prototype, so a lookup
// reads its own keys alone: `constructor` is an id like any other.
export function keyed<T extends object>(view?: T): Writable<T> {
  return Object.assign(Object.create(null) as Writable<T>, view);
}

export function list<T>(view: readonly T[]): T[] {
  return [...view];
}
