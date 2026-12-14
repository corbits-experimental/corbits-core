// A step that names `compensate`: the step it names runs once the step has
// failed for good, and the run still fails with the step's own error.

import { expect, test } from "bun:test";
import { defineTool, runLocal } from "@corbits-experimental/core-local";
import {
  defineWorkflow,
  from,
  literal,
  run,
  tool,
  type WorkflowStep,
} from "@corbits-experimental/core";

const declined = "tool charge answered with an error: card declined";
const tools = (calls: string[]) =>
  ["charge", "release", "page"].map((name) =>
    defineTool({
      name,
      handler: () => {
        calls.push(name);
        if (name === "charge") throw new Error("card declined");
        return name;
      },
    }),
  );
const order = (release: WorkflowStep = tool("release")) =>
  defineWorkflow({
    id: "order",
    steps: {
      release,
      charge: tool("charge", {
        input: literal(null),
        retry: { attempts: 3, backoffMs: 1 },
        compensate: "release",
      }),
    },
  });

test("with compensate the step it names runs once the step has failed for good, after its retries, and the failure is not handled: the run ends failed with the step's own error, its message and code unchanged [sdk.workflow.running.route.compensate][sdk.workflow.running.end.fails#compensated]", async () => {
  const calls: string[] = [];
  const ran = await runLocal(order(), { tools: tools(calls) });
  expect(calls).toEqual(["charge", "charge", "charge", "release"]);
  expect(ran.status).toBe("failed");
  expect(ran.error).toEqual({
    message: `step charge: ${declined}`,
    code: "tool-error",
  });
});

test("a compensation, which may read the error it compensates for, is not among the steps whose error fails the run: one that fails, here written before the step, leaves the step's error the run's [sdk.workflow.running.end.compensation]", async () => {
  const calls: string[] = [];
  const failing = tool("charge", { input: from("steps.charge.error") });
  const ran = await runLocal(order(failing), { tools: tools(calls) });
  expect(ran.state.steps["release"]?.phase).toBe("failed");
  expect(ran.error).toEqual({
    message: `step charge: ${declined}`,
    code: "tool-error",
  });
});

test("a parent's onFailure over a child run that ended failed after a compensation is handed that same error, the child step's own message and code [sdk.workflow.running.route.compensate.parent]", async () => {
  const calls: string[] = [];
  const parent = defineWorkflow({
    id: "parent",
    steps: {
      order: run(order(), { onFailure: "page" }),
      page: tool("page", { input: from("steps.order.error.code") }),
    },
  });
  const ran = await runLocal(parent, { tools: tools(calls) });
  expect(ran.status).toBe("completed");
  expect(ran.state.steps["order"]?.error).toEqual({
    message: `step charge: ${declined}`,
    code: "tool-error",
  });
  expect(ran.state.steps["page"]?.input).toEqual(
    expect.objectContaining({ ref: 'json:"tool-error"' }),
  );
});
