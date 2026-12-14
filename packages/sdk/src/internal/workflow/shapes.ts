import {
  paths,
  required,
  splitPath,
  type Segment,
  type Selector,
} from "./selectors.ts";
import type { Shape, Steps, WorkflowStep } from "./steps.ts";

// A path is checked against the shape already declared for the value it
// reads: the workflow's `accepts` for the run's
// input, a step's `returns`, an op's input and output, a receive's input,
// a map's list of its item's, a race's `{ winner, output }`. A value no
// shape declares is not checked.

type Schema = Readonly<Record<string, unknown>>;

// Why no value of the shape has the path, or why one may not.
interface Lack {
  readonly never?: string;
  readonly maybe?: string;
}

// The side of the shape the value is: what fit it (`out`, as a step's
// output is stored) or what was given (`in`, as a run's input is). Only
// its structure: a constraint JSON Schema cannot say is left out, and a
// transform's result, which it cannot say either, is not checked.
const structure = (shape: Shape, side: "in" | "out"): Schema =>
  shape[side].toJsonSchema({
    dialect: null,
    fallback: (ctx) => ctx.base,
  }) as Schema;

function outputOf(step: WorkflowStep): Schema | undefined {
  if ("call" in step) return structure(step.call.output, "out");
  if ("receive" in step) return structure(step.receive.schema, "out");
  if ("map" in step) {
    // A tolerated failure reads null in the list.
    const item = outputOf(step.map) ?? {};
    const tolerates = (step.tolerate ?? 0) > 0;
    const items = tolerates ? { anyOf: [item, { type: "null" }] } : item;
    return { type: "array", items };
  }
  if ("race" in step) {
    // Which racer won, and its output, of a shape no racer declares here.
    const winner = { enum: Object.keys(step.race) };
    const properties = { winner, output: {} };
    return { type: "object", properties, required: ["winner", "output"] };
  }
  const returns = "returns" in step ? step.returns : undefined;
  return returns && structure(returns, "out");
}

function describe(schema: Schema): string {
  const type = schema["type"];
  if (type === "array") return "a list";
  if (type === "null") return "null";
  if (type !== "object") return type ? `a ${String(type)}` : "a fixed value";
  const keys = Object.keys((schema["properties"] as object | undefined) ?? {});
  return keys.length > 0 ? `an object of ${keys.join(", ")}` : "an object";
}

const segmentOf = (at: string, segment: Segment): string =>
  typeof segment === "number" ? `${at}[${segment}]` : `${at}.${segment}`;

// Into a member of `anyOf`: no value has the path when no member does; one
// may lack it when some member does.
function walkUnion(
  members: readonly Schema[],
  segments: readonly Segment[],
  at: string,
): Lack {
  const lacks = members.map((member) => walk(member, segments, at));
  const never = lacks.findIndex((lack) => lack.never !== undefined);
  if (never === -1) return lacks.find((lack) => lack.maybe) ?? {};
  if (lacks.every((lack) => lack.never)) return lacks[never] ?? {};
  const member = members[never] ?? {};
  const [segment = ""] = segments;
  const atTop = walk(member, [segment], at).never !== undefined;
  const deeper = lacks[never]?.never ?? "";
  return {
    maybe: atTop
      ? `${at} may be ${describe(member)}, which has no ${String(segment)}`
      : deeper,
  };
}

function walkList(
  schema: Schema,
  [segment, ...rest]: readonly Segment[],
  at: string,
): Lack {
  if (typeof segment !== "number") {
    return {
      never: `${at} is a list, so it has no ${String(segment)}; read an item with [n]`,
    };
  }
  const fixed = schema["prefixItems"] as Schema[] | undefined;
  const items = schema["items"] as Schema | false | undefined;
  const here = segmentOf(at, segment);
  if (fixed && segment >= fixed.length && items === false) {
    return {
      never: `${at} has ${fixed.length} items, so it has no [${segment}]`,
    };
  }
  const item = fixed?.[segment] ?? (items || {});
  const lack = walk(item, rest, here);
  const least = (schema["minItems"] as number | undefined) ?? 0;
  const optional =
    fixed !== undefined && segment < fixed.length && segment >= least;
  if (!optional || lack.never) return lack;
  return {
    maybe: lack.maybe ?? `${here} is an optional item and may be absent`,
  };
}

function walkObject(
  schema: Schema,
  [segment, ...rest]: readonly Segment[],
  at: string,
): Lack {
  if (typeof segment === "number")
    return { never: `${at} is an object, not a list` };
  const fields = (schema["properties"] ?? {}) as Record<string, Schema>;
  const here = segmentOf(at, String(segment));
  if (!Object.hasOwn(fields, String(segment))) {
    const any = schema["additionalProperties"];
    if (any && typeof any === "object") return walk(any as Schema, rest, here);
    return {
      never: `${at} declares no ${String(segment)}; it is ${describe(schema)}`,
    };
  }
  const lack = walk(fields[String(segment)] ?? {}, rest, here);
  const must = (schema["required"] as string[] | undefined) ?? [];
  if (must.includes(String(segment)) || lack.never) return lack;
  return { maybe: lack.maybe ?? `${here} is optional and may be absent` };
}

function walk(schema: Schema, segments: readonly Segment[], at: string): Lack {
  const [segment] = segments;
  if (segment === undefined) return {};
  const members = schema["anyOf"] as Schema[] | undefined;
  if (members) return walkUnion(members, segments, at);
  const type = schema["type"];
  if (type === "array") return walkList(schema, segments, at);
  if (type === "object") return walkObject(schema, segments, at);
  // A shape that says nothing here (unknown, a transform's result).
  if (type === undefined && !("const" in schema || "enum" in schema)) return {};
  return {
    never: `${at} is ${describe(schema)}, so it has no ${String(segment)}`,
  };
}

interface Declared {
  readonly accepts?: Shape;
  readonly steps: Steps;
}

function lackOf(path: string, spec: Declared): Lack {
  const [root, key, field, ...rest] = splitPath(path) ?? [];
  if (root === "input") {
    const segments = [key, field, ...rest].filter((s) => s !== undefined);
    const schema = spec.accepts && structure(spec.accepts, "in");
    return schema ? walk(schema, segments, "input") : {};
  }
  const step = spec.steps[String(key)];
  const at = `steps.${String(key)}.${String(field)}`;
  const schema =
    step === undefined
      ? undefined
      : field === "output"
        ? outputOf(step)
        : field === "input" && "call" in step
          ? structure(step.call.input, "in")
          : undefined;
  return schema ? walk(schema, rest, at) : {};
}

// The first of a selector's paths that no value of its shape has, or,
// outside `firstOf`, that a value may lack.
export function checkShapes(
  selector: Selector,
  spec: Declared,
): string | undefined {
  const must = new Set(required(selector));
  for (const path of paths(selector)) {
    const { never, maybe } = lackOf(path, spec);
    if (never) return `${path} cannot resolve: ${never}`;
    if (maybe && must.has(path)) {
      return `${path} may not resolve: ${maybe}; read it inside firstOf, with what to read instead`;
    }
  }
  return undefined;
}
