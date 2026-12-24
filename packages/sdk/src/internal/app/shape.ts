import { Name } from "@corbits-experimental/core-protocol";
import { Failed } from "./failed.ts";

type Checked<T> =
  | { readonly value: T; readonly issues?: undefined }
  | {
      readonly issues: readonly {
        readonly message: string;
        readonly path?: unknown;
      }[];
    };

/** A shape of a value: an arktype `type(..)`, or any Standard Schema that can write itself as JSON Schema. */
export interface Shape<out T = unknown> {
  readonly "~standard": {
    readonly validate: (value: unknown) => Checked<T> | Promise<Checked<T>>;
    readonly types?: { readonly output: T } | undefined;
    readonly jsonSchema: {
      readonly input: (o: {
        target: "draft-2020-12";
      }) => Record<string, unknown>;
    };
  };
}

/** A JSON Schema of an object, written by hand. */
export interface ObjectSchema {
  readonly type: "object";
  readonly [key: string]: unknown;
}

export const isShape = <T>(input: Shape<T> | ObjectSchema): input is Shape<T> =>
  "~standard" in input;

/** The schema of a tool's input that is no shape, as it stands. */
export function shown(
  name: string,
  schema: ObjectSchema | undefined,
): ObjectSchema {
  if (!schema) return { type: "object" };
  if ((schema as Partial<ObjectSchema>).type === "object") return schema;
  throw new TypeError(
    `tool ${name}: input is a shape, as type({ .. }) gives, or a JSON Schema with type: "object"`,
  );
}

export function check<T>(
  shape: Shape<T>,
  value: unknown,
): { ok: true; value: T } | { ok: false; why: string } {
  const said = shape["~standard"].validate(value);
  if (said instanceof Promise) {
    throw new TypeError("a shape checks at once: this one is async");
  }
  return said.issues
    ? { ok: false, why: said.issues.map((i) => i.message).join("; ") }
    : { ok: true, value: said.value };
}

/** The value where it fits, or a `Failed` of this code that says whose value it is. */
export function fitted<T>(
  shape: Shape<T> | undefined,
  value: unknown,
  { code, what }: { readonly code: string; readonly what: string },
): T {
  if (!shape) return value as T;
  const got = check(shape, value);
  if (got.ok) return got.value;
  throw new Failed({ code, message: `${what}: ${got.why}` });
}

const FENCED = /^\s*```(?:json)?\s(?<inside>[\s\S]*)```\s*$/u;

// What a text holds as JSON, in a fence or bare; undefined where it holds none.
function jsonIn(text: string): unknown {
  try {
    return JSON.parse(FENCED.exec(text)?.groups?.["inside"] ?? text);
  } catch {
    return undefined;
  }
}

/** Reads what a model or a person gave: text that holds JSON is read as the JSON where the shape wants that. */
export function read<T>(shape: Shape<T>, value: unknown, what: string): T {
  const first = check(shape, value);
  if (first.ok) return first.value;
  const held = typeof value === "string" ? jsonIn(value) : undefined;
  return fitted(shape, held === undefined ? value : held, {
    code: "invalid-output",
    what,
  });
}

export function schemaOf(shape: Shape): Record<string, unknown> {
  const { toJsonSchema } = shape as {
    toJsonSchema?: (o: object) => Record<string, unknown>;
  };
  if (toJsonSchema) {
    return toJsonSchema.call(shape, {
      dialect: null,
      fallback: (c: { base: unknown }) => c.base,
    });
  }
  const { $schema: _, ...schema } = shape["~standard"].jsonSchema.input({
    target: "draft-2020-12",
  });
  return schema;
}

export const notAName = (kind: string, name: string): string =>
  `${kind} "${name}": a name is lowercase letters, digits and -, in parts joined by /`;

/** Refuses, where it is written, a name no log could hold. */
export function named<N extends string>(kind: string, name: N): N {
  if (Name.allows(name)) return name;
  throw new TypeError(notAName(kind, name));
}

/** Refuses an async function where a workflow calls one as it decides, and could not wait for it. */
export function pure<F extends (...args: never[]) => unknown>(
  where: string,
  fn: F,
): F {
  if (fn.constructor.name === "AsyncFunction") {
    throw new TypeError(
      `${where} is async, and nothing waits for it: a function here only computes; give what must be waited for to a tool`,
    );
  }
  return fn;
}
