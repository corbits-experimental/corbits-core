import { jsonSchemaOf } from "../shapes/misc.ts";
import type { Module } from "./module.ts";

type Schemas = Readonly<Record<string, object>>;

// A module's shapes as data: the JSON Schema of each of
// its events, of each op's input and output, and of each of its inputs,
// for a reader in any language.
export interface ModuleSchema {
  readonly name: string;
  readonly version: number;
  // The older versions whose events it reads, when it reads any.
  readonly reads?: readonly number[];
  readonly events: Schemas;
  readonly ops: Readonly<Record<string, { input: object; output: object }>>;
  readonly inputs: Schemas;
}

// `record` with each value made another by `fn`, under the same names.
export const each = <T, R>(
  record: Readonly<Record<string, T>>,
  fn: (value: T, name: string) => R,
): Record<string, R> =>
  Object.fromEntries(Object.entries(record).map(([k, v]) => [k, fn(v, k)]));

export function moduleSchema(module: Module): ModuleSchema {
  return {
    name: module.name,
    version: module.version,
    ...(module.reads?.length ? { reads: module.reads } : {}),
    events: each(module.events, ({ schema }) => jsonSchemaOf(schema)),
    ops: each(module.ops, ({ input, output }) => ({
      input: jsonSchemaOf(input),
      output: jsonSchemaOf(output),
    })),
    inputs: each(module.inputs, ({ schema }) => jsonSchemaOf(schema)),
  };
}
