// The node duties under stress: a workflow cancelled while its child's
// agent has a tool call in flight. Finishing a workflow whose runtime
// stopped mid-child is in stores.test.ts.

import { expect, test } from "bun:test";
import { runtime as runtimeOf } from "@corbits-experimental/core";
import { scripted } from "@corbits-experimental/core/testing";
import { childOf, eventually, hangingWordCount } from "./support.ts";
import { SCRIPT, taglineWorkflow, TRIGGER } from "./tagline-workflow.ts";

test("cancelling a workflow cancels its running child and grandchild", async () => {
  const stuck = hangingWordCount();
  await using app = runtimeOf({ inference: scripted(SCRIPT) });
  const runtime = app.operator;
  const runId = await runtime.start(taglineWorkflow({ measure: stuck.tool }), {
    trigger: TRIGGER,
  });
  const driving = runtime.run(runId);
  await stuck.called;
  const iteration = await childOf(runtime, runId);
  const agent = await childOf(runtime, iteration);
  await eventually(
    async () => (await runtime.state(agent)).inFlight.length > 0,
  );

  await runtime.cancel(runId, { reason: "operator" });
  const { state } = await driving;

  expect(state.status.status).toBe("cancelled");
  const parentKinds = (await runtime.events(runId)).map((e) => e.kind);
  expect(parentKinds.at(-1)).toBe("run.cancelled");
  const logs = await Promise.all(
    [iteration, agent].map((child) => runtime.events(child)),
  );
  for (const events of logs) {
    const cancel = events.find((e) => e.kind === "input.cancel");
    expect(cancel?.data).toMatchObject({ origin: "parent" });
    // Only the outcomes of the calls the cancel aborted follow its end.
    const ended = events.findIndex((e) => e.kind === "run.cancelled");
    expect(ended).toBeGreaterThan(-1);
    expect(
      events.slice(ended + 1).every((e) => e.kind.startsWith("outcome.")),
    ).toBe(true);
  }
  const aborted = (await runtime.events(agent)).find(
    (e) => e.kind === "outcome.tools.run",
  );
  expect(aborted?.data).toMatchObject({
    result: { ok: false, error: { code: "aborted" } },
  });
});
