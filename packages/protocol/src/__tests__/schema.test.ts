import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { protocolJsonSchema } from "../../scripts/json-schema.ts";
import * as exported from "../index.ts";
import { Labels, parse } from "../index.ts";

// The JSON Schema file is the protocol's language-neutral form; `bun run schema` writes it, and this fails until it is rewritten.

const FILE = new URL("../../schema/protocol.schema.json", import.meta.url);

test("schema/protocol.schema.json is what `bun run schema` writes [kind.schema.generated]", () => {
  const written: unknown = JSON.parse(readFileSync(FILE, "utf8"));
  expect(written).toEqual(protocolJsonSchema().document);
});

test("`packages/protocol/schema/protocol.schema.json` is every exported schema as JSON Schema, draft 2020-12, each under its export name in `$defs` [kind.schema.file]", () => {
  const written = JSON.parse(readFileSync(FILE, "utf8")) as {
    $schema: string;
    $defs: Record<string, unknown>;
  };
  expect(written.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
  const shapes = Object.entries(exported).filter(
    ([, value]) => typeof value === "function" && "toJsonSchema" in value,
  );
  expect(shapes.length).toBeGreaterThan(50);
  expect(shapes.filter(([name]) => !(name in written.$defs))).toEqual([]);
});

// No shape may fall back; none does.
test("every exported shape emits as JSON Schema without a fallback [kind.schema.exact]", () => {
  expect(protocolJsonSchema().fallbacks).toEqual([]);
});

const labels = (count: number): Record<string, string> =>
  Object.fromEntries(
    Array.from({ length: count }, (_, i) => [`l${String(i)}`, "x"]),
  );

test("Labels takes at most a starter's 16 labels and the node's run.root, and its JSON Schema says so [run.labels.at-most-17]", () => {
  expect(parse(Labels, labels(17)).ok).toBe(true);
  expect(parse(Labels, labels(18)).ok).toBe(false);
  const { $defs } = protocolJsonSchema().document;
  expect($defs["Labels"]).toMatchObject({ maxProperties: 17 });
});

// Every pattern in the file, `patternProperties` keys among them.
function patterns(node: unknown, found: string[] = []): string[] {
  if (typeof node !== "object" || node === null) return found;
  for (const [key, value] of Object.entries(node)) {
    if (key === "pattern" && typeof value === "string") found.push(value);
    if (key === "patternProperties") found.push(...Object.keys(value));
    patterns(value, found);
  }
  return found;
}

// What a pattern uses outside the subset of ECMA-262 that RE2 also reads
//: lookaround, a backreference, a class shorthand or any
// escape but a metacharacter's or `\t \n \v \f \r`.
function unportable(pattern: string): string | undefined {
  for (let i = 0; i < pattern.length; i++) {
    const at = pattern.slice(i, i + 3);
    if (at.startsWith("(?") && at !== "(?:") return at;
    if (pattern[i] !== "\\") continue;
    const escaped = pattern[i + 1] ?? "";
    if (!"^$\\.*+?()[]{}|/-tnvfr".includes(escaped)) return `\\${escaped}`;
    i++;
  }
  return undefined;
}

test("every pattern in the schema file is in the subset of ECMA-262 patterns that RE2 also accepts: no lookaround, no backreference, no `\\d`, `\\s` or `\\w`, and of escapes only `\\t`, `\\n`, `\\v`, `\\f`, `\\r` and a metacharacter's [kind.schema.patterns]", () => {
  const found = patterns(protocolJsonSchema().document).flatMap((pattern) => {
    const construct = unportable(pattern);
    return construct === undefined ? [] : [`${pattern}: ${construct}`];
  });
  expect(found).toEqual([]);
});

// The layout code generators read; `bun run codegen:check` proves it on typify and
// go-jsonschema, which `bun test` does not run.

const document = protocolJsonSchema().document;

// Every schema in the file, its defs and all they nest.
function schemas(node: unknown, found: object[] = []): object[] {
  if (typeof node !== "object" || node === null) return found;
  if (!Array.isArray(node)) found.push(node);
  for (const value of Object.values(node)) schemas(value, found);
  return found;
}

const typeName = (name: string): string =>
  name
    .split(".")
    .map((part) => part[0]!.toUpperCase() + part.slice(1))
    .join("");

test("each def's name, its dots dropped and each part capitalized, is a type name no other def has: `Data.run.started` is `DataRunStarted` [fixture.schema.type-names]", () => {
  const names = Object.keys(document.$defs);
  const segment = /^[A-Za-z][A-Za-z0-9]*$/u;
  expect(
    names.filter((name) => !name.split(".").every((s) => segment.test(s))),
  ).toEqual([]);
  expect(new Set(names.map((name) => typeName(name))).size).toBe(names.length);
});

const ID_TYPES = [
  "RunId",
  "EventId",
  "IntentId",
  "StepId",
  "GateId",
  "SignalId",
  "TimerId",
  "SidecarId",
];

test("an id is spelled once, as the def `Id`, and each id type's def (`RunId`, `EventId`, `IntentId`, `StepId`, `GateId`, `SignalId`, `TimerId`, `SidecarId`) is a `$ref` to it [kind.schema.layout][fixture.schema.id-ref]", () => {
  const id = JSON.stringify(document.$defs["Id"]);
  const spelled = schemas(document.$defs).filter(
    (schema) => JSON.stringify(schema) === id,
  );
  expect(spelled).toHaveLength(1);
  expect(ID_TYPES.map((name) => document.$defs[name])).toEqual(
    ID_TYPES.map(() => ({ $ref: "#/$defs/Id" })),
  );
});

test("every integer constant in the schema says its `type` is `integer` [fixture.schema.integer-const]", () => {
  const untyped = schemas(document.$defs).filter(
    (schema) =>
      Number.isInteger((schema as { const?: unknown }).const) &&
      !("type" in schema),
  );
  expect(untyped).toEqual([]);
});

interface Member {
  properties: {
    kind: { const?: unknown; pattern?: string; not?: { pattern: string } };
    data: { $ref: string };
  };
}

const members = (union: string, part: string): Member[] =>
  (document.$defs[`${union}.${part}`] as unknown as { oneOf: Member[] }).oneOf;

// Each event union is one of a kernel union, a member per constant kind,
// and a module union, a member per class; each member's payload is a def.
test("in the schema file `Event` and `NewEvent` are each `oneOf` `<union>.kernel`, a union tagged by a constant `kind` whose payload is the def `Data.<kind>`, and `<union>.module`, the module wrappers, whose payload is `ModuleData.<class>` [kind.schema.unions][kind.schema.layout]", () => {
  for (const union of ["Event", "NewEvent"]) {
    expect(document.$defs[union]).toEqual({
      oneOf: [
        { $ref: `#/$defs/${union}.kernel` },
        { $ref: `#/$defs/${union}.module` },
      ],
    });
    for (const { properties } of members(union, "kernel")) {
      expect(properties.data.$ref).toBe(
        `#/$defs/Data.${String(properties.kind.const)}`,
      );
    }
    expect(
      members(union, "module").map(({ properties }) => properties.data.$ref),
    ).toEqual(
      ["decision", "input", "intent", "outcome"].map(
        (cls) => `#/$defs/ModuleData.${cls}`,
      ),
    );
  }
});

test.each(["Event", "NewEvent"])(
  "`%s.kernel` has one member per kernel kind, each with a constant `kind`: its constants are the kinds of the `Data.<kind>` defs, none twice [fixture.schema.kernel]",
  (union) => {
    const kinds = members(union, "kernel").map((m) => m.properties.kind.const);
    const defs = Object.keys(document.$defs)
      .filter((name) => name.startsWith("Data."))
      .map((name) => name.slice("Data.".length));
    expect(kinds.toSorted()).toEqual(defs.toSorted());
  },
);

test.each(["Event", "NewEvent"])(
  "`%s.module` has the four module wrappers, each told apart by its kind's `pattern` beside `not: { pattern }`, and no kernel kind is a kind a wrapper takes, so no event is a member of both unions [fixture.schema.module][fixture.schema.one-member]",
  (union) => {
    const wrappers = members(union, "module").map((m) => m.properties.kind);
    expect(wrappers.map((kind) => Object.keys(kind).toSorted())).toEqual(
      Array.from({ length: 4 }, () => ["not", "pattern", "type"]),
    );
    const takes = (kind: string): boolean =>
      wrappers.some(
        ({ pattern = "", not }) =>
          new RegExp(pattern, "u").test(kind) &&
          !new RegExp(not?.pattern ?? "", "u").test(kind),
      );
    expect(takes("mod:thing") && takes("intent.mod:thing")).toBe(true);
    const kernel = members(union, "kernel").map((m) => m.properties.kind.const);
    expect(kernel.filter((kind) => takes(String(kind)))).toEqual([]);
  },
);

test("a message id's pattern in the schema file spells its class out, the whitespace as ECMAScript's `\\s` lists it: it refuses `<`, `>` and exactly the characters `\\s` matches [kind.schema.patterns.classes]", () => {
  const { messageId } = (
    document.$defs["InboundMessage"] as unknown as {
      properties: { messageId: { pattern: string } };
    }
  ).properties;
  const pattern = new RegExp(messageId.pattern, "u");
  const chars = Array.from({ length: 0x1_00_00 }, (_, i) => i)
    .filter((i) => i < 0xd8_00 || i > 0xdf_ff)
    .map((i) => String.fromCodePoint(i));
  expect(chars.filter((c) => !pattern.test(c))).toEqual(
    chars.filter((c) => /[\s<>]/u.test(c)),
  );
});

test("a name a module may not take is, in the schema file, a pattern beside `not: { pattern }` [kind.schema.not-pattern]", () => {
  const ref = document.$defs["ModuleRef"] as unknown as {
    properties: { name: object };
  };
  expect(ref.properties.name).toEqual({
    type: "string",
    pattern: "^[a-z][a-z0-9-]*$",
    not: { pattern: "^(?:intent|outcome|input)$" },
  });
});
