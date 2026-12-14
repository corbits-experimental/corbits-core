import type { Type } from "arktype";
import { parse, type Parsed } from "../events/schema.ts";
import { notAnArray } from "./misc.ts";

const exact = new WeakMap<Type, Type>();

// The arktype nodes this reads are internal; the schema-agreement test is
// the guard that an upgrade still emits and checks them alike.
interface ObjectNode {
  readonly domain?: { readonly domain?: string };
  readonly proto?: unknown;
  readonly predicate?: readonly unknown[];
}

interface StringNode {
  readonly domain?: { readonly domain?: string };
  readonly minLength?: { readonly rule: number };
  readonly maxLength?: unknown;
  readonly exactLength?: unknown;
}

// Whether a shape bounds a string's length with arktype's own constraint,
// which counts UTF-16 units where its JSON Schema counts code points: any
// maximum or exact length, a minimum above 1. `codePoints` bounds a length
// with a predicate that counts as JSON Schema does, so it is not one.
export function countsLength(shape: Type): boolean {
  let counts = false;
  shape.internal.transform((kind, inner) => {
    const at = inner as StringNode;
    if (kind === "intersection" && at.domain?.domain === "string") {
      const min = at.minLength?.rule ?? 0;
      counts ||= at.maxLength !== undefined || at.exactLength !== undefined;
      counts ||= min > 1;
    }
    return inner;
  });
  return counts;
}

// `shape` with every object in it refusing an array, as the `type: "object"`
// of its JSON Schema does: the one place arktype and the schema it emits
// disagree (it takes an array for an object with no required key). It is the
// narrow `objectOnly` puts on a kernel shape, put on every object node, so
// `jsonSchemaOf` emits the shape alike.
function exactOf(shape: Type): Type {
  const node = shape.internal;
  const mapped = node.transform((kind, inner) => {
    if (kind !== "intersection") return inner;
    const at = inner as ObjectNode;
    if (at.domain?.domain !== "object" || at.proto !== undefined) return inner;
    const predicate = [...(at.predicate ?? []), notAnArray];
    return { ...inner, predicate } as unknown as typeof inner;
  });
  return (mapped ?? node) as unknown as Type;
}

// A module's value as its shape's JSON Schema checks it,
// so a module's shapes mean the same to a reader with only the schema.
export function parseExact(schema: Type, value: unknown): Parsed<unknown> {
  const shape = exact.get(schema) ?? exactOf(schema);
  exact.set(schema, shape);
  return parse(shape, value);
}
