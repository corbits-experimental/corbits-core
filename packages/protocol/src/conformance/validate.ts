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
    const ref = schema["$ref"];
    if (typeof ref === "string") {
      const [target = "", fragment = ""] = ref.split("#");
      const next = target === "" ? file : normal(dirOf(file) + target);
      this.walk(next, pointer(this.doc(next), fragment), value, at, errors);
    }
    const judge: Judge = {
      fail: (why) => void errors.push({ at, why }),
      under: (s, v, key) => {
        this.walk(file, s, v, key === undefined ? at : `${at}/${key}`, errors);
      },
      allows: (s, v) => {
        const found: SchemaError[] = [];
        this.walk(file, s, v, at, found);
        return found.length === 0;
      },
    };
    typed(schema, value, judge);
    if (typeof value === "string") texted(schema, value, judge);
    if (typeof value === "number") limited(schema, value, OF_NUMBERS, judge);
    combined(schema, value, judge);
    if (Array.isArray(value)) listed(schema, value, judge);
    if (isObject(value)) keyed(schema, value, judge);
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

// What a keyword does with the value it is asked of.
interface Judge {
  // The value breaks the schema, and why.
  fail(why: string): void;
  // Each way `value` breaks `schema` is one of this value's, at `key` of it
  // where one is given.
  under(schema: Schema, value: Json, key?: string | number): void;
  // Whether `schema` allows `value`, which breaks nothing by itself.
  allows(schema: Schema, value: Json): boolean;
}

// A keyword that bounds a number (a number itself, a length, a count): when
// `n` breaks its `bound`, and the words for it.
type Limit = readonly [
  keyword: string,
  breaks: (n: number, bound: number) => boolean,
  why: string,
];

const below = (n: number, bound: number): boolean => n < bound;
const above = (n: number, bound: number): boolean => n > bound;

const OF_NUMBERS: readonly Limit[] = [
  ["minimum", below, "is below its minimum"],
  ["maximum", above, "is above its maximum"],
  ["exclusiveMinimum", (n, bound) => n <= bound, "is not above its bound"],
  ["exclusiveMaximum", (n, bound) => n >= bound, "is not below its bound"],
];
const OF_LENGTHS: readonly Limit[] = [
  ["minLength", below, "is too short"],
  ["maxLength", above, "is too long"],
];
const OF_ITEMS: readonly Limit[] = [
  ["minItems", below, "has too few items"],
  ["maxItems", above, "has too many items"],
];
const OF_KEYS: readonly Limit[] = [
  ["maxProperties", above, "has too many keys"],
  ["minProperties", below, "has too few keys"],
];

function limited(
  s: Record<string, Json>,
  n: number,
  limits: readonly Limit[],
  { fail }: Judge,
): void {
  for (const [keyword, breaks, why] of limits) {
    const bound = s[keyword] as number | undefined;
    if (bound !== undefined && breaks(n, bound)) fail(why);
  }
}

function typed(s: Record<string, Json>, v: Json, { fail }: Judge): void {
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

function texted(s: Record<string, Json>, v: string, judge: Judge): void {
  const pattern = s["pattern"] as string | undefined;
  if (pattern !== undefined && !new RegExp(pattern, "u").test(v)) {
    judge.fail(`does not match ${pattern}`);
  }
  limited(s, [...v].length, OF_LENGTHS, judge);
}

function combined(s: Record<string, Json>, v: Json, judge: Judge): void {
  const { fail, under, allows } = judge;
  for (const one of (s["allOf"] ?? []) as Schema[]) under(one, v);
  const anyOf = s["anyOf"] as Schema[] | undefined;
  if (anyOf && !anyOf.some((one) => allows(one, v))) {
    fail("matches none of anyOf");
  }
  const oneOf = s["oneOf"] as Schema[] | undefined;
  if (oneOf) {
    const n = oneOf.filter((one) => allows(one, v)).length;
    if (n !== 1) fail(`matches ${String(n)} of oneOf, not one`);
  }
  if ("not" in s && allows(s["not"] as Schema, v)) fail("matches not");
}

function listed(s: Record<string, Json>, v: Json[], judge: Judge): void {
  limited(s, v.length, OF_ITEMS, judge);
  if (
    s["uniqueItems"] === true &&
    new Set(v.map((one) => canonical(one))).size !== v.length
  ) {
    judge.fail("repeats an item");
  }
  const prefix = (s["prefixItems"] ?? []) as Schema[];
  const items = (s["items"] ?? true) as Schema;
  v.forEach((item, i) => {
    judge.under(prefix[i] ?? items, item, i);
  });
}

function keyed(
  s: Record<string, Json>,
  v: Record<string, Json>,
  judge: Judge,
): void {
  limited(s, Object.keys(v).length, OF_KEYS, judge);
  for (const key of (s["required"] ?? []) as string[]) {
    if (!Object.hasOwn(v, key)) judge.fail(`lacks ${key}`);
  }
  const names = s["propertyNames"] as Schema | undefined;
  const schemasOf = schemasByKey(s);
  for (const [key, item] of Object.entries(v)) {
    if (names !== undefined) judge.under(names, key, key);
    for (const one of schemasOf(key)) judge.under(one, item, key);
  }
}

// The schemas the item of a key is held to: its own under `properties`, else
// every pattern the key matches, else `additionalProperties`.
function schemasByKey(s: Record<string, Json>): (key: string) => Schema[] {
  const properties = (s["properties"] ?? {}) as Record<string, Schema>;
  const patterned = Object.entries(
    (s["patternProperties"] ?? {}) as Record<string, Schema>,
  );
  const rest = (s["additionalProperties"] ?? true) as Schema;
  return (key) => {
    if (Object.hasOwn(properties, key)) return [properties[key] as Schema];
    const matched = patterned.filter(([p]) => new RegExp(p, "u").test(key));
    return matched.length > 0 ? matched.map(([, one]) => one) : [rest];
  };
}
