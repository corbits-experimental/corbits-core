import { isId, type ToolDefinition } from "@corbits-experimental/core-protocol";
import { checkName, notAnId } from "../definition/ids.ts";
import { addressProblem } from "./address.ts";
import { refuse, refusal, type RefusalCode } from "./refusal.ts";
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
  try {
    checkName("defineWorkflow: id", id);
  } catch (error) {
    throw refusal((error as Error).message, "id", error);
  }
}

export function checkStepId(id: string): void {
  if (!isId(id)) throw refusal(`step ${id}: ${notAnId("its id")}`, "id");
}

// The checks of one step's own fields, said of `step <id>`.
const need = (
  id: string,
  ok: boolean,
  problem: string,
  code: RefusalCode,
): void => refuse(`step ${id}`, ok, problem, code);

export function checkCounts(
  id: string,
  primitive: WorkflowStep,
  tools: readonly ToolDefinition[] | undefined,
): void {
  const retry = "retry" in primitive ? primitive.retry : undefined;
  const { backoffMs = 0 } = retry ?? {};
  need(
    id,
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
    need(
      id,
      Number.isInteger(count) && count > 0,
      `${field} must be a positive integer, got ${String(count)}`,
      "count",
    );
  }
  if ("run" in primitive || "loop" in primitive) {
    const child = "run" in primitive ? primitive.run : primitive.loop;
    const why = addressProblem(child, primitive);
    need(id, why === undefined, String(why), "address");
  }
  if ("tool" in primitive && tools) {
    const known = tools.map((tool) => tool.name);
    need(
      id,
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
  const inner = kindOf(map.map, `step ${id}: its step`);
  need(
    id,
    inner !== "race" && inner !== "map",
    `a map's step is not a ${inner}`,
    "kind",
  );
  for (const field of PLACEMENT) {
    need(
      id,
      map.map[field] === undefined,
      `a map's step takes no ${field}`,
      "placement",
    );
  }
  const { concurrency = 1, tolerate = 0 } = map;
  need(
    id,
    Number.isInteger(concurrency) && concurrency > 0,
    `concurrency must be a positive integer, got ${String(concurrency)}`,
    "count",
  );
  need(
    id,
    Number.isInteger(tolerate) && tolerate >= 0,
    `tolerate must be a whole number, got ${String(tolerate)}`,
    "count",
  );
  const taken = Object.keys(steps).find((other) => isItemId(id, other));
  need(
    id,
    taken === undefined,
    `step ${String(taken)} has the id of one of its items; rename it`,
    "id",
  );
  checkCounts(`${id}: its step`, map.map, tools);
}
