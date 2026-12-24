import {
  directorRegistry,
  reachable,
  unservedModule,
  type Director,
} from "@corbits-experimental/core-protocol";
import { Failed } from "../app/failed.ts";
import { reachOf } from "../app/typed.ts";
import type { Wired } from "./ports.ts";

// The directors runs may name: those given, every director started, and what
// each reaches through `Director.directors`. A later start of a ref replaces
// the director it named. Which of them a run is of, `Definitions` says.
export function registry({ uses = [], adapters = {} }: Wired): {
  readonly holds: (ref: string) => boolean;
  readonly add: (director: Director) => void;
} {
  let roots = new Map<string, Director>();
  const add = (director: Director): void => {
    // An earlier version too: a run of it may be what comes next.
    const refusal = unservedModule([...reachOf([director])], adapters);
    if (refusal) throw new Failed(refusal);
    const next = new Map(roots).set(director.ref, director);
    // It refuses two that share a ref.
    directorRegistry([...next.values()]);
    roots = next;
  };
  for (const director of uses) add(director);
  return {
    holds: (ref: string): boolean =>
      reachable([...roots.values()]).some((d) => d.ref === ref),
    add,
  };
}
