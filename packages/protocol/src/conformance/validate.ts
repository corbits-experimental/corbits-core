// A JSON Schema 2020-12 validator for the keywords the corpus's schemas use
// (manifest.json names them): enough for a runner in any language to refuse
// a malformed row before it runs it, rather than mis-run it. A keyword it
// does not know is refused when the schemas are loaded, never ignored, so a
// schema cannot quietly mean less here than it says.

type Json = unknown;
type Schema = boolean | Record<string, Json>;

// Loads a schema document by its path, as a `$ref` names it relative to the
// document that holds the `$ref`.
export type SchemaLoader = (path: string) => Schema;

export interface SchemaError {
  readonly at: string;
  readonly why: string;
}

const KNOWN = new Set(
  "$schema $id $defs $comment title description type const enum pattern minLength maxLength minimum maximum exclusiveMinimum exclusiveMaximum items prefixItems minItems maxItems uniqueItems required properties additionalProperties patternProperties propertyNames maxProperties minProperties $ref allOf anyOf oneOf not".split(
    " ",
  ),
);

const isObject = (v: Json): v is Record<string, Json> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const TYPES: Readonly<Record<string, (v: Json) => boolean>> = {
  object: isObject,
  array: Array.isArray,
  string: (v) => typeof v === "string",
  number: (v) => typeof v === "number",
  integer: (v) => Number.isInteger(v),
  boolean: (v) => typeof v === "boolean",
  null: (v) => v === null,
};

const same = (a: Json, b: Json): boolean => canonical(a) === canonical(b);

function canonical(v: Json): string {
  if (Array.isArray(v)) return `[${v.map((one) => canonical(one)).join(",")}]`;
  if (!isObject(v)) return JSON.stringify(v);
  const keys = Object.keys(v).toSorted();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
}

function dirOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash + 1);
}

// `a/b/../c` as `a/c`.
function normal(path: string): string {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === ".." && parts.length > 0 && parts.at(-1) !== "..") parts.pop();
    else if (part === "..") parts.push(part);
    else if (part !== "." && part !== "") parts.push(part);
  }
  return `${path.startsWith("/") ? "/" : ""}${parts.join("/")}`;
}

function pointer(doc: Schema, fragment: string): Schema {
  let at: Json = doc;
  for (const raw of fragment.split("/").slice(1)) {
    const key = raw.replaceAll("~1", "/").replaceAll("~0", "~");
    at = isObject(at) ? at[key] : undefined;
  }
  if (at === undefined) throw new Error(`#${fragment} names nothing`);
  return at as Schema;
}

export class Validator {
  private readonly docs = new Map<string, Schema>();
  constructor(private readonly load: SchemaLoader) {}

  // The ways `value` breaks the schema at `path` (a document, optionally
  // with a `#/...` pointer); none when it is allowed.
  check(path: string, value: Json): SchemaError[] {
    const [file = "", fragment = ""] = path.split("#");
    const errors: SchemaError[] = [];
    this.walk(file, pointer(this.doc(file), fragment), value, "", errors);
    return errors;
  }

  private doc(file: string): Schema {
    const held = this.docs.get(file);
    if (held !== undefined) return held;
    const loaded = this.load(file);
    known(loaded, file);
    this.docs.set(file, loaded);
    return loaded;
  }

  private walk(
    file: string,
    schema: Schema,
    value: Json,
    at: string,
    errors: SchemaError[],
  ): void {
    if (schema === true) return;
    if (schema === false) {
      errors.push({ at, why: "nothing is allowed here" });
      return;
    }
    const fail = (why: string) => errors.push({ at, why });
    const ref = schema["$ref"];
    if (typeof ref === "string") {
      const [target = "", fragment = ""] = ref.split("#");
      const next = target === "" ? file : normal(dirOf(file) + target);
      this.walk(next, pointer(this.doc(next), fragment), value, at, errors);
    }
    typed(schema, value, fail);
    bounded(schema, value, fail);
    const sub = (s: Schema, v: Json, where = at): SchemaError[] => {
      const found: SchemaError[] = [];
      this.walk(file, s, v, where, found);
      return found;
    };
    combined(schema, value, sub, fail, errors);
    if (Array.isArray(value)) listed(schema, value, sub, fail, errors, at);
    if (isObject(value)) keyed(schema, value, sub, fail, errors, at);
  }
}

// Every keyword of every schema in `doc` is one this validator knows.
function known(doc: Json, file: string, at = ""): void {
  if (!isObject(doc)) {
    if (Array.isArray(doc)) doc.forEach((d, i) => known(d, file, `${at}/${i}`));
    return;
  }
  for (const [key, value] of Object.entries(doc)) {
    if (!KNOWN.has(key))
      throw new Error(`${file}#${at}: unknown keyword ${key}`);
    if (["properties", "patternProperties", "$defs"].includes(key)) {
      for (const [name, s] of Object.entries(value as object)) {
        known(s, file, `${at}/${key}/${name}`);
      }
    } else if (!["const", "enum", "required"].includes(key)) {
      known(value, file, `${at}/${key}`);
    }
  }
}

type Fail = (why: string) => void;
type Sub = (s: Schema, v: Json, where?: string) => SchemaError[];

function typed(s: Record<string, Json>, v: Json, fail: Fail): void {
  const types = [s["type"] ?? []].flat() as string[];
  if (types.length > 0 && !types.some((t) => TYPES[t]?.(v))) {
    fail(`is not ${types.join(" or ")}`);
  }
  if ("const" in s && !same(s["const"], v))
    fail(`is not ${canonical(s["const"])}`);
  const choices = s["enum"] as Json[] | undefined;
  if (choices !== undefined && !choices.some((c) => same(c, v))) {
    fail(`is none of ${canonical(choices)}`);
  }
}

function bounded(s: Record<string, Json>, v: Json, fail: Fail): void {
  const n = (key: string) => s[key] as number | undefined;
  if (typeof v === "string") {
    const length = [...v].length;
    const pattern = s["pattern"] as string | undefined;
    if (pattern !== undefined && !new RegExp(pattern, "u").test(v)) {
      fail(`does not match ${pattern}`);
    }
    if (length < (n("minLength") ?? 0)) fail("is too short");
    if (length > (n("maxLength") ?? Infinity)) fail("is too long");
  }
  if (typeof v !== "number") return;
  if (v < (n("minimum") ?? -Infinity)) fail("is below its minimum");
  if (v > (n("maximum") ?? Infinity)) fail("is above its maximum");
  if (v <= (n("exclusiveMinimum") ?? -Infinity)) fail("is not above its bound");
  if (v >= (n("exclusiveMaximum") ?? Infinity)) fail("is not below its bound");
}

function combined(
  s: Record<string, Json>,
  v: Json,
  sub: Sub,
  fail: Fail,
  errors: SchemaError[],
): void {
  for (const one of (s["allOf"] ?? []) as Schema[]) errors.push(...sub(one, v));
  const anyOf = s["anyOf"] as Schema[] | undefined;
  if (anyOf && !anyOf.some((one) => sub(one, v).length === 0)) {
    fail("matches none of anyOf");
  }
  const oneOf = s["oneOf"] as Schema[] | undefined;
  if (oneOf) {
    const n = oneOf.filter((one) => sub(one, v).length === 0).length;
    if (n !== 1) fail(`matches ${String(n)} of oneOf, not one`);
  }
  if ("not" in s && sub(s["not"] as Schema, v).length === 0)
    fail("matches not");
}

function listed(
  s: Record<string, Json>,
  v: Json[],
  sub: Sub,
  fail: Fail,
  errors: SchemaError[],
  at: string,
): void {
  if (v.length < ((s["minItems"] ?? 0) as number)) fail("has too few items");
  if (v.length > ((s["maxItems"] ?? Infinity) as number))
    fail("has too many items");
  if (
    s["uniqueItems"] === true &&
    new Set(v.map((one) => canonical(one))).size !== v.length
  ) {
    fail("repeats an item");
  }
  const prefix = (s["prefixItems"] ?? []) as Schema[];
  const items = (s["items"] ?? true) as Schema;
  v.forEach((item, i) =>
    errors.push(...sub(prefix[i] ?? items, item, `${at}/${i}`)),
  );
}

function keyed(
  s: Record<string, Json>,
  v: Record<string, Json>,
  sub: Sub,
  fail: Fail,
  errors: SchemaError[],
  at: string,
): void {
  const keys = Object.keys(v);
  if (keys.length > ((s["maxProperties"] ?? Infinity) as number))
    fail("has too many keys");
  if (keys.length < ((s["minProperties"] ?? 0) as number))
    fail("has too few keys");
  for (const key of (s["required"] ?? []) as string[]) {
    if (!Object.hasOwn(v, key)) fail(`lacks ${key}`);
  }
  const properties = (s["properties"] ?? {}) as Record<string, Schema>;
  const patterned = Object.entries(
    (s["patternProperties"] ?? {}) as Record<string, Schema>,
  );
  const rest = (s["additionalProperties"] ?? true) as Schema;
  const names = s["propertyNames"] as Schema | undefined;
  for (const [key, item] of Object.entries(v)) {
    const where = `${at}/${key}`;
    if (names !== undefined) errors.push(...sub(names, key, where));
    if (Object.hasOwn(properties, key)) {
      errors.push(...sub(properties[key] as Schema, item, where));
      continue;
    }
    const matched = patterned.filter(([p]) => new RegExp(p, "u").test(key));
    for (const [, one] of matched) errors.push(...sub(one, item, where));
    if (matched.length === 0) errors.push(...sub(rest, item, where));
  }
}
