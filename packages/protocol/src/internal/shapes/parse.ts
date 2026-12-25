import { type, type Type } from "arktype";

// What every parse returns, so no caller handles the schema library's own
// error type.
export type Parsed<T> =
  { ok: true; value: T } | { ok: false; issues: string[] };

// Typed by the schema's own inference.
export function parse<S extends Type>(
  schema: S,
  value: unknown,
): Parsed<S["infer"]> {
  // A schema that transforms nothing answers a value it allows with that
  // value, and `allows` is arktype's compiled check without the bookkeeping
  // that builds messages, several times faster on a large event; only a
  // refusal needs the messages.
  if (!schema.internal.includesTransform && schema.allows(value)) {
    return { ok: true, value: value as S["infer"] };
  }
  const out = schema(value) as S["infer"] | type.errors;
  if (out instanceof type.errors) {
    return { ok: false, issues: out.map((error) => error.message) };
  }
  return { ok: true, value: out };
}

// The deepest any value may nest: arrays and objects
// along one path, the outermost counted. A reader in any language can walk
// a value this deep on its stack.
export const MAX_DEPTH = 64;

// Whether `value` nests deeper than MAX_DEPTH, found without recursion so
// a value however deep is measured, not walked into a stack overflow.
export function nestsTooDeep(value: unknown): boolean {
  const stack: [unknown, number][] = [[value, 1]];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    const [at, depth] = next;
    if (typeof at !== "object" || at === null) continue;
    if (depth > MAX_DEPTH) return true;
    for (const inner of Object.values(at)) stack.push([inner, depth + 1]);
  }
  return false;
}

// A schema built the first time it is called or read. arktype compiles a
// union as it is declared, and the event unions take it over a second, which
// every process that imports the protocol would pay at startup, most of them
// (a sidecar, a CLI, a node that only folds) without ever parsing an event.
// The stand-in forwards everything to the schema, so it is used as one.
export function lazy<S extends Type>(build: () => S): S {
  const schema = once(build);
  // An arrow has no own `prototype`, so the proxy may report the schema's
  // own keys without breaking a proxy invariant.
  const target = (() => null) as unknown as S;
  return new Proxy(target, {
    apply: (_target, _this, args: unknown[]) =>
      Reflect.apply(schema(), undefined, args),
    get: (_target, key) => Reflect.get(schema(), key),
    has: (_target, key) => Reflect.has(schema(), key),
    ownKeys: () => Reflect.ownKeys(schema()),
    getOwnPropertyDescriptor: (_target, key) => {
      const found = Reflect.getOwnPropertyDescriptor(schema(), key);
      return found && { ...found, configurable: true };
    },
    getPrototypeOf: () => Reflect.getPrototypeOf(schema()),
  });
}

// `build`, run on the first call and its value kept for every later one.
export function once<T>(build: () => T): () => T {
  let built: T | undefined;
  return () => (built ??= build());
}
