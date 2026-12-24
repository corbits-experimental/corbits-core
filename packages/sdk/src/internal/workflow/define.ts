import type { Director } from "@corbits-experimental/core-protocol";
import { isHeld } from "../decision/children.ts";
import { definitionHash } from "../definition/hash.ts";
import { decideWorkflow } from "./decide.ts";
import { checkFlow, type Flow, type WorkflowSpec } from "./definition.ts";
import { carriedModules } from "./modules.ts";
import { runs } from "./views.ts";

// The directors the workflow holds for its runs to start, each once. A
// child named by its address is not held: whoever serves it runs it.
function children(flow: Flow): Director[] {
  const directors = new Map<string, Director>();
  for (const step of runs(flow)) {
    const child =
      "run" in step ? step.run : "loop" in step ? step.loop : undefined;
    if (child && isHeld(child)) directors.set(child.ref, child);
  }
  return [...directors.values()];
}

export function defineWorkflow(spec: WorkflowSpec): Director {
  const flow = checkFlow(spec);
  const { takesOver = [] } = spec;
  const modules = carriedModules(flow);
  return {
    ref: flow.id,
    hash: definitionHash("workflow", flow),
    directors: children(flow),
    ...(spec.tools ? { tools: spec.tools } : {}),
    ...(modules.length > 0 ? { modules } : {}),
    decide: (state, cause) => decideWorkflow(flow, takesOver, state, cause),
  };
}
