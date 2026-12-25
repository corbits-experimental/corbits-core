import { isId, type ToolDefinition } from "@corbits-experimental/core-protocol";
import { checkName, notAnId } from "../definition/ids.ts";
import { addressProblem } from "./address.ts";
import { recoded, refuse } from "./refusal.ts";
import {
  isItemId,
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

// The checks of one step's own fields, said of `where`.
export function checkCounts(
  where: string,
  primitive: WorkflowStep,
  tools: readonly ToolDefinition[] | undefined,
): void {
  const retry = "retry" in primitive ? primitive.retry : undefined;
  const { backoffMs = 0 } = retry ?? {};
  refuse(
    where,
    Number.isInteger(backoffMs) && backoffMs >= 0,
    `retry.backoffMs must be a whole number, got ${String(backoffMs)}`,
    "count",
  );
  const counts = {
    "retry.attempts": retry?.attempts,
    timeoutMs: "timeoutMs" in primitive ? primitive.timeoutMs : 1,
    forMs: "wait" in primitive ? primitive.wait.forMs : 1,
    maxIterations: "loop" in primitive ? primitive.maxIterations : 1,
    scheduleToStartMs:
      "run" in primitive || "loop" in primitive
        ? primitive.scheduleToStartMs
        : 1,
  };
  for (const [field, count = 1] of Object.entries(counts)) {
    refuse(
      where,
      Number.isInteger(count) && count > 0,
      `${field} must be a positive integer, got ${String(count)}`,
      "count",
    );
  }
  if ("run" in primitive || "loop" in primitive) {
    const child = "run" in primitive ? primitive.run : primitive.loop;
    const why = addressProblem(child, primitive);
    refuse(where, why === undefined, String(why), "address");
  }
  if ("tool" in primitive && tools) {
    const known = tools.map((tool) => tool.name);
    refuse(
      where,
      known.includes(primitive.tool),
      `names unknown tool ${primitive.tool}; the workflow's tools are ${known.join(", ")}`,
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
  refuse(
    where,
    Number.isInteger(concurrency) && concurrency > 0,
    `concurrency must be a positive integer, got ${String(concurrency)}`,
    "count",
  );
  refuse(
    where,
    Number.isInteger(tolerate) && tolerate >= 0,
    `tolerate must be a whole number, got ${String(tolerate)}`,
    "count",
  );
  const taken = Object.keys(steps).find((other) => isItemId(id, other));
  refuse(
    where,
    taken === undefined,
    `step ${String(taken)} has the id of one of its items; rename it`,
    "id",
  );
  checkCounts(`${where}: its step`, map.map, tools);
}
