import type { Director } from "@corbits-experimental/core-protocol";

/** A director that knows what it takes and what it gives. */
export interface Typed<
  In,
  Out,
  N extends string = string,
  Before = unknown,
> extends Director {
  readonly "~types"?: {
    readonly in: In;
    readonly out: Out;
    readonly name: N;
    /** What its earlier versions gave. */
    readonly before: Before;
  };
  /** What a run of it gave, read back from the log; as it stands there without it. */
  read?(output: unknown): Out;
  /** Refuses an input that does not fit, before there is a run. */
  fit?(input: unknown): void;
  /** Its earlier versions, for the runs that began on them; theirs, and those of what they start, count too. */
  readonly previous?: readonly Director[];
  /** The hashes of earlier versions whose runs it goes on with, and asks nobody. */
  readonly takesOver?: readonly string[];
  /** The names of all its tools, those a module or a run answers among them. */
  readonly offers?: readonly string[];
  /** Its tools run where the `isolation` port has them run. */
  readonly isIsolated?: boolean;
  /** Itself with nothing kept between two decisions, as after a crash at each. */
  replaying?(): Director;
}
export type AnyDirector = Typed<unknown, unknown>;

export type OutOf<D> = D extends {
  readonly "~types"?: { readonly out: infer O };
}
  ? O
  : unknown;
export type BeforeOf<D> = D extends {
  readonly "~types"?: { readonly before: infer B };
}
  ? unknown extends B
    ? never
    : B
  : never;

/** Run from its start at every decision, so what does not replay is seen the first time it is run. */
export const replaying = (d: AnyDirector): Director => d.replaying?.() ?? d;

/** The names of the tools a run of it may call. */
export const offersOf = (d: AnyDirector): readonly string[] =>
  d.offers ?? (d.tools ?? []).map((t) => t.name);

/** Refuses a conversation where somebody waits for its end. */
export function ending(where: string, d: Partial<Director>): void {
  if ((d as { open?: unknown }).open !== true) return;
  throw new TypeError(
    `${where}: agent ${d.ref ?? ""} has conversation: true and never ends, so whoever waits for it waits for ever: give an agent without it`,
  );
}

// `roots` and all that `next` leads to from them, the nearest first.
function closed(
  roots: Iterable<AnyDirector>,
  next: (d: AnyDirector) => readonly AnyDirector[],
): Set<AnyDirector> {
  const found = new Set(roots);
  for (const one of found) for (const d of next(one)) found.add(d);
  return found;
}
const earlier = (d: AnyDirector): readonly AnyDirector[] => d.previous ?? [];
const started = (d: AnyDirector): readonly AnyDirector[] => d.directors ?? [];

/** A definition and its earlier versions, and theirs, the newest first. */
export const versionsOf = (d: AnyDirector): AnyDirector[] => [
  ...closed([d], earlier),
];

/** `roots`, their earlier versions, and all that a run of any of them may start, however deep. */
export const reachOf = (roots: Iterable<AnyDirector>): Set<AnyDirector> =>
  closed(roots, (d) => [...earlier(d), ...started(d)]);

/** `roots` and all that they start, their earlier versions left out. */
export const currentOf = (roots: Iterable<AnyDirector>): AnyDirector[] => [
  ...closed(roots, started),
];
