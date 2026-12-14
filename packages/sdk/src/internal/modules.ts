import {
  isModuleKind,
  jsonSchemaOf,
  type Cause,
  type Director,
  type Module,
  type ModuleCause,
  type ToolDefinition,
  type OpHandle,
} from "@corbits-experimental/core-protocol";
import type { Shown } from "./agent/context.ts";
import { refusal } from "./refusal.ts";
import type { NamedSpawn, Spawn, SpawnTool } from "./agent/spawn-tool.ts";

export type Outcome = Cause & { type: "outcome" };
type ModuleOutcome = ModuleCause & { type: "outcome" };

export function isModuleOutcome(cause: Outcome): cause is ModuleOutcome {
  return isModuleKind(cause.event.kind);
}

// A module's op offered to a model as a tool: its definition,
// whose input schema is the op's, the op the agent calls for it, and how
// its output is shown to the model when not as JSON.
export interface OpTool extends ToolDefinition {
  readonly op: OpHandle<unknown, unknown>;
  readonly result?: (output: unknown) => Shown;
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
  options: {
    readonly name?: string;
    readonly description: string;
    readonly result?: (output: Out) => Shown;
  },
): OpTool;
export function asTool(
  child: Director | NamedSpawn,
  options: SpawnToolOptions,
): SpawnTool;
export function asTool(
  target: OpHandle<unknown, unknown> | Director | NamedSpawn,
  options: SpawnToolOptions | Parameters<typeof opTool>[1],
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
  options: {
    readonly name?: string;
    readonly description: string;
    readonly result?: (output: Out) => Shown;
  },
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

// The modules a director carries for what it uses, each once. Two modules
// of one name are a composition mistake: the log could not tell them apart.
export function modulesOf(id: string, used: readonly Module[]): Module[] {
  const byName = new Map<string, Module>();
  for (const module of used) {
    const known = byName.get(module.name);
    if (known !== undefined && known !== module) {
      throw refusal(
        `${id}: two modules are named ${module.name}; a director carries one module of a name`,
        "module-twice",
      );
    }
    byName.set(module.name, module);
  }
  return [...byName.values()];
}
