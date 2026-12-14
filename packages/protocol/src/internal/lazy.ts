import type { Type } from "arktype";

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
