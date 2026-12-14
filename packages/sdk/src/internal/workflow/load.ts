import type {
  Director,
  Module,
  ToolDefinition,
} from "@corbits-experimental/core-protocol";
import { isRecord } from "../common.ts";
import { modulesOf } from "../modules.ts";
import { isWasmLibrary, type WasmLibrary } from "../wasm.ts";
import type { NamedChild } from "./address.ts";
import { defineWorkflow } from "./define.ts";
import { refusal, within } from "./refusal.ts";
import type { WorkflowSpec } from "./definition.ts";
import type { Selector } from "./selectors.ts";
import { FIELDS, kindOf, PLACEMENT, type WorkflowStep } from "./steps.ts";

// What a stored workflow's names mean: the directors, tools and modules the
// registry holds, and its functions, a WebAssembly library's or a table of its
// own. A module's op or input is named `<module>:<name>`, as its kinds are.
// A director may be named only, `{ ref, hash? }`, for a child whoever
// serves it runs: no code of it need be here.
export interface WorkflowRegistry {
  readonly directors?: readonly (Director | NamedChild)[];
  readonly tools?: readonly ToolDefinition[];
  readonly modules?: readonly (Module & Record<"ops" | "inputs", Handles>)[];
  readonly functions?:
    WasmLibrary | Readonly<Record<string, (...args: never[]) => unknown>>;
}

// What `defineModule` hangs on a module: the handles a step names.
type Handles = Readonly<Record<string, { readonly ref: string }>>;
const PLACED = new Set<string>([...PLACEMENT, "timeoutMs"]);

// What the registry holds of one kind (`what`), by the name a step gives.
function heldAs(
  what: string,
  registry: WorkflowRegistry,
): Map<string, unknown> {
  const { directors = [], functions = {}, modules = [] } = registry;
  if (what === "director") {
    return new Map(
      directors.flatMap((d) => (typeof d.ref === "string" ? [[d.ref, d]] : [])),
    );
  }
  if (what === "op" || what === "input") {
    return new Map(
      modules.flatMap((m) =>
        Object.entries(what === "op" ? m.ops : m.inputs).map(
          ([local, handle]) => [`${m.name}:${local}`, handle],
        ),
      ),
    );
  }
  if (isWasmLibrary(functions)) {
    return new Map(functions.functions.map((f) => [f, functions.fn(f)]));
  }
  return new Map(Object.entries(functions));
}

function named(
  what: string,
  name: unknown,
  registry: WorkflowRegistry,
): unknown {
  const held = heldAs(what, registry);
  const found = typeof name === "string" ? held.get(name) : undefined;
  if (found !== undefined) return found;
  const holds = [...held.keys()].join(", ") || "none";
  throw refusal(
    `names the ${what} ${String(name)}, which the registry does not hold; it holds ${holds}`,
    "unheld",
  );
}

// Steps by name, a workflow's or a race's racers, each refused as `what`
// it is.
function stepsOf(
  docs: object,
  what: string,
  registry: WorkflowRegistry,
): object {
  return Object.fromEntries(
    Object.entries(docs).map(([name, doc]) => {
      try {
        return [name, stepOf(doc, registry)];
      } catch (error) {
        throw within(`${what} ${name}`, error, "field");
      }
    }),
  );
}

function stepOf(doc: unknown, registry: WorkflowRegistry): WorkflowStep {
  if (!isRecord(doc)) throw refusal("is not an object", "field");
  const kind = kindOf(doc);
  const fields: Readonly<Record<string, string>> = FIELDS[kind];
  const step: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(doc)) {
    const what = fields[field];
    if (what === undefined && !PLACED.has(field)) {
      throw refusal(`a ${kind} step takes no field ${field}`, "field");
    }
    step[field] = fieldOf(what, value, registry);
  }
  return step as unknown as WorkflowStep;
}

// A field's value as `defineWorkflow` takes it: `what` says what it names,
// and a field that names nothing is taken as it is.
function fieldOf(
  what: string | undefined,
  value: unknown,
  registry: WorkflowRegistry,
): unknown {
  if (!what) return value;
  if (what === "step") return stepOf(value, registry);
  if (what === "director" && isRecord(value)) return chosenChild(value);
  if (what !== "racers") return named(what, value, registry);
  if (!isRecord(value)) {
    throw refusal("a race's racers are an object", "field");
  }
  return stepsOf(value, "racer", registry);
}

// A child whose ref a selector reads as the step starts: written in the
// document, since no registry entry names it. A literal ref is a name the
// registry holds.
function chosenChild(value: Record<string, unknown>): NamedChild {
  const { ref, refs, ...rest } = value;
  const extra = Object.keys(rest);
  if (!isRecord(ref) || extra.length > 0) {
    throw refusal(
      "names a director by its ref, held in the registry, or as { ref: <selector>, refs? } for a ref read as the step starts",
      "field",
    );
  }
  return {
    ref: ref as Selector,
    ...(refs === undefined ? {} : { refs: refs as string[] }),
  };
}

function toolsOf(tools: unknown, registry: WorkflowRegistry): ToolDefinition[] {
  const held = new Map((registry.tools ?? []).map((tool) => [tool.name, tool]));
  return (Array.isArray(tools) ? tools : [tools]).map((tool) => {
    const found = typeof tool === "string" ? held.get(tool) : undefined;
    if (found) return found;
    throw refusal(
      `names the tool ${String(tool)}, which the registry does not hold`,
      "unheld",
    );
  });
}

function specOf(document: Record<string, unknown>, registry: WorkflowRegistry) {
  const { id, steps, tools, output, ...rest } = document;
  const extra = Object.keys(rest);
  if (extra.length > 0) {
    throw refusal(`takes no field ${extra.join(", ")}`, "field");
  }
  try {
    modulesOf("its registry", registry.modules ?? []);
  } catch (error) {
    throw refusal((error as Error).message, "modules", error);
  }
  return {
    id,
    output,
    steps: stepsOf(steps as object, "step", registry),
    ...(tools === undefined ? {} : { tools: toolsOf(tools, registry) }),
  };
}

// A workflow stored as JSON: what `defineWorkflow` takes, with directors,
// tools, functions and modules' ops and inputs by name. It loads to the
// same director, and hash, as the same workflow written in code; a document
// that names what the registry does not hold, or is not a workflow, is refused
// before any run.
export function loadWorkflow(
  document: unknown,
  registry: WorkflowRegistry = {},
): Director {
  if (!isRecord(document) || !isRecord(document["steps"])) {
    throw refusal(
      "loadWorkflow: a workflow document is an object with steps",
      "not-a-workflow",
    );
  }
  let spec;
  try {
    spec = specOf(document, registry);
  } catch (error) {
    throw within(`workflow ${String(document["id"])}`, error, "field");
  }
  return defineWorkflow(spec as WorkflowSpec);
}
