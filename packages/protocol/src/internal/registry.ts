import type { Director } from "./director.ts";
import type { Name } from "./ids.ts";

// A director as a node names it to others: what `pickDirector` reads, and
// what a worker's claim carries of each director it serves.
export interface DirectorId {
  readonly ref: Name;
  readonly hash: string;
}

// Where a run goes: the director it runs and the pool it runs in, as its
// `run.started` names them. Whoever serves the ref and stands in the pool
// takes it; the hash never routes.
export interface DirectorAddress {
  readonly ref: Name;
  readonly pool?: Name;
}

// The rule every node in this repository resolves a run
// by: the director of `ref` at `hash` when one is held, among `directors` or
// `previous`; otherwise the director of `ref` among `directors`, which takes
// the run over (the executor records it). `previous` is never given a run
// that names no hash, nor one whose hash it does not hold.
export function pickDirector<D extends DirectorId>(
  directors: readonly D[],
  previous: readonly D[],
  ref: string,
  hash?: string,
): D | undefined {
  const at = (d: D): boolean => d.ref === ref && d.hash === hash;
  const held =
    hash === undefined
      ? undefined
      : (directors.find((d) => at(d)) ?? previous.find((d) => at(d)));
  return held ?? directors.find((d) => d.ref === ref);
}

// `roots` and every director they hold, however deep: the directors their
// runs may spawn that the holder runs itself. A child named only by its
// address is not held, and is not here.
export function reachable(roots: readonly Director[]): Director[] {
  const found: Director[] = [];
  const queue = [...roots];
  for (let director = queue.shift(); director; director = queue.shift()) {
    const { ref, hash } = director;
    if (found.some((d) => d.ref === ref && d.hash === hash)) continue;
    found.push(director);
    queue.push(...(director.directors ?? []));
  }
  return found;
}

// Resolves a run's ref and hash by `pickDirector` against `directors`,
// `previous` and every director either may spawn. `previous` holds the
// versions a node keeps for the runs in flight under them, several of one
// ref if need be; two different directors under one ref among `directors`
// are a composition mistake, refused when the registry is built rather than
// when some run happens to spawn the wrong one.
export function directorRegistry(
  directors: readonly Director[],
  previous: readonly Director[] = [],
): (ref: string, hash?: string) => Promise<Director | undefined> {
  const current = reachable(directors);
  for (const [i, director] of current.entries()) {
    const seen = current.slice(0, i).find((d) => d.ref === director.ref);
    if (seen !== undefined) {
      throw new Error(
        `two directors share ref ${director.ref}: ${seen.hash} and ${director.hash}`,
      );
    }
  }
  const held = reachable(previous);
  return (ref, hash) => Promise.resolve(pickDirector(current, held, ref, hash));
}
