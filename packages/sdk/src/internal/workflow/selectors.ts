// The upstream path-selector language, ported as pure functions. A step's
// input is data, not code, so the wiring between steps can be read off the
// definition and resolved again on every decide with the same result.

import { isRecord } from "../definition/json.ts";

// `object` and `list` assemble a value from several selectors, so a step can
// read many steps' outputs at once, whatever their shape.
export type Selector =
  // `input...` (the run's input) or `steps.<id>.output...`.
  | { readonly from: string }
  | { readonly literal: unknown }
  | { readonly object: Readonly<Record<string, Selector>> }
  | { readonly list: readonly Selector[] }
  // The first operand that has a value: a step that did not run has none.
  | { readonly firstOf: readonly Selector[] }
  // Whether two values are the same JSON: what a `when` compares.
  | { readonly equals: readonly [Selector, Selector] }
  // Its operands' objects spread in order, a later key winning, for keys
  // not known in advance.
  | { readonly merge: readonly Selector[] };

export interface SelectorContext {
  readonly input: unknown;
  readonly steps: Readonly<
    Record<
      string,
      {
        readonly input?: unknown;
        readonly output?: unknown;
        readonly error?: unknown;
      }
    >
  >;
}

export type Resolved =
  { ok: true; value: unknown } | { ok: false; message: string };

export type Segment = string | number;

// `a.b[0].c`: dot-separated keys, each optionally followed by `[n]` indices.
export function splitPath(path: string): Segment[] | undefined {
  const segments: Segment[] = [];
  for (const part of path.split(".")) {
    const match = /^([^[\]]+)((?:\[\d+\])*)$/u.exec(part);
    if (!match?.[1]) return undefined;
    segments.push(match[1]);
    for (const index of (match[2] ?? "").matchAll(/\[(\d+)\]/gu)) {
      segments.push(Number(index[1]));
    }
  }
  return segments;
}

function resolvePath(path: string, ctx: SelectorContext): Resolved {
  const segments = splitPath(path);
  if (!segments) return { ok: false, message: `invalid path ${path}` };
  let cursor: unknown = ctx;
  // Own keys only, so `toString` and friends never resolve.
  for (const segment of segments) {
    const found =
      typeof segment === "number"
        ? Array.isArray(cursor) && segment < cursor.length
        : isRecord(cursor) && Object.hasOwn(cursor, segment);
    if (!found) {
      return { ok: false, message: `no ${String(segment)} in ${path}` };
    }
    cursor = (cursor as Record<string | number, unknown>)[segment];
  }
  return { ok: true, value: cursor };
}

// In order; the first selector that does not resolve says why.
function each(selectors: readonly Selector[], ctx: SelectorContext): Resolved {
  const values: unknown[] = [];
  for (const inner of selectors) {
    const value = evaluate(inner, ctx);
    if (!value.ok) return value;
    values.push(value.value);
  }
  return { ok: true, value: values };
}

// The first operand that resolves to a value; a step that has not run, or
// was skipped, has no output to resolve.
function firstValue(
  selectors: readonly Selector[],
  ctx: SelectorContext,
): Resolved {
  for (const inner of selectors) {
    const value = evaluate(inner, ctx);
    if (value.ok && value.value !== undefined) return value;
  }
  return { ok: false, message: "firstOf: none of its operands has a value" };
}

function describeValue(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "a list";
  return `a ${typeof value}`;
}

function spread(
  selectors: readonly Selector[],
  ctx: SelectorContext,
): Resolved {
  const all = each(selectors, ctx);
  if (!all.ok) return all;
  const values = all.value as unknown[];
  const bad = values.findIndex((value) => !isRecord(value));
  if (bad !== -1) {
    const what = describeValue(values[bad]);
    return {
      ok: false,
      message: `merge: operand ${bad + 1} is ${what}, not an object`,
    };
  }
  // Entries, not assign, so a `__proto__` key is data, not a prototype.
  const merged = Object.fromEntries(
    values.flatMap((value) => Object.entries(value as object)),
  );
  return { ok: true, value: merged };
}

function sameJson(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, i) => sameJson(item, b[i]))
    );
  }
  if (!isRecord(a) || !isRecord(b)) return a === b;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && sameJson(a[key], b[key]))
  );
}

export function evaluate(selector: Selector, ctx: SelectorContext): Resolved {
  if ("literal" in selector) return { ok: true, value: selector.literal };
  if ("from" in selector) return resolvePath(selector.from, ctx);
  if ("list" in selector) return each(selector.list, ctx);
  if ("firstOf" in selector) return firstValue(selector.firstOf, ctx);
  if ("merge" in selector) return spread(selector.merge, ctx);
  if ("equals" in selector) {
    const both = each(selector.equals, ctx);
    if (!both.ok) return both;
    const [a, b] = both.value as unknown[];
    return { ok: true, value: sameJson(a, b) };
  }
  // In key order, as the definition hash sorts them, so the value's keys
  // and the first that does not resolve never follow the order written.
  const keys = Object.keys(selector.object).toSorted();
  const all = each(nested(selector), ctx);
  if (!all.ok) return all;
  const values = all.value as unknown[];
  return {
    ok: true,
    value: Object.fromEntries(keys.map((key, i) => [key, values[i]])),
  };
}

// The JSON text of what a selector reads, or undefined where it reads nothing.
// An `object`'s keys are written in the order `evaluate` takes them, which a
// JavaScript object cannot hold: it puts "9" before "10", and both first.
function textOf(selector: Selector, ctx: SelectorContext): string | undefined {
  if ("object" in selector) {
    const fields = Object.keys(selector.object)
      .toSorted()
      .flatMap((key) => {
        const text = textOf(selector.object[key]!, ctx);
        return text === undefined ? [] : [`${JSON.stringify(key)}:${text}`];
      });
    return `{${fields.join(",")}}`;
  }
  if ("list" in selector) {
    const items = selector.list.map((one) => textOf(one, ctx) ?? "null");
    return `[${items.join(",")}]`;
  }
  if ("firstOf" in selector) {
    const first = selector.firstOf.find((one) => {
      const read = evaluate(one, ctx);
      return read.ok && read.value !== undefined;
    });
    return first && textOf(first, ctx);
  }
  const read = evaluate(selector, ctx);
  return read.ok ? JSON.stringify(read.value) : undefined;
}

// The ref to what a selector that resolves reads.
export const refOf = (
  selector: Selector,
  ctx: SelectorContext,
): { ref: string } => ({ ref: `json:${textOf(selector, ctx) ?? "null"}` });

export function nested(selector: Selector): readonly Selector[] {
  if ("object" in selector) {
    const { object } = selector;
    return Object.keys(object)
      .toSorted()
      .map((key) => object[key]!);
  }
  if ("list" in selector) return selector.list;
  if ("firstOf" in selector) return selector.firstOf;
  if ("equals" in selector) return selector.equals;
  if ("merge" in selector) return selector.merge;
  return [];
}

// Every path a selector reads, nested ones included, for definition-time
// checks.
export function paths(selector: Selector): string[] {
  if ("from" in selector) return [selector.from];
  return nested(selector).flatMap((part) => paths(part));
}

// The paths a selector reads outside any `firstOf`: those that must resolve.
export function required(selector: Selector): string[] {
  if ("from" in selector) return [selector.from];
  if ("firstOf" in selector) return [];
  return nested(selector).flatMap((part) => required(part));
}

// The paths a selector reads that have no value, `has` saying which
// fields of which steps have one; a `firstOf` has one when one of its
// operands has. The run's input and a literal always have one.
export function lacking(
  selector: Selector,
  has: (id: string, field: unknown) => boolean,
): string[] {
  if ("from" in selector) {
    const [id, field] = stepField(selector.from) ?? [];
    return id === undefined || has(id, field) ? [] : [selector.from];
  }
  const parts = nested(selector).map((part) => lacking(part, has));
  if ("firstOf" in selector && parts.some((p) => p.length === 0)) return [];
  return parts.flat();
}

// The step a path reads and the field of it, if it reads a step.
export function stepField(
  path: string,
): [id: string, field: unknown] | undefined {
  const [root, key, field] = splitPath(path) ?? [];
  return root === "steps" ? [String(key), field] : undefined;
}

// The path and the literal an `equals` compares, if it compares a path with
// a literal.
export function comparison(
  selector: Selector,
): [path: string, value: unknown] | undefined {
  if (!("equals" in selector)) return undefined;
  const [a, b] = selector.equals;
  const [path, lit] = "literal" in a ? [b, a] : [a, b];
  return "from" in path && "literal" in lit
    ? [path.from, lit.literal]
    : undefined;
}

export const from = (path: string): Selector => ({ from: path });

export const literal = (value: unknown): Selector => ({ literal: value });

export const object = (
  fields: Readonly<Record<string, Selector>>,
): Selector => ({ object: fields });

export const list = (items: readonly Selector[]): Selector => ({ list: items });

export const firstOf = (...operands: Selector[]): Selector => ({
  firstOf: operands,
});

export const equals = (a: Selector, b: Selector): Selector => ({
  equals: [a, b],
});

export const merge = (...operands: Selector[]): Selector => ({
  merge: operands,
});
