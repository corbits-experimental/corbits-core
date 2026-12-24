import { loadWorkflow, type WorkflowRegistry } from "../../lower.ts";
import {
  Name,
  type Module,
  type ToolDefinition,
} from "@corbits-experimental/core-protocol";
import { Failed } from "../failed.ts";
import { notAName, pure } from "../shape.ts";
import type { Tool } from "../tool.ts";
import type { AnyDirector } from "../typed.ts";
import { withoutApprove, type Use } from "../uses.ts";
import type { Workflow } from "../flow/workflow.ts";

/** What the names in a document stand for. */
export interface Named {
  /** The tools, agents, workflows and modules it may name; a child that somebody else serves as `{ ref }`, and a tool that the `tools` port of the node serves as `{ tool }`. */
  readonly uses?: readonly (
    Use | { readonly ref: string } | { readonly tool: string }
  )[];
  /** Its earlier versions, for the runs that began on them. */
  readonly previous?: readonly AnyDirector[];
  /** The hashes of earlier versions whose runs it goes on with, and nobody is asked whether it may. They are no part of its own hash. */
  readonly takesOver?: readonly string[];
  readonly functions?: WorkflowRegistry["functions"];
}
interface Calls {
  readonly tool?: string;
  readonly map?: object;
  readonly race?: object;
}

// The names of the tools a document's steps call, those of its maps and races among them.
const toolsIn = (steps: object): string[] =>
  Object.values(steps as Record<string, Calls>).flatMap(
    ({ tool, map, race }) => {
      if (map) return toolsIn([map]);
      if (race) return toolsIn(race);
      return tool === undefined ? [] : [tool];
    },
  );

// A tool known by its name alone: without code here, the port is asked for it.
const served = (name: string): ToolDefinition => ({
  name,
  description: "",
  inputSchema: { type: "object" },
});

function called(
  where: string,
  document: unknown,
  tools: readonly ToolDefinition[],
): readonly ToolDefinition[] {
  const { steps } = document as { steps: object };
  return [...new Set(toolsIn(steps))].map((name) => {
    const found = tools.find((t) => t.name === name);
    if (!found) {
      const held = tools.map((t) => t.name).join(", ") || "none";
      throw new Failed({
        code: "unheld",
        message: `${where}: a step calls the tool ${name}, which uses does not hold; it holds ${held}`,
      });
    }
    withoutApprove(where, found as Partial<Tool>);
    return found;
  });
}

// What a document may be wrong in before the names in it are looked up.
function checked(document: unknown): void {
  const { id, steps } = (document ?? {}) as { id?: unknown; steps?: unknown };
  if (typeof steps !== "object" || steps === null || Array.isArray(steps)) {
    const message = "load: a workflow document is an object with steps";
    throw new Failed({ code: "not-a-workflow", message });
  }
  if (typeof id === "string" && !Name.allows(id)) {
    throw new Failed({ code: "id", message: notAName("workflow", id) });
  }
}

/** What is wrong with a document is a `Failed` with the code of what it is. */
function refusing<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    const { code, message } = error as { code?: unknown; message: string };
    if (typeof code !== "string") throw error;
    throw Object.assign(new Failed({ code, message }), { cause: error });
  }
}

/** A workflow stored as JSON; one that names what `uses` does not hold is refused here, before there is a run. */
export function load(
  document: unknown,
  { uses = [], functions = {}, previous, takesOver = [] }: Named = {},
): Workflow<unknown, unknown> {
  checked(document);
  const tools = uses.flatMap((u): ToolDefinition[] => {
    if ("inputSchema" in u) return [u];
    return "tool" in u ? [served(u.tool)] : [];
  });
  const directors = uses.filter((u): u is AnyDirector => "ref" in u);
  const modules = uses.filter(
    (u): u is Module & Use => "ops" in u && "events" in u,
  );
  if (!("functions" in functions)) {
    for (const [name, fn] of Object.entries(functions)) {
      pure(`function ${name}`, fn as () => unknown);
    }
  }
  const registry = { tools, directors, modules: modules as never, functions };
  const director = refusing(() =>
    loadWorkflow(document, registry, { takesOver }),
  );
  const carried = called(`workflow ${director.ref}`, document, tools);
  return {
    ...director,
    ...(carried.length > 0 ? { tools: carried } : {}),
    ...(previous ? { previous } : {}),
    ...(takesOver.length > 0 ? { takesOver } : {}),
    name: director.ref,
    version: director.hash,
  } as Workflow<unknown, unknown>;
}
