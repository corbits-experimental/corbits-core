import type {
  Director,
  ToolDefinition,
  Tools,
} from "@corbits-experimental/core-protocol";
import type { Tool } from "./handlers.ts";
import { createToolsFromHandlers } from "./tools.ts";

const carries = (tool: ToolDefinition): tool is Tool => "handler" in tool;

// What a node in the same process serves the runs of `directors` and all
// they reach, each run only its own director's tools. A
// call names its director by ref alone, so versions of one ref held side by
// side serve one set: every tool any of them carries,
// the first of a name in `directors` order winning.
export interface DirectorTools {
  // The tools a call from a run of `directorRef` may run: those given, then
  // those that director carries with their handlers, never another
  // director's of the same name.
  of(directorRef: string): readonly Tool[];
  // A tools port over `of`, scoped by each call's `context.directorRef`.
  readonly port: Tools;
  // What is wrong with each offered tool that has neither a handler nor a
  // tool of its name among those given.
  readonly unserved: readonly string[];
}

export function directorTools(
  directors: readonly Director[],
  given: readonly Tool[] = [],
): DirectorTools {
  const names = new Set(given.map((tool) => tool.name));
  const byRef = new Map<string, Tool[]>();
  const unserved: string[] = [];
  const seen = new Set<Director>();
  const queue = [...directors];
  for (let director = queue.shift(); director; director = queue.shift()) {
    if (seen.has(director)) continue;
    seen.add(director);
    queue.push(...(director.directors ?? []));
    const own = (director.tools ?? []).filter((tool) => !names.has(tool.name));
    const held = byRef.get(director.ref) ?? [];
    const added = own
      .filter((tool) => carries(tool))
      .filter((tool) => !held.some((h) => h.name === tool.name));
    byRef.set(director.ref, [...held, ...added]);
    for (const tool of own.filter((offered) => !carries(offered))) {
      unserved.push(
        `director ${director.ref} offers tool ${tool.name}, which has no handler: define it with defineTool or give a tools port`,
      );
    }
  }
  const of = (directorRef: string): readonly Tool[] => [
    ...given,
    ...(byRef.get(directorRef) ?? []),
  ];
  const scoped = (directorRef: string): Tools =>
    createToolsFromHandlers({ tools: of(directorRef) });
  const port: Tools = {
    list: (input, context, signal) =>
      scoped(context.directorRef).list(input, context, signal),
    run: (input, context, signal) =>
      scoped(context.directorRef).run(input, context, signal),
  };
  return { of, port, unserved };
}
