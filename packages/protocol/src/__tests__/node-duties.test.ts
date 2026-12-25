import { expect, test } from "bun:test";
import type { RunId } from "../index.ts";
import { nodeDuties } from "../internal/node/node.ts";
import {
  childId,
  childRun,
  duties,
  end,
  parentId,
  run,
  spawned,
  started,
} from "./duty-runs.ts";

// What a lookup answers is in duties/node.jsonl; which runs nodeDuties asks
// for is a call, not an answer, so it stays here.
test("nodeDuties, serving a child, looks up its parent [child.duties.lookup]", () => {
  const parent = run(parentId, started(), spawned);
  const ended = childRun(["run.completed", { output: { ref: "text:out" } }]);
  const asked: RunId[] = [];
  const owed = nodeDuties(ended, (runId) => {
    asked.push(runId);
    return parent;
  });
  expect(asked).toEqual([parentId]);
  expect(owed.push).toEqual([{ runId: parentId, input: end }]);
});

test("nodeDuties throws for a child whose log exists under another parent or director, rather than report its end or cancel it [child.duties.stranger]", () => {
  const stranger = run(childId, started(), ["run.completed", {}]);
  expect(() => duties(run(parentId, started(), spawned), stranger)).toThrow(
    `child run ${childId} of ${parentId} exists under another parent or director`,
  );
});
