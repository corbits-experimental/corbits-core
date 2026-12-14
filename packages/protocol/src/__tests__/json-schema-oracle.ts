// Whether a JSON value is one a JSON Schema allows, for the keywords arktype
// emits (`toJsonSchema`): the oracle the schema-agreement test holds every
// shape to, so a shape and the JSON Schema it is published as never
// disagree. A keyword it does not know allows everything. A string's length
// is in code points, as JSON Schema counts it. A `$ref` names one of `defs`,
// the published document's, which lays its unions out as `oneOf`.

type Schema = boolean | object;
type Defs = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const TYPES: Readonly<Record<string, (value: unknown) => boolean>> = {
  object: isObject,
  array: Array.isArray,
  string: (value) => typeof value === "string",
  number: (value) => typeof value === "number",
  integer: Number.isInteger,
  boolean: (value) => typeof value === "boolean",
  null: (value) => value === null,
};

const same = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

function typed(s: Record<string, unknown>, value: unknown): boolean {
  const types = [s["type"] ?? []].flat() as string[];
  if (types.length > 0 && !types.some((t) => TYPES[t]?.(value))) return false;
  if ("const" in s && !same(s["const"], value)) return false;
  const choices = s["enum"] as unknown[] | undefined;
  return choices === undefined || choices.some((c) => same(c, value));
}

function bounded(s: Record<string, unknown>, value: unknown): boolean {
  const at = (key: string) => s[key] as number | undefined;
  if (typeof value === "string") {
    const length = [...value].length;
    const pattern = s["pattern"] as string | undefined;
    if (pattern !== undefined && !new RegExp(pattern, "u").test(value)) {
      return false;
    }
    return (
      length >= (at("minLength") ?? 0) &&
      length <= (at("maxLength") ?? Infinity)
    );
  }
  if (typeof value !== "number") return true;
  return (
    value >= (at("minimum") ?? -Infinity) &&
    value <= (at("maximum") ?? Infinity) &&
    value > (at("exclusiveMinimum") ?? -Infinity) &&
    value < (at("exclusiveMaximum") ?? Infinity)
  );
}

function nested(
  s: Record<string, unknown>,
  value: unknown,
  defs: Defs,
): boolean {
  if (Array.isArray(value)) {
    const fewest = (s["minItems"] ?? 0) as number;
    const most = (s["maxItems"] ?? Infinity) as number;
    if (value.length < fewest || value.length > most) return false;
    const prefix = (s["prefixItems"] ?? []) as Schema[];
    const items = (s["items"] ?? true) as Schema;
    return value.every((item, i) => allowedBy(prefix[i] ?? items, item, defs));
  }
  if (!isObject(value)) return true;
  const most = (s["maxProperties"] ?? Infinity) as number;
  if (Object.keys(value).length > most) return false;
  const required = (s["required"] ?? []) as string[];
  if (!required.every((key) => Object.hasOwn(value, key))) return false;
  const properties = (s["properties"] ?? {}) as Record<string, Schema>;
  const patterned = Object.entries(
    (s["patternProperties"] ?? {}) as Record<string, Schema>,
  );
  const rest = (s["additionalProperties"] ?? true) as Schema;
  return Object.entries(value).every(([key, item]) => {
    if (Object.hasOwn(properties, key))
      return allowedBy(properties[key]!, item, defs);
    const named = patterned.filter(([p]) => new RegExp(p, "u").test(key));
    return named.length > 0
      ? named.every(([, schema]) => allowedBy(schema, item, defs))
      : allowedBy(rest, item, defs);
  });
}

export function allowedBy(
  given: Schema,
  value: unknown,
  defs: Defs = {},
): boolean {
  if (typeof given === "boolean") return given;
  const schema = given as Record<string, unknown>;
  const ref = schema["$ref"] as string | undefined;
  if (ref !== undefined) {
    const def = defs[ref.slice("#/$defs/".length)] as Schema | undefined;
    if (def === undefined) throw new Error(`${ref} names no def`);
    if (!allowedBy(def, value, defs)) return false;
  }
  const anyOf = schema["anyOf"] as Schema[] | undefined;
  if (anyOf !== undefined && !anyOf.some((b) => allowedBy(b, value, defs))) {
    return false;
  }
  const oneOf = schema["oneOf"] as Schema[] | undefined;
  if (
    oneOf !== undefined &&
    oneOf.filter((b) => allowedBy(b, value, defs)).length !== 1
  ) {
    return false;
  }
  const not = schema["not"] as Schema | undefined;
  if (not !== undefined && allowedBy(not, value, defs)) return false;
  return (
    typed(schema, value) &&
    bounded(schema, value) &&
    nested(schema, value, defs)
  );
}
