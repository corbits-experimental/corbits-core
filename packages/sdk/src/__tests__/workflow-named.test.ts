import { expect, test } from "bun:test";
import { defineWorkflow, run } from "../internal/lower.ts";
import { editor } from "./workflow-fixtures.ts";

// A run step names its child by address, held or not. Where the child starts and what access is asked is in the
// corpus (conformance/workflow/run/children.jsonl); what the director
// carries, and its hash, is here.

const board = { ref: "board/review" };

test("a child named by its address is not in the workflow's directors [director.unheld.not-listed][sdk.workflow.child.named]", () => {
  const flow = defineWorkflow({
    id: "triage",
    steps: { review: run(board, { pool: "gpu" }) },
  });
  expect(flow.directors ?? []).toEqual([]);
});

const steps = (child: typeof editor | { ref: string; hash: string }) =>
  defineWorkflow({ id: "same", steps: { edit: run(child) } });

test("a held child and the same child named by ref and hash alone, with none of its code, hash alike [sdk.workflow.child.hash-alike][sdk.workflow.child.named]", () => {
  const named = { ref: editor.ref, hash: editor.hash };
  expect(steps(named).hash).toBe(steps(editor).hash);
});
