import type {
  Director,
  Module,
  ToolDefinition,
} from "@corbits-experimental/core-protocol";
import { modulesOf } from "../definition/modules.ts";
import { isWasmLibrary, type WasmLibrary } from "../definition/wasm.ts";
import type { NamedChild } from "./address.ts";
import { refusal } from "./refusal.ts";
import { checkTools } from "./stored-form.ts";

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

export function named(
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

export function toolsOf(
  tools: unknown,
  registry: WorkflowRegistry,
): ToolDefinition[] {
  checkTools(tools);
  const held = new Map((registry.tools ?? []).map((tool) => [tool.name, tool]));
  return [tools as string | string[]].flat().map((tool) => {
    const found = held.get(tool);
    if (found) return found;
    throw refusal(
      `names the tool ${tool}, which the registry does not hold`,
      "unheld",
    );
  });
}

export function checkModules(registry: WorkflowRegistry): void {
  try {
    modulesOf("its registry", registry.modules ?? []);
  } catch (error) {
    throw refusal((error as Error).message, "modules", error);
  }
}
