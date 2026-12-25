import type { Type } from "arktype";
import { thrownMessage } from "./commands.ts";
import { countsLength } from "../shapes/json-schema-check.ts";
import { jsonSchemaOf } from "../shapes/misc.ts";
import { LOCAL_NAME, ModuleName } from "../shapes/module-names.ts";

type Shapes = Readonly<Record<string, Type>>;

// What `defineModule` is given, as far as checking it goes.
interface AnySpec {
  readonly name: string;
  readonly version?: number;
  readonly reads?: readonly number[];
  readonly events?: Shapes;
  readonly inputs?: Shapes;
  readonly ops?: Readonly<Record<string, { input: Type; output: Type }>>;
}

// Every shape of a spec: the local name, the field that holds it, the shape.
function shapesOf(spec: AnySpec): [string, string, Type][] {
  const rows: [string, string, Type][] = [];
  for (const [k, s] of Object.entries(spec.events ?? {})) {
    rows.push([k, `events.${k}`, s]);
  }
  for (const [k, s] of Object.entries(spec.inputs ?? {})) {
    rows.push([k, `inputs.${k}`, s]);
  }
  for (const [k, op] of Object.entries(spec.ops ?? {})) {
    rows.push(
      [k, `ops.${k}.input`, op.input],
      [k, `ops.${k}.output`, op.output],
    );
  }
  return rows;
}

// Why a shape says something its JSON Schema cannot, or undefined.
function shapeProblem(schema: Type): string | undefined {
  try {
    jsonSchemaOf(schema);
  } catch (error) {
    return `has no JSON Schema: ${thrownMessage(error)}`;
  }
  // A default fills a value in, which a reader with only the schema
  // would not; a length counts UTF-16 units here and code points there.
  if (schema.internal.includesTransform) {
    return "has a default, which its JSON Schema cannot hold";
  }
  return countsLength(schema)
    ? "bounds a string's length in UTF-16 units, which its JSON Schema counts in code points: bound it with codePoints(min, max)"
    : undefined;
}

// Throws, naming the field, on what a module cannot be: a name outside the
// grammar, a version that is not a positive integer, a version it reads that
// is not an older one, two things of one name (their default state would
// share a list), a shape with no JSON Schema.
export function check(spec: AnySpec): void {
  const { name, version = 1, reads = [] } = spec;
  const fail = (problem: string): never => {
    throw new Error(`defineModule ${name}: ${problem}`);
  };
  if (!ModuleName.allows(name)) {
    fail(
      "name must be lowercase letters, digits and -, start with a letter, and not be intent, outcome or input",
    );
  }
  if (!Number.isInteger(version) || version < 1) {
    fail(`version must be a positive integer, got ${String(version)}`);
  }
  const unread = reads.find(
    (v) => !Number.isInteger(v) || v < 1 || v >= version,
  );
  if (unread !== undefined) {
    fail(
      `reads lists the older versions it folds, each a positive integer below ${String(version)}, got ${String(unread)}`,
    );
  }
  const locals = [spec.events, spec.inputs, spec.ops].flatMap((group) =>
    Object.keys(group ?? {}),
  );
  const twice = locals.find((local, i) => locals.indexOf(local) !== i);
  if (twice !== undefined) {
    fail(`${twice} names two of its events, ops and inputs`);
  }
  for (const [local, field, schema] of shapesOf(spec)) {
    if (!LOCAL_NAME.test(local)) fail(`${field}: ${local} is not a name`);
    const problem = shapeProblem(schema);
    if (problem !== undefined) fail(`${field} ${problem}`);
  }
}
