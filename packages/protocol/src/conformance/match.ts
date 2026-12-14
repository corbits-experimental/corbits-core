// The matching rule of the corpus (manifest.json `operators`):
// how a row's expected answer is compared with what an implementation
// answered, the same in every language.
//
// - A refusal matches by its code only, wherever a `refused` key stands;
//   a message is never compared.
// - An object matches key by key. Under `exact` (the file's `matching`) the
//   answer holds no key the row does not; under `subset` it may.
// - A plain list matches exactly, item by item; `$set` and `$subsequence`
//   declare the other two list orders.
// - A one-key object whose key starts with `$` is an operator.
//   `$exact` matches its operand exactly whatever the file's `matching`;
//   `$all` every operand, `$not` none, `$contains` some item of a list;
//   `$text` a string holding each of its parts, where the wording is the
//   implementation's.
// - `{"$": name}` is a symbolic value: the first place it is met binds it
//   to what was answered there, and each later place must equal it.
// - Time is never read here: a row that needs a clock gives it in `given`.

export type Matching = "exact" | "subset";

export interface Mismatch {
  readonly at: string;
  readonly why: string;
  readonly expected: unknown;
  readonly actual: unknown;
}

export interface MatchOptions {
  readonly matching: Matching;
  // Values bound so far, by name; a match binds the names it meets.
  readonly bindings?: Map<string, unknown>;
  // Whether `value` is allowed by the def `name` of protocol.schema.json.
  readonly typeOf?: (name: string, value: unknown) => boolean;
}

// The operators of format 1. A row using any other is refused, so a runner
// never passes a row it cannot read.
export const OPERATORS: readonly string[] = [
  "$",
  "$literal",
  "$absent",
  "$any",
  "$type",
  "$oneOf",
  "$set",
  "$subsequence",
  "$len",
  "$gt",
  "$ne",
  "$exact",
  "$all",
  "$not",
  "$contains",
  "$text",
];

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function operatorOf(v: unknown): [string, unknown] | undefined {
  if (!isObject(v)) return undefined;
  const keys = Object.keys(v);
  const [key] = keys;
  if (keys.length !== 1 || key === undefined || !key.startsWith("$")) {
    return undefined;
  }
  if (!OPERATORS.includes(key)) throw new Error(`unknown operator ${key}`);
  return [key, v[key]];
}

// Equal as JSON values: keys in any order, an undefined key as absent.
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => sameJson(v, b[i]));
  }
  if (!isObject(a) || !isObject(b)) return false;
  const x = present(a);
  const y = present(b);
  return x.length === y.length && x.every((key) => sameJson(a[key], b[key]));
}

const present = (o: Record<string, unknown>): string[] =>
  Object.keys(o).filter((key) => o[key] !== undefined);

// The code a refusal holds: `{code}` or the bare code.
function codeOf(refused: unknown): unknown {
  return isObject(refused) ? refused["code"] : refused;
}

// A refusal answered as the codes it may be matches any one of them.
function refusesAs(want: unknown, got: unknown): boolean {
  const codes = [codeOf(got)].flat();
  return codes.some((one) => sameJson(codeOf(want), one));
}

// The first way `actual` fails `expected`, or undefined when it matches.
export function match(
  expected: unknown,
  actual: unknown,
  options: MatchOptions,
): Mismatch | undefined {
  const state = { ...options, bindings: options.bindings ?? new Map() };
  return walk(expected, actual, "", state);
}

type State = MatchOptions & { readonly bindings: Map<string, unknown> };

function walk(
  e: unknown,
  a: unknown,
  at: string,
  s: State,
): Mismatch | undefined {
  const miss = (why: string) => ({ at, why, expected: e, actual: a });
  const op = operatorOf(e);
  if (op !== undefined) return operator(op, a, at, s, miss);
  if (Array.isArray(e)) {
    if (!Array.isArray(a) || a.length !== e.length) {
      return miss(`is not a list of ${String(e.length)}`);
    }
    for (const [i, item] of e.entries()) {
      const found = walk(item, a[i], `${at}/${String(i)}`, s);
      if (found) return found;
    }
    return undefined;
  }
  if (isObject(e)) return object(e, a, at, s, miss);
  return sameJson(e, a) ? undefined : miss("differs");
}

function object(
  e: Record<string, unknown>,
  a: unknown,
  at: string,
  s: State,
  miss: (why: string) => Mismatch,
): Mismatch | undefined {
  if (!isObject(a)) return miss("is not an object");
  for (const [key, want] of Object.entries(e)) {
    if (key === "refused") {
      if (!refusesAs(want, a[key])) {
        return {
          at: `${at}/refused`,
          why: "refuses otherwise",
          expected: want,
          actual: a[key],
        };
      }
      continue;
    }
    const found = walk(want, a[key], `${at}/${key}`, s);
    if (found) return found;
  }
  if (s.matching === "exact") {
    const extra = present(a).find((key) => !Object.hasOwn(e, key));
    if (extra !== undefined)
      return miss(`holds ${extra}, which the row does not`);
  }
  return undefined;
}

function operator(
  [name, arg]: [string, unknown],
  a: unknown,
  at: string,
  s: State,
  miss: (why: string) => Mismatch,
): Mismatch | undefined {
  const ok = (holds: boolean, why: string) => (holds ? undefined : miss(why));
  if (COMPOSED.has(name)) return composed([name, arg], a, at, s, miss);
  switch (name) {
    case "$":
      return bound(String(arg), a, s, miss);
    case "$literal":
      return ok(sameJson(arg, a), "differs");
    case "$absent":
      return ok(a === undefined || a === null, "is present");
    case "$any":
      return ok(a !== undefined, "is absent");
    case "$type":
      return ok(s.typeOf?.(String(arg), a) ?? false, `is not a ${String(arg)}`);
    case "$len":
      return ok(lengthOf(a) === arg, `is not of length ${String(arg)}`);
    case "$gt":
      return ok(
        typeof a === "number" && a > Number(resolved(arg, s)),
        "is not greater",
      );
    case "$ne":
      return ok(!sameJson(a, resolved(arg, s)), "equals what it must not");
    case "$oneOf":
      return oneOf(arg as unknown[], a, at, s, miss);
    case "$text":
      return ok(
        typeof a === "string" && (arg as string[]).every((p) => a.includes(p)),
        "lacks that text",
      );
    case "$set":
      return ok(
        Array.isArray(a) && permuted(arg as unknown[], a, at, s),
        "is not that set",
      );
    default:
      return ok(
        Array.isArray(a) && ordered(arg as unknown[], a, at, s),
        "lacks that subsequence",
      );
  }
}

// The operators made of other expectations.
const COMPOSED = new Set(["$exact", "$all", "$not", "$contains"]);

function composed(
  [name, arg]: [string, unknown],
  a: unknown,
  at: string,
  s: State,
  miss: (why: string) => Mismatch,
): Mismatch | undefined {
  if (name === "$exact") return walk(arg, a, at, { ...s, matching: "exact" });
  if (name === "$all") {
    return (arg as unknown[]).map((each) => walk(each, a, at, s)).find(Boolean);
  }
  const trial = { ...s, bindings: new Map(s.bindings) };
  if (name === "$not")
    return fits(arg, a, at, trial) ? miss("matches") : undefined;
  const holds = Array.isArray(a) && a.some((item) => fits(arg, item, at, s));
  return holds ? undefined : miss("holds no such item");
}

function bound(
  name: string,
  a: unknown,
  s: State,
  miss: (why: string) => Mismatch,
): Mismatch | undefined {
  const held = s.bindings.has(name);
  if (!held) s.bindings.set(name, a);
  return held && !sameJson(s.bindings.get(name), a)
    ? miss(`is not ${name}`)
    : undefined;
}

function resolved(arg: unknown, s: State): unknown {
  const op = operatorOf(arg);
  if (op?.[0] === "$literal") return op[1];
  return op?.[0] === "$" ? s.bindings.get(String(op[1])) : arg;
}

function lengthOf(a: unknown): number | undefined {
  return Array.isArray(a) || typeof a === "string" ? a.length : undefined;
}

// Tries `e` against `a` on a copy of the bindings, keeping them if it fits.
function fits(e: unknown, a: unknown, at: string, s: State): boolean {
  const trial = new Map(s.bindings);
  if (walk(e, a, at, { ...s, bindings: trial })) return false;
  for (const [k, v] of trial) s.bindings.set(k, v);
  return true;
}

function oneOf(
  alts: unknown[],
  a: unknown,
  at: string,
  s: State,
  miss: (why: string) => Mismatch,
) {
  return alts.some((alt) => fits(alt, a, at, s))
    ? undefined
    : miss("is none of $oneOf");
}

function permuted(e: unknown[], a: unknown[], at: string, s: State): boolean {
  if (e.length !== a.length) return false;
  const free = a.map((_, i) => i);
  return e.every((want) => {
    const i = free.findIndex((j) => fits(want, a[j], at, s));
    if (i < 0) return false;
    free.splice(i, 1);
    return true;
  });
}

function ordered(e: unknown[], a: unknown[], at: string, s: State): boolean {
  let from = 0;
  return e.every((want) => {
    while (from < a.length && !fits(want, a[from], at, s)) from += 1;
    from += 1;
    return from <= a.length;
  });
}
