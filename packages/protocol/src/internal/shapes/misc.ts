import { type, type Type } from "arktype";

// A UTC instant as `Date.prototype.toISOString` writes it (fractional
// seconds optional): one spelling, so every node and language orders and
// parses timestamps the same way and none depends on a local zone.
export const IsoTime = type(
  /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?Z$/u,
);
export type IsoTime = typeof IsoTime.infer;

// `retryAfterMs` is the wait the producer asks for before a retry, such as
// a provider's rate-limit hint: at most a day, so a retry it asks for can
// always be scheduled. `rule` is the id of the transition rule a refusal
// broke, so a log names it as data and not only in prose.
export const Failure = type({
  "+": "reject",
  message: "string",
  "code?": "string",
  "rule?": "string",
  "retryable?": "boolean",
  "retryAfterMs?": "0 <= number <= 86400000",
});
export type Failure = typeof Failure.infer;

// A node procedure's refusal: `{ ok: false, error }` with exactly `code` and
// `message`.
export function refuse(
  code: string,
  message: string,
): { ok: false; error: Failure } {
  return { ok: false, error: { code, message } };
}

export const GrantRef = type({ "+": "reject", grantId: "string" });
export type GrantRef = typeof GrantRef.infer;

// Who or what a run is for, in its starter's words: at
// most 16 flat string pairs, each name 1 to 64 letters, digits, `.`, `_` or
// `-`, each value 1 to 256 characters (code points, as JSON Schema counts
// them). Beside them the node's own, `run.root`, which a starter may not
// name and which counts toward no limit.
export const MAX_LABELS = 16;

// The label prefix only the node writes, and the label it stamps on every
// run a caller starts: that run's id, which every child and every fork of
// the tree inherits, so one listing names a whole lineage.
export const NODE_LABELS = "run.";
export const ROOT_LABEL = `${NODE_LABELS}root`;

type Context = { mustBe(description: string): false };

// The JSON Schema keywords a predicate stands for (`keywordsOf`): each
// predicate below checks what arktype has no constraint for, or what its
// own constraint would publish as a pattern outside the portable subset
//, and is emitted as these keywords instead.
const KEYWORDS = new Map<unknown, Readonly<Record<string, unknown>>>();

function standsFor<P>(predicate: P, keywords: Record<string, unknown>): P {
  KEYWORDS.set(predicate, keywords);
  return predicate;
}

// JSON Schema's `maxProperties`: a starter's labels and `run.root`.
const fewLabels = standsFor(
  (labels: object, ctx: Context): boolean =>
    Object.keys(labels).length <= MAX_LABELS + 1 ||
    ctx.mustBe(`at most ${String(MAX_LABELS + 1)} labels`),
  { maxProperties: MAX_LABELS + 1 },
);

// A string of `min` to `max` characters, counted in code points as JSON
// Schema's `minLength` and `maxLength` count them, the keywords it is
// published as: a counting pattern would count in each regex engine's own
// units.
export function codePoints(min: number, max: number): Type<string> {
  const description = `${String(min)} to ${String(max)} characters`;
  const fits = (value: string, ctx: Context): boolean => {
    let length = 0;
    for (const _ of value) if (++length > max) break;
    return (length >= min && length <= max) || ctx.mustBe(description);
  };
  return type("string").narrow(
    standsFor(fits, { minLength: min, maxLength: max }),
  );
}

// An integer from `min` to 2^53 − 1, the largest every language's double
// holds exactly, so every reader of the log reads the same value
//.
export function safeInteger(min: 0 | 1): Type<number> {
  return type("number.integer").atLeast(min).atMost(Number.MAX_SAFE_INTEGER);
}

// A string `pattern` matches and `reserved` does not, published as the
// pattern beside `not: { pattern: reserved }`: the exclusion a lookahead
// would say, in the portable subset.
export function excluding(
  pattern: RegExp,
  reserved: RegExp,
  description: string,
): Type<string> {
  const allowed = (value: string, ctx: Context): boolean =>
    !reserved.test(value) || ctx.mustBe(description);
  return type(pattern).narrow(
    standsFor(allowed, { not: { pattern: reserved.source } }),
  ) as Type<string>;
}

// A string `source` matches, published as that very source: a regex's own
// `source` escapes a line terminator as `\u2028`, which RE2 does not read,
// where the source given holds the character itself.
export function matching(source: string, description: string): Type<string> {
  const regex = new RegExp(source, "u");
  const matches = (value: string, ctx: Context): boolean =>
    regex.test(value) || ctx.mustBe(description);
  return type("string").narrow(standsFor(matches, { pattern: source }));
}

// Who asked, answered, sent or cancelled, as the node authenticated them: a
// principal id of 1 to 256 characters, as a label's value is, opaque to Core;
// an id, never a key.
export const PrincipalId = codePoints(1, 256);

export const Labels = objectOnly(
  type({
    "+": "reject",
    "[/^[A-Za-z0-9._-]{1,64}$/]": codePoints(1, 256),
  }).narrow(fewLabels),
);
export type Labels = typeof Labels.infer;

// Whether a run with `labels` carries every pair of `wanted`: how a store
// filters a listing and a node a scoped caller's runs.
export function hasLabels(
  labels: Readonly<Record<string, string>> | undefined,
  wanted: Readonly<Record<string, string>> | undefined,
): boolean {
  return Object.entries(wanted ?? {}).every(
    ([name, value]) => labels?.[name] === value,
  );
}

// An isolated process that opens sealed material and is the only holder of
// it. How it is launched (a command, an image) is the
// adapter's to interpret; limits and working directories are adapter
// options, not part of the request.
export const SidecarSpec = objectOnly(
  type({
    "+": "reject",
    "command?": "string[]",
    "image?": "string",
    "env?": objectOnly(type("Record<string, string>")),
  }),
);
export type SidecarSpec = typeof SidecarSpec.infer;

// The schema library counts an array as a record, JSON does not; this keeps
// a structured value an object, which is exactly JSON Schema's
// `type: "object"` (json-schema.ts emits it as that). It names what it
// wants, so a refusal reads as one a person can act on.
export function notAnArray(
  value: object,
  ctx: { mustBe(description: string): false },
): boolean {
  return !Array.isArray(value) || ctx.mustBe("an object, not an array");
}

// A shape of an object, refused for an array as its JSON Schema's
// `type: "object"` refuses one: arktype alone takes an array for an object
// whose keys are all optional.
export function objectOnly<T extends Type>(shape: T): T {
  return (shape as unknown as Type<object>).narrow(notAnArray) as unknown as T;
}

// The JSON Schema keywords a predicate stands for: none beyond `type:
// "object"` for `notAnArray`, those `standsFor` gave the others above;
// undefined for any other, which JSON Schema cannot express.
export function keywordsOf(
  predicate: unknown,
): Readonly<Record<string, unknown>> | undefined {
  return predicate === notAnArray ? {} : KEYWORDS.get(predicate);
}

// An object of any fields.
export const Fields = objectOnly(type("Record<string, unknown>"));

// A shape's JSON Schema, as `toJsonSchema` writes it but with a shape
// `objectOnly` narrowed emitted as the object it is, since `type: "object"`
// already refuses an array. Anything else JSON Schema cannot express
// throws.
export function jsonSchemaOf(
  shape: Type,
  options: { readonly dialect?: null } = {},
): Record<string, unknown> {
  return shape.toJsonSchema({
    ...options,
    fallback: (ctx) => {
      const keywords = ctx.code === "predicate" && keywordsOf(ctx.predicate);
      if (keywords) return { ...ctx.base, ...keywords };
      throw new Error(`its ${ctx.code} has no JSON Schema form`);
    },
  }) as Record<string, unknown>;
}
