import {
  defineModule,
  OutboundMessage,
  SendReceipt,
  type Director,
  type Module,
} from "@corbits-experimental/core-protocol";
import { defineAgent } from "../agent/define.ts";
import type { AgentSpec } from "../agent/spec.ts";
import { asTool } from "../agent/as-tool.ts";

// An agent as plain data (schemas/agent-description.schema.json): what a
// row in any language gives the agent it decides with. It is AgentSpec with
// every function a named stub, every module a description over the
// protocol's shapes by name, and a held child director an agent description
// itself. It is a test description, not a stored agent format.

type Json = Readonly<Record<string, unknown>>;

// The functions a description may name. `constant` answers its `value`
// (none: undefined) on every call; `sequence` answers its `answers` in turn,
// the last again once they run out.
export type Stub =
  | { readonly stub: "constant"; readonly value?: unknown }
  | {
      readonly stub: "sequence";
      readonly answers: readonly { readonly value?: unknown }[];
    };

// The protocol shapes a module description names, a closed list.
const SHAPES = { OutboundMessage, SendReceipt } as const;
type ShapeName = keyof typeof SHAPES;

const copy = (value: unknown): unknown =>
  value === undefined ? undefined : structuredClone(value);

function stubOf(stub: Stub): (...args: unknown[]) => unknown {
  if (stub.stub === "constant") return () => copy(stub.value);
  let next = 0;
  return () => {
    const answer = stub.answers[Math.min(next, stub.answers.length - 1)];
    next += 1;
    return copy(answer?.value);
  };
}

const isStub = (value: unknown): value is Stub =>
  typeof value === "object" && value !== null && "stub" in value;

// A function where the description has a stub, the value as it is otherwise.
const orStub = (value: unknown): unknown =>
  isStub(value) ? stubOf(value) : value;

function shapes(table: unknown): Record<string, unknown> {
  const named = (table ?? {}) as Readonly<Record<string, ShapeName>>;
  return Object.fromEntries(
    Object.entries(named).map(([key, name]) => [key, SHAPES[name]]),
  );
}

// One module per description, so two tools of one module carry one module.
class Modules {
  private readonly made = new Map<string, Module>();

  of(description: Json): Module {
    const key = JSON.stringify(description);
    const known = this.made.get(key);
    if (known) return known;
    const ops = (description["ops"] ?? {}) as Readonly<Record<string, Json>>;
    const module = defineModule({
      name: description["name"] as string,
      ...(description["version"] === undefined
        ? {}
        : { version: description["version"] as number }),
      events: shapes(description["events"]),
      inputs: shapes(description["inputs"]),
      ops: Object.fromEntries(
        Object.entries(ops).map(([op, io]) => [
          op,
          {
            input: SHAPES[io["input"] as ShapeName],
            output: SHAPES[io["output"] as ShapeName],
          },
        ]),
      ),
    } as never) as unknown as Module;
    this.made.set(key, module);
    return module;
  }
}

function opTool(tool: Json, modules: Modules): unknown {
  const { op, result, ...options } = tool as Json & { op: Json };
  const module = modules.of(op["module"] as Json) as unknown as {
    ops: Readonly<Record<string, Parameters<typeof asTool>[0]>>;
  };
  const handle = module.ops[op["op"] as string] as never;
  return asTool(handle, {
    ...(options as { description: string; name?: string }),
    ...(result === undefined ? {} : { result: orStub(result) as never }),
  });
}

function spawnTool(tool: Json, modules: Modules): unknown {
  const { name, description } = tool as { name: string; description: string };
  const spawn = tool["spawn"] as Json;
  const childOf = spawn["child"] as Json;
  const child =
    "agent" in childOf
      ? build(childOf["agent"] as Json, modules)
      : { ...childOf, ref: orStub(childOf["ref"]) };
  const options: Record<string, unknown> = { name, description };
  for (const [key, value] of Object.entries(spawn)) {
    if (key === "child") continue;
    options[key] = key === "input" ? SHAPES[value as ShapeName] : orStub(value);
  }
  return asTool(child as never, options as never);
}

function toolOf(tool: Json, modules: Modules): unknown {
  if ("op" in tool) return opTool(tool, modules);
  if ("spawn" in tool) return spawnTool(tool, modules);
  return tool;
}

const FUNCTIONS = [
  "systemPrompt",
  "source",
  "inference",
  "before",
  "after",
  "show",
] as const;

function build(description: Json, modules: Modules): Director {
  const spec: Record<string, unknown> = { ...description };
  for (const key of FUNCTIONS) {
    if (key in spec) spec[key] = orStub(spec[key]);
  }
  const conversation = spec["conversation"] as Json | string | undefined;
  if (typeof conversation === "object") {
    spec["conversation"] = { until: orStub(conversation["until"]) };
  }
  const compactor = spec["compactor"] as Json | undefined;
  if (compactor && "summarize" in compactor) {
    spec["compactor"] = {
      ...compactor,
      summarize: orStub(compactor["summarize"]),
    };
  }
  if (Array.isArray(spec["tools"])) {
    spec["tools"] = (spec["tools"] as Json[]).map((t) => toolOf(t, modules));
  }
  if (Array.isArray(spec["modules"])) {
    spec["modules"] = (spec["modules"] as Json[]).map((m) => modules.of(m));
  }
  return defineAgent(spec as unknown as AgentSpec<unknown>);
}

// The agent a description describes. It throws what `defineAgent` throws.
export function agentOf(description: Json): Director {
  return build(description, new Modules());
}
