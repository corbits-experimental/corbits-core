import { extend as extendCore, type Layer as CoreLayer } from "../../lower.ts";
import { offersOf, type AnyDirector } from "../typed.ts";

export interface Layer<A = AnyDirector> extends CoreLayer {
  /** What it was before, for the runs that began on it. */
  readonly previous?: readonly A[];
}

/** Wraps an agent or a workflow in a layer that hears every cause first, and gives one of the same kind. What a run of it gives must stay of the shape that is wrapped. */
export function extend<A extends AnyDirector>(
  inner: A,
  { previous, ...layer }: Layer<A>,
): A {
  const made = extendCore(inner, layer);
  // Of what is wrapped, all that does not say how it decides; its earlier versions were not wrapped in this.
  const {
    decide: _decide,
    hash: _hash,
    previous: _previous,
    replaying: _replaying,
    tools: _tools,
    ...kept
  } = inner;
  const mine = (made.tools ?? []).map((t) => t.name);
  return {
    ...kept,
    ...made,
    ...("name" in inner ? { name: made.ref } : {}),
    offers: [...new Set([...offersOf(inner), ...mine])],
    ...(previous ? { previous } : {}),
  } as unknown as A;
}
