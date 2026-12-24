import {
  jsonSchemaOf,
  type Director,
  type OpHandle,
  type ToolDefinition,
} from "@corbits-experimental/core-protocol";
import type { Shown } from "./context.ts";
import type { NamedSpawn, Spawn, SpawnTool } from "./spawn-tool.ts";

// A module's op offered to a model as a tool: its definition,
// whose input schema is the op's, the op the agent calls for it, and how
// its output is shown to the model when not as JSON.
export interface OpTool extends ToolDefinition {
  readonly op: OpHandle<unknown, unknown>;
  readonly result?: (output: unknown) => Shown;
}

interface OpToolOptions<Out> {
  readonly name?: string;
  readonly description: string;
  readonly result?: (output: Out) => Shown;
}

// A run offered to a model as a tool: a call
// starts the child at the address its arguments give, once access allows
// it, and answers with the child's end (`wait: true`) or its run id at once.
export type SpawnToolOptions = Omit<Spawn, "child"> & {
  readonly name: string;
  readonly description: string;
};

export function asTool<In, Out>(
  op: OpHandle<In, Out>,
  options: OpToolOptions<Out>,
): OpTool;
export function asTool(
  child: Director | NamedSpawn,
  options: SpawnToolOptions,
): SpawnTool;
export function asTool(
  target: OpHandle<unknown, unknown> | Director | NamedSpawn,
  options: SpawnToolOptions | OpToolOptions<unknown>,
): OpTool | SpawnTool {
  if ("module" in target) return opTool(target, options);
  const { name, description, ...spawn } = options as SpawnToolOptions;
  const inputSchema =
    spawn.input === undefined
      ? { type: "object" }
      : jsonSchemaOf(spawn.input, { dialect: null });
  return { name, description, inputSchema, spawn: { child: target, ...spawn } };
}

function opTool<In, Out>(
  op: OpHandle<In, Out>,
  options: OpToolOptions<Out>,
): OpTool {
  const inputSchema = jsonSchemaOf(op.input, { dialect: null });
  const { result } = options;
  return {
    name: options.name ?? op.name,
    description: options.description,
    inputSchema,
    op: op as unknown as OpHandle<unknown, unknown>,
    // The op's outcome holds an output its schema took: an `Out`.
    ...(result ? { result: result as (output: unknown) => Shown } : {}),
  };
}

export function isOpTool(tool: ToolDefinition): tool is OpTool {
  return "op" in tool && typeof tool.op === "object" && tool.op !== null;
}
