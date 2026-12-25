import { isId, type ToolDefinition } from "@corbits-experimental/core-protocol";
import { checkName, notAnId } from "../definition/ids.ts";
import { addressProblem } from "./address.ts";
import { recoded, refuse } from "./refusal.ts";
import {
  isItemId,
  isSpawning,
  kindOf,
  PLACEMENT,
  type MapStep,
  type Steps,
  type WorkflowStep,
} from "./steps.ts";

// A workflow's id is a name, said before any of its steps.
export function checkWorkflowId(id: string): void {
  recoded("id", () => {
    checkName("defineWorkflow: id", id);
  });
}

export function checkStepId(id: string): void {
  refuse(`step ${id}`, isId(id), notAnId("its id"), "id");
}

const checkPositive = (where: string, field: string, count: number): void =>
  refuse(
    where,
    Number.isInteger(count) && count > 0,
    `${field} must be a positive integer, got ${String(count)}`,
    "count",
  );

const checkWhole = (where: string, field: string, count: number): void =>
  refuse(
    where,
    Number.isInteger(count) && count >= 0,
    `${field} must be a whole number, got ${String(count)}`,
    "count",
  );

function checkCounts(where: string, step: WorkflowStep): void {
  const { attempts, backoffMs = 0 } =
    ("retry" in step ? step.retry : undefined) ?? {};
  checkWhole(where, "retry.backoffMs", backoffMs);
  const counts = {
    "retry.attempts": attempts,
    timeoutMs: "timeoutMs" in step ? step.timeoutMs : 1,
    forMs: "wait" in step ? step.wait.forMs : 1,
    maxIterations: "loop" in step ? step.maxIterations : 1,
    scheduleToStartMs: isSpawning(step) ? step.scheduleToStartMs : 1,
  };
  for (const [field, count = 1] of Object.entries(counts)) {
    checkPositive(where, field, count);
  }
}

// The checks of one step's own fields, said of `where`.
export function checkFields(
  where: string,
  step: WorkflowStep,
  tools: readonly ToolDefinition[] | undefined,
): void {
  checkCounts(where, step);
  if (isSpawning(step)) {
    const why = addressProblem("run" in step ? step.run : step.loop, step);
    refuse(where, why === undefined, String(why), "address");
  }
  if ("tool" in step && tools) {
    const known = tools.map((tool) => tool.name);
    refuse(
      where,
      known.includes(step.tool),
      `names unknown tool ${step.tool}; the workflow's tools are ${known.join(", ")}`,
      "tool",
    );
  }
}

// A map's items are steps `<map>-<index>` that read their item, so its
// step takes none of what places a step in the workflow, and no step of the
// workflow may hold an item's id.
export function checkMap(
  id: string,
  map: MapStep,
  steps: Steps,
  tools: readonly ToolDefinition[] | undefined,
): void {
  const where = `step ${id}`;
  const inner = kindOf(map.map, `${where}: its step`);
  refuse(
    where,
    inner !== "race" && inner !== "map",
    `a map's step is not a ${inner}`,
    "kind",
  );
  for (const field of PLACEMENT) {
    refuse(
      where,
      map.map[field] === undefined,
      `a map's step takes no ${field}`,
      "placement",
    );
  }
  const { concurrency = 1, tolerate = 0 } = map;
  checkPositive(where, "concurrency", concurrency);
  checkWhole(where, "tolerate", tolerate);
  const taken = Object.keys(steps).find((other) => isItemId(id, other));
  refuse(
    where,
    taken === undefined,
    `step ${String(taken)} has the id of one of its items; rename it`,
    "id",
  );
  checkFields(`${where}: its step`, map.map, tools);
}
