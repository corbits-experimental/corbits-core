import { expect, test } from "bun:test";
import {
  defineWorkflow,
  from,
  loadWorkflow,
  type WorkflowStep,
} from "../internal/lower.ts";
import { h } from "./workflow-fixtures.ts";

// What compensate does to a run is in the corpus
// (conformance/workflow/stored/define.jsonl and decide/order.jsonl); its
// place in the hash, which another language cannot reproduce, is here.

const define = (steps: Record<string, WorkflowStep>) =>
  defineWorkflow({ id: "w", steps });

const routed = (field: "onFailure" | "compensate") => ({
  charge: h({ [field]: "release" }),
  release: h({ input: from("steps.charge.error") }),
});

test("compensate is in the hash, and a stored workflow carries it", () => {
  const inCode = define(routed("compensate"));
  expect(inCode.hash).not.toBe(define(routed("onFailure")).hash);
  const stored = {
    id: "w",
    steps: {
      charge: { tool: "h", compensate: "release" },
      release: { tool: "h", input: { from: "steps.charge.error" } },
    },
  };
  expect(loadWorkflow(stored, {}).hash).toBe(inCode.hash);
});
