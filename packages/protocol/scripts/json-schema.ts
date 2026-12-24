import type { Type } from "arktype";
import * as exported from "../src/index.ts";
import { PORT_OP_SCHEMAS } from "../src/internal/events/port-ops.ts";
import { MODULE_WRAPPERS } from "../src/internal/events/module-events.ts";
import { ANSWER_DEFS } from "../src/internal/ports/answers.ts";
import { jsonSchemaOf, keywordsOf } from "../src/internal/shapes/misc.ts";

// The language-neutral form of every exported shape: one
// JSON Schema document whose `$defs` are keyed by export name, the driven
// ops as `PortOps.<port>.<op>.<value>`. Generated from the arktype
// schemas, so it cannot drift from what the package checks. It is laid out
// for code generators as well as validators: every id is the
// one def `Id`, an event union is a `oneOf` of a kernel union tagged by
// `kind` and a module union, and each kind's payload is a def of its own.

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export interface JsonSchemaDocument {
  $schema: string;
  title: string;
  $defs: Record<string, Json>;
}

// A construct arktype cannot express in JSON Schema, emitted as the nearest
// schema it can.
export interface Fallback {
  def: string;
  code: string;
}

const DIALECT = "https://json-schema.org/draft/2020-12/schema";

function isSchema(value: unknown): value is Type {
  return typeof value === "function" && "toJsonSchema" in value;
}

function shapes(): [string, Type][] {
  const named = Object.entries(exported as Record<string, unknown>).flatMap(
    ([name, value]): [string, Type][] =>
      isSchema(value) ? [[name, value]] : [],
  );
  const ops = Object.entries(PORT_OP_SCHEMAS).flatMap(([port, table]) =>
    Object.entries(table).flatMap(([op, schema]) =>
      (["issued", "input", "output", "recorded"] as const).map(
        (value): [string, Type] => [
          `PortOps.${port}.${op}.${value}`,
          schema[value] as Type,
        ],
      ),
    ),
  );
  const answers = Object.entries(ANSWER_DEFS) as [string, Type][];
  return [...named, ...ops, ...answers];
}

function canonical(node: Json): string {
  if (Array.isArray(node))
    return `[${node.map((n) => canonical(n)).join(",")}]`;
  if (node === null || typeof node !== "object") return JSON.stringify(node);
  const keys = Object.keys(node).toSorted();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(node[k] ?? null)}`).join(",")}}`;
}

// arktype inlines every nested shape, so the same Turn appears in a dozen
// defs. A nested schema equal to exactly one def becomes a $ref to it; one
// equal to several stays inline, so a $ref never names the wrong shape.
function referable(defs: Record<string, Json>): Map<string, string> {
  const byForm = new Map<string, string | null>();
  for (const [name, schema] of Object.entries(defs)) {
    const form = canonical(schema);
    byForm.set(form, byForm.has(form) ? null : name);
  }
  const unique = new Map<string, string>();
  for (const [form, name] of byForm) if (name !== null) unique.set(form, name);
  return unique;
}

// A def whose whole form another def names becomes a $ref to it, as a
// nested schema does: each id's def is a $ref to `Id`.
function withRefs(
  node: Json,
  unique: Map<string, string>,
  self?: string,
): Json {
  if (node === null || typeof node !== "object") return node;
  const name = unique.get(canonical(node));
  if (name !== undefined && name !== self) return { $ref: `#/$defs/${name}` };
  if (Array.isArray(node)) return node.map((n) => withRefs(n, unique));
  return Object.fromEntries(
    Object.entries(node).map(([k, v]) => [k, withRefs(v, unique)]),
  );
}

// `{ const: 1 }` alone leaves a generator to guess a number's type, and it
// guesses a float; the protocol's integer constants say they are integers.
function typedConstants(node: Json): Json {
  if (node === null || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map((n) => typedConstants(n));
  const { const: value } = node;
  const typed =
    Number.isInteger(value) && !("type" in node)
      ? { type: "integer", ...node }
      : node;
  return Object.fromEntries(
    Object.entries(typed).map(([k, v]) => [k, typedConstants(v)]),
  );
}

const ID = "Id";
const EVENT_UNIONS = ["Event", "NewEvent"] as const;

const isRecord = (node: Json | undefined): node is Record<string, Json> =>
  typeof node === "object" && node !== null && !Array.isArray(node);

// The def a member's payload is named by: `Data.<kind>` for a kernel kind,
// `ModuleData.<class>` for a module's wrapper, whose kind is a pattern.
function payloadName(
  kind: Json | undefined,
  classes: Map<string, string>,
): string {
  if (isRecord(kind) && typeof kind["const"] === "string") {
    return `Data.${kind["const"]}`;
  }
  const cls = kind === undefined ? undefined : classes.get(canonical(kind));
  if (cls === undefined) {
    throw new Error(
      `an event member has a kind of no class: ${canonical(kind ?? null)}`,
    );
  }
  return `ModuleData.${cls}`;
}

// A union's member with its payload named, and the payload's def added to
// `defs`. A payload both event unions have is one def, the same in each.
function withPayload(
  member: Json,
  classes: Map<string, string>,
  defs: Record<string, Json>,
): [string, Json] {
  const properties = isRecord(member) ? member["properties"] : undefined;
  if (!isRecord(member) || !isRecord(properties)) {
    throw new Error(`an event member is not an object: ${canonical(member)}`);
  }
  const name = payloadName(properties["kind"], classes);
  const data = properties["data"] ?? null;
  const known = defs[name];
  if (known !== undefined && canonical(known) !== canonical(data)) {
    throw new Error(`${name} differs between the event unions`);
  }
  defs[name] = data;
  const ref = { $ref: `#/$defs/${name}` };
  return [name, { ...member, properties: { ...properties, data: ref } }];
}

// Each event union as generators read it: `oneOf` (no event is a member of
// two), split into `<union>.kernel`, whose members each have a constant
// kind, so a generator makes a tagged enum of it, and `<union>.module`, the
// four wrappers, matched by kind pattern.
function eventDefs(raw: Record<string, Json>): Record<string, Json> {
  const classes = new Map(
    Object.entries(MODULE_WRAPPERS).map(([cls, wrapper]): [string, string] => [
      canonical(jsonSchemaOf(wrapper.kind, { dialect: null }) as Json),
      cls,
    ]),
  );
  const defs: Record<string, Json> = {};
  for (const union of EVENT_UNIONS) {
    const members = raw[union];
    if (!isRecord(members) || !Array.isArray(members["anyOf"])) {
      throw new Error(`${union} is not a union`);
    }
    const all = members["anyOf"]
      .map((member) => withPayload(member, classes, defs))
      .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const part = (prefix: string): Json => ({
      oneOf: all.flatMap(([name, m]) => (name.startsWith(prefix) ? [m] : [])),
    });
    defs[`${union}.kernel`] = part("Data.");
    defs[`${union}.module`] = part("ModuleData.");
    defs[union] = {
      oneOf: [
        { $ref: `#/$defs/${union}.kernel` },
        { $ref: `#/$defs/${union}.module` },
      ],
    };
  }
  return defs;
}

export function protocolJsonSchema(): {
  document: JsonSchemaDocument;
  fallbacks: Fallback[];
} {
  const fallbacks: Fallback[] = [];
  const raw: Record<string, Json> = {};
  for (const [def, schema] of shapes().toSorted(([a], [b]) =>
    a.localeCompare(b),
  )) {
    raw[def] = schema.toJsonSchema({
      dialect: null,
      fallback: (ctx) => {
        const keywords = ctx.code === "predicate" && keywordsOf(ctx.predicate);
        if (keywords) return { ...ctx.base, ...keywords };
        fallbacks.push({ def, code: ctx.code });
        return ctx.base;
      },
    }) as Json;
  }
  raw[ID] = jsonSchemaOf(exported.EventId, { dialect: null }) as Json;
  for (const def of Object.keys(raw)) raw[def] = typedConstants(raw[def]!);
  // Every id type is one pattern, which `referable` would inline in several
  // hundred places, since no one id def may claim it; `Id`, which names no
  // particular id, claims it, and each id def is a $ref to it.
  const unique = referable(raw);
  unique.set(canonical(raw[ID]!), ID);
  const all = { ...raw, ...eventDefs(raw) };
  const $defs = Object.fromEntries(
    Object.keys(all)
      .toSorted((a, b) => a.localeCompare(b))
      .map((def) => [def, withRefs(all[def]!, unique, def)]),
  );
  const document: JsonSchemaDocument = {
    $schema: DIALECT,
    title: `Interchange protocol ${exported.PROTOCOL_VERSION}`,
    $defs,
  };
  return { document, fallbacks };
}
