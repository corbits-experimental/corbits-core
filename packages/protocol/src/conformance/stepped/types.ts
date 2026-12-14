import type { Type } from "arktype";
import * as exported from "../../index.ts";
import { PORT_OP_SCHEMAS } from "../../internal/events/port-ops.ts";
import { ANSWER_DEFS } from "../../internal/ports/answers.ts";

// The defs of protocol.schema.json a `$type` expectation may name, by the
// same names: every exported shape, every answer def, and the driven ops'
// `PortOps.<port>.<op>.<value>`. The reference runner checks a value with
// the schema the def is generated from, so it agrees with the file.

const isShape = (value: unknown): value is Type =>
  typeof value === "function" && "allows" in value;

let built: Map<string, Type> | undefined;

function registry(): Map<string, Type> {
  const named = Object.entries(exported as Record<string, unknown>).flatMap(
    ([name, value]): [string, Type][] =>
      isShape(value) ? [[name, value]] : [],
  );
  const ops = Object.entries(PORT_OP_SCHEMAS).flatMap(([port, table]) =>
    Object.entries(
      table as unknown as Record<string, Record<string, Type>>,
    ).flatMap(([op, schema]) =>
      (["issued", "input", "output", "recorded"] as const).flatMap(
        (value): [string, Type][] => {
          const shape = schema[value];
          return shape ? [[`PortOps.${port}.${op}.${value}`, shape]] : [];
        },
      ),
    ),
  );
  const answers = Object.entries(ANSWER_DEFS) as [string, Type][];
  return new Map([...named, ...ops, ...answers]);
}

// Whether `value` is one the def `name` allows; throws for a name that is
// no def, so a mistyped row fails rather than passes.
export function allowsDef(name: string, value: unknown): boolean {
  built ??= registry();
  const shape = built.get(name);
  if (shape === undefined) throw new Error(`$type ${name} names no def`);
  return shape.allows(value);
}
