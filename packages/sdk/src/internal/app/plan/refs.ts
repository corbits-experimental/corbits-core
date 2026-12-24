import type { Selector } from "../../lower.ts";
import type { AnyStep, Maybe, PutOf, Ref, Whole } from "./ref.ts";

const PATH = Symbol("path");
const SELECTOR = Symbol("selector");
const WON = Symbol("won");

/** What reads the output of a racer: it stands only where that racer won. */
export interface Won {
  readonly race: string;
  readonly winner: string;
}
interface Held {
  readonly [PATH]?: string;
  readonly [SELECTOR]?: Selector;
  readonly [WON]?: readonly Won[];
}
const idOf = new WeakMap<object, string>();
/** The id of the step that gives `one`. */
export const stepOf = (one: AnyStep): string => idOf.get(one) ?? "";

const WAYS: ReadonlyMap<symbol, string> = new Map([
  [Symbol.toPrimitive, "write in a text"],
  [Symbol.iterator, "go through"],
]);

/** A reference to `path`; `id`: of the step it is all of. */
export function refTo(
  path: string,
  { won = [], id }: { won?: readonly Won[]; id?: string } = {},
): never {
  const noValue = (how: string) => (): never => {
    throw new TypeError(
      `${path} is a reference in a plan, and has no value to ${how}: place it whole or read a part of it, and put what is worked out of it in a compute`,
    );
  };
  const partOf = (key: string): never =>
    refTo(/^\d+$/u.test(key) ? `${path}[${key}]` : `${path}.${key}`, { won });
  const proxy = new Proxy(Object.create(null) as object, {
    ownKeys: noValue("spread or list"),
    get: (_, key): unknown => {
      if (key === PATH) return path;
      if (key === WON) return won;
      if (typeof key !== "symbol") return partOf(key);
      const way = WAYS.get(key);
      return way === undefined ? undefined : noValue(way);
    },
  });
  if (id !== undefined) idOf.set(proxy, id);
  return proxy as never;
}

/** What is written in a plan, as a stored workflow has it. */
export function lowered(value: unknown): Selector {
  if (typeof value !== "object" || value === null) return { literal: value };
  const { [SELECTOR]: made, [PATH]: path } = value as Held;
  if (made) return made;
  if (path) return { from: path };
  const parts = Object.entries(value).map(
    ([key, one]) => [key, lowered(one)] as const,
  );
  if (parts.every(([, p]) => "literal" in p)) return { literal: value };
  return Array.isArray(value)
    ? { list: parts.map(([, p]) => p) }
    : { object: Object.fromEntries(parts) };
}

/** The racers whose outputs are read in `value`. */
export function wonIn(value: unknown): readonly Won[] {
  if (typeof value !== "object" || value === null) return [];
  const { [PATH]: path, [SELECTOR]: made, [WON]: won = [] } = value as Held;
  return path || made ? won : Object.values(value).flatMap((v) => wonIn(v));
}

/** The steps a selector reads. */
export function readsOf(s: Selector | undefined): string[] {
  if (s === undefined || "literal" in s) return [];
  if ("from" in s) {
    const id = /^steps\.(?<id>[^.[]+)/u.exec(s.from)?.groups?.["id"];
    return id === undefined ? [] : [id];
  }
  const parts = Object.values(s)[0] as readonly Selector[] | object;
  return Object.values(parts).flatMap((one: Selector) => readsOf(one));
}

const made = (s: Selector, of: readonly unknown[]): never =>
  ({ [SELECTOR]: s, [WON]: of.flatMap((one) => wonIn(one)) }) as never;

/** Whether what a step gave is `value`. */
export const is = <T>(what: Whole<T>, value: NoInfer<T>): Whole<boolean> =>
  made({ equals: [lowered(what), { literal: value }] }, [what]);

/** What a step gave, or where it was skipped the other. */
export function or<T, U>(what: Maybe<T>, other: Maybe<U>): Maybe<T | U>;
export function or<T, const U>(what: Maybe<T>, other: U): Whole<T | PutOf<U>>;
export function or(what: unknown, other: unknown): never {
  return made({ firstOf: [lowered(what), lowered(other)] }, [what, other]);
}

/** Objects joined into one, a later key winning. */
export const merged = <A, B>(
  a: Whole<A>,
  b: Whole<B>,
): Whole<Omit<A, keyof B> & B> =>
  made({ merge: [lowered(a), lowered(b)] }, [a, b]);

/** What a step failed of: for the one its `onFailure` or `compensate` names, which is skipped where it did not fail. */
export const failureOf = (
  step: AnyStep,
): Maybe<{ code: string; message: string }> =>
  refTo(`steps.${stepOf(step)}.error`);

interface Ending {
  readonly winner: string;
  readonly output: unknown;
}
/** What the racer `winner` gave: for a step whose `when` is `is(race.winner, winner)`. */
export function gave<U extends Ending, const W extends U["winner"]>(
  race: Whole<U>,
  winner: W,
): Ref<Extract<U, { readonly winner: W }>["output"]> {
  const path = (race as Held)[PATH] ?? "";
  return refTo(`${path}.output`, { won: [{ race: path, winner }] });
}
