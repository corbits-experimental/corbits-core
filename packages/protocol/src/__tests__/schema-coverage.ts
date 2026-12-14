import { allowedBy } from "./json-schema-oracle.ts";

// Which property positions of the published JSON Schema the fixtures fill,
// and which they fill with a value the position refuses. A position is a
// slot: a property of an object schema, named by the def that holds it and
// its path within that def, so a def used in many places is one set of
// slots.

type Defs = Readonly<Record<string, unknown>>;
type Node = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const CONSTRAINTS = [
  "pattern",
  "enum",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
] as const;

// A slot's schema and whether it narrows its value beyond its JSON type,
// itself or through the defs it names.
export interface Slot {
  readonly schema: Node;
  readonly constrained: boolean;
}

const nameOf = (ref: string): string => ref.slice("#/$defs/".length);

// A `const` slot is not counted: it picks a union's branch (a kind, a type,
// `ok`, the format), and a value naming no branch is the union's refusal,
// which the rows for an unknown kind or format pin.
function constrains(defs: Defs, schema: Node, seen: Set<string>): boolean {
  if ("const" in schema) return false;
  if (CONSTRAINTS.some((key) => key in schema)) return true;
  if (schema["type"] === "integer") return true;
  const ref = schema["$ref"];
  if (typeof ref !== "string" || seen.has(ref)) return false;
  return constrains(defs, defs[nameOf(ref)] as Node, new Set([...seen, ref]));
}

function alternatives(schema: Node): Node[] {
  return [
    ...((schema["anyOf"] ?? []) as Node[]),
    ...((schema["oneOf"] ?? []) as Node[]),
    ...((schema["allOf"] ?? []) as Node[]),
  ];
}

interface At {
  readonly owner: string;
  readonly path: string;
}

// Every slot reachable from def `root`, keyed `<owner>#<path>`. Defs in
// `stop` are left to whoever counts them.
export function slotsOf(
  defs: Defs,
  root: string,
  stop: ReadonlySet<string> = new Set(),
): Map<string, Slot> {
  const slots = new Map<string, Slot>();
  const seen = new Set<string>();
  const visit = (schema: Node, at: At): void => {
    const ref = schema["$ref"];
    if (typeof ref === "string") {
      const name = nameOf(ref);
      if (seen.has(name) || stop.has(name)) return;
      seen.add(name);
      visit(defs[name] as Node, { owner: name, path: "" });
      return;
    }
    for (const alt of alternatives(schema)) visit(alt, at);
    for (const [key, value] of Object.entries(
      (schema["properties"] ?? {}) as Record<string, Node>,
    )) {
      const path = `${at.path}/${key}`;
      const constrained = constrains(defs, value, new Set());
      slots.set(`${at.owner}#${path}`, { schema: value, constrained });
      visit(value, { owner: at.owner, path });
    }
    const items = schema["items"];
    if (isObject(items))
      visit(items, { owner: at.owner, path: `${at.path}/*` });
  };
  visit({ $ref: `#/$defs/${root}` }, { owner: root, path: "" });
  return slots;
}

// The slots `value` fills, walked beside def `root`: a union's branches that
// refuse the value fill nothing, so a slot counts only where a value it
// allows stands. With `refused`, the slots instead whose own schema refuses
// the value there, walked through every branch whose keys the value holds.
export function filledSlots(
  defs: Defs,
  root: string,
  value: unknown,
  refused = false,
): Set<string> {
  const filled = new Set<string>();
  const visit = (schema: Node, at: At, v: unknown): void => {
    const ref = schema["$ref"];
    if (typeof ref === "string") {
      const name = nameOf(ref);
      visit(defs[name] as Node, { owner: name, path: "" }, v);
      return;
    }
    for (const alt of alternatives(schema)) {
      if (refused ? fits(alt, v, defs) : allowedBy(alt, v, defs)) {
        visit(alt, at, v);
      }
    }
    const properties = (schema["properties"] ?? {}) as Record<string, Node>;
    if (isObject(v)) {
      for (const [key, item] of Object.entries(v)) {
        const property = properties[key];
        if (property === undefined) continue;
        const path = `${at.path}/${key}`;
        const allowed = allowedBy(property, item, defs);
        if (allowed !== refused) filled.add(`${at.owner}#${path}`);
        visit(property, { owner: at.owner, path }, item);
      }
    }
    const items = schema["items"];
    if (isObject(items) && Array.isArray(v)) {
      for (const item of v) {
        visit(items, { owner: at.owner, path: `${at.path}/*` }, item);
      }
    }
  };
  visit({ $ref: `#/$defs/${root}` }, { owner: root, path: "" }, value);
  return filled;
}

// Whether a refused value is meant for `alt`: an object whose keys `alt`
// names and whose fixed values (a kind, a type) match, an array whose items
// are each meant for its items, or any other value `alt` allows.
function fits(alt: Node, value: unknown, defs: Defs): boolean {
  const ref = alt["$ref"];
  if (typeof ref === "string") {
    return fits(defs[nameOf(ref)] as Node, value, defs);
  }
  const branches = alternatives(alt);
  if (branches.length > 0) return branches.some((b) => fits(b, value, defs));
  const items = alt["items"];
  if (isObject(items) && Array.isArray(value)) {
    return value.every((item) => fits(items, item, defs));
  }
  const properties = alt["properties"] as Record<string, Node> | undefined;
  if (properties === undefined || !isObject(value)) {
    return allowedBy(alt, value, defs);
  }
  return Object.entries(value).every(([key, item]) => {
    const property = properties[key];
    if (property === undefined) return false;
    return !("const" in property) || allowedBy(property, item, defs);
  });
}
