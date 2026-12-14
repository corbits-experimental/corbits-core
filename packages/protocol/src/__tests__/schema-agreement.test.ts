import { expect, test } from "bun:test";
import type { Type } from "arktype";
import { goldenLogs } from "../conformance/golden.ts";
import * as exported from "../index.ts";
import { protocolJsonSchema } from "../../scripts/json-schema.ts";
import { allowedBy } from "./json-schema-oracle.ts";
import { jsonSchemaOf } from "../internal/shapes/misc.ts";

// Every exported shape gives a JSON value the verdict its published JSON
// Schema gives it: the schema `jsonSchemaOf` emits for it,
// and its def in the published document, laid out for code generators.

const { $defs } = protocolJsonSchema().document;

// Whether the shape, its JSON Schema and its published def agree on `value`.
function agree(name: string, shape: Type, value: unknown): boolean {
  const verdict = shape.allows(value);
  return (
    verdict === allowedBy(schemaOf(shape), value) &&
    verdict === allowedBy({ $ref: `#/$defs/${name}` }, value, $defs)
  );
}

// A shape's schema is the same for every value, and emitting it is the
// slow part of a comparison.
const schemas = new Map<Type, ReturnType<typeof jsonSchemaOf>>();
function schemaOf(shape: Type): ReturnType<typeof jsonSchemaOf> {
  const schema = schemas.get(shape) ?? jsonSchemaOf(shape);
  schemas.set(shape, schema);
  return schema;
}

const isShape = (value: unknown): value is Type =>
  typeof value === "function" && "toJsonSchema" in value;

// The value with each object in it, in turn, replaced by an array, and the
// path of the one replaced.
function arraysForObjects(value: unknown, path = ""): [string, unknown][] {
  if (typeof value !== "object" || value === null) return [];
  const inner = Object.entries(value).flatMap(([key, item]) =>
    arraysForObjects(item, `${path}/${key}`).map(
      ([at, variant]): [string, unknown] => [
        at,
        Array.isArray(value)
          ? value.map((v, i) => (String(i) === key ? variant : v))
          : { ...value, [key]: variant },
      ],
    ),
  );
  return Array.isArray(value) ? inner : [[path, []], ...inner];
}

const generic: unknown[] = [null, 0, 1.5, "", "x", "😀😀", [], {}, [{}]];
const events = Object.values(goldenLogs).flat();

test("each exported shape and its JSON Schema agree on JSON values [kind.schema.same-verdict]", () => {
  const disagreements: string[] = [];
  for (const [name, shape] of Object.entries(exported)) {
    if (!isShape(shape)) continue;
    const corpus: [string, unknown][] = ["Event", "NewEvent"].includes(name)
      ? events.flatMap((event): [string, unknown][] =>
          [["", event] as [string, unknown]]
            .concat(arraysForObjects(event))
            .map(([at, v]) => [`${event.kind}${at}`, v]),
        )
      : generic.map((value) => [JSON.stringify(value), value]);
    for (const [label, value] of corpus) {
      if (!agree(name, shape, value)) disagreements.push(`${name}: ${label}`);
    }
  }
  expect(disagreements).toEqual([]);
});

// Where a shape and its JSON Schema disagree among `cases`.
function disagreeing(cases: readonly [string, unknown][]): string[] {
  return cases.flatMap(([name, value]) => {
    const shape = (exported as Record<string, unknown>)[name] as Type;
    return agree(name, shape, value)
      ? []
      : [`${name}: ${JSON.stringify(value)}`];
  });
}

const names = ["notes", "intent", "outcome", "input", "inputs", "in-put"];
const time = "2026-01-02T03:04:05.678Z";
const ids = ["a@b", "a b", "a\u00A0b", "a\u2028b", "a\uFEFFb", "<a>"];

// The values the patterns rewritten into the portable subset tell apart: a reserved module name, a non-ASCII digit or space, a
// length in code points.
test("the shapes and their JSON Schema agree on names, ids, times and lengths [kind.schema.code-points]", () => {
  const cases: [string, unknown][] = [
    ...names.map((name): [string, unknown] => [
      "ModuleRef",
      { name, version: 1 },
    ]),
    ...ids.map((messageId): [string, unknown] => [
      "InboundMessage",
      { messageId },
    ]),
    ["IsoTime", time],
    ["IsoTime", time.replace("2026", "٢٠٢٦")],
    ...["", "x", "😀".repeat(256), "x".repeat(257)].map(
      (value): [string, unknown] => ["Labels", { team: value }],
    ),
    ...["image/png", "a/b", "٢/٢", "a b/c", "a", `a/${"b".repeat(127)}`].map(
      (mediaType): [string, unknown] => ["MediaType", mediaType],
    ),
  ];
  expect(disagreeing(cases)).toEqual([]);
});

test("the shapes and their JSON Schema agree on module kinds", () => {
  const { causationId: _cause, ...envelope } = events[1]!;
  const caused = { ...envelope, causationId: "c" };
  const result = { ok: true, output: 1 };
  const cases = names.flatMap((module): [string, unknown][] => [
    ["Event", { ...caused, kind: `${module}:noted`, data: { data: 1 } }],
    [
      "Event",
      {
        ...envelope,
        kind: `intent.${module}:op`,
        data: { intentId: "i", input: 1 },
      },
    ],
    [
      "Event",
      {
        ...caused,
        kind: `outcome.${module}:op`,
        data: { intentId: "i", result },
      },
    ],
    [
      "Event",
      {
        ...envelope,
        kind: `input.${module}:in`,
        data: { inputId: `${module}:1`, data: 1 },
      },
    ],
  ]);
  expect(disagreeing(cases)).toEqual([]);
});
