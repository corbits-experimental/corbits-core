// A step that names `compensate`: the step it names runs once the step has
// failed for good, and the run still fails with the step's own error.

import { expect, test } from "bun:test";
import { tool, type } from "@corbits-experimental/core";
import { failureOf, plan } from "@corbits-experimental/core/plan";
import { load } from "@corbits-experimental/core/stored";
import { testRuntime } from "@corbits-experimental/core/testing";

const declined = "tool charge answered with an error: card declined";
const toolsOf = (calls: string[]) => ({
  charge: tool({
    name: "charge",
    run: () => {
      calls.push("charge");
      throw new Error("card declined");
    },
  }),
  release: tool({
    name: "release",
    run: () => {
      calls.push("release");
      return "release";
    },
  }),
  page: tool({
    name: "page",
    input: type({ input: "string" }),
    run: () => {
      calls.push("page");
      return "page";
    },
  }),
});
type Tools = ReturnType<typeof toolsOf>;
const order = ({ release, charge }: Tools) =>
  plan({ name: "order" }, (p) => {
    p.call("release", release, {});
    p.call(
      "charge",
      charge,
      {},
      { retry: { attempts: 3, backoff: "1ms" }, compensate: "release" },
    );
  });

test("with compensate the step it names runs once the step has failed for good, after its retries, and the failure is not handled: the run ends failed with the step's own error, its message and code unchanged [sdk.workflow.running.route.compensate][sdk.workflow.running.end.fails#compensated]", async () => {
  const calls: string[] = [];
  await using app = testRuntime();
  const ran = await app.operator.run(order(toolsOf(calls)));
  expect(calls).toEqual(["charge", "charge", "charge", "release"]);
  expect(ran.status).toBe("failed");
  expect(ran.error).toEqual({
    message: `step charge: ${declined}`,
    code: "tool-error",
  });
});

// A document: a plan cannot name the error of a step it has not yet written.
// Steps are looked at in the order of their ids, and `cancel` is before
// `charge`.
test("a compensation, which may read the error it compensates for, is not among the steps whose error fails the run: one that fails, here written before the step, leaves the step's error the run's [sdk.workflow.running.end.compensation]", async () => {
  const { charge } = toolsOf([]);
  const failing = load(
    {
      id: "order",
      steps: {
        cancel: { tool: "charge", input: { from: "steps.charge.error" } },
        charge: {
          tool: "charge",
          input: { literal: null },
          retry: { attempts: 3, backoffMs: 1 },
          compensate: "cancel",
        },
      },
    },
    { uses: [charge] },
  );
  await using app = testRuntime();
  const ran = await app.operator.run(failing);
  expect(ran.state.steps["cancel"]?.phase).toBe("failed");
  expect(ran.error).toEqual({
    message: `step charge: ${declined}`,
    code: "tool-error",
  });
});

test("a parent's onFailure over a child run that ended failed after a compensation is handed that same error, the child step's own message and code [sdk.workflow.running.route.compensate.parent]", async () => {
  const tools = toolsOf([]);
  const parent = plan({ name: "parent" }, (p) => {
    const child = p.run("order", order(tools), null, { onFailure: "page" });
    p.call("page", tools.page, failureOf(child).code);
  });
  await using app = testRuntime();
  const ran = await app.operator.run(parent);
  expect(ran.status).toBe("completed");
  expect(ran.state.steps["order"]?.error).toEqual({
    message: `step charge: ${declined}`,
    code: "tool-error",
  });
  expect(ran.state.steps["page"]?.input).toEqual(
    expect.objectContaining({ ref: 'json:"tool-error"' }),
  );
});
