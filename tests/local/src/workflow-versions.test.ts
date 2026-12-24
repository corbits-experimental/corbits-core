// A stored workflow edited while a run of it waits (rules
// sdk.workflow.changed.*): what a node does so that the run ends as it began, and
// what happens when it does not.

import { expect, test } from "bun:test";
import {
  memory,
  pending,
  tool,
  type Workflow,
} from "@corbits-experimental/core";
import { load, type Named } from "@corbits-experimental/core/stored";
import { testRuntime } from "@corbits-experimental/core/testing";

const ask = tool({
  name: "ask",
  description: "Asks a person.",
  run: () => pending("Ship it?"),
});

const revision = (says: string, before = "look") => ({
  id: "order",
  steps: {
    [before]: { compute: "first" },
    ask: { tool: "ask", after: [before] },
    say: { compute: says, after: ["ask"] },
  },
  output: { from: "steps.say.output" },
});
const functions = { first: () => "first", second: () => "second" };
type Versions = Pick<Named, "previous" | "takesOver">;
const loaded = (document: unknown, versions?: Versions): Workflow =>
  load(document, { uses: [ask], functions, ...versions });
const earlier = loaded(revision("first"));
const edited = (versions?: Versions) => loaded(revision("second"), versions);
// The first step, which a run of `earlier` did, has another name.
const renamed = (versions?: Versions) =>
  loaded(revision("second", "check"), versions);
const other = (versions?: Versions) =>
  loaded(revision("second", "peek"), versions);

// A run that began under `earlier`, answered on a node that holds this one.
async function goesOn(now: Workflow) {
  const stores = memory();
  await using before = testRuntime({ stores });
  const waiting = await before.operator.run(earlier, { input: "kettle" });
  await using after = testRuntime({ stores, uses: [now] });
  const { runId, gates } = waiting;
  await after.operator.answer(gates[0], { content: "yes", principal: "pat" });
  const report = await after.operator.run(runId);
  const asked = report.gates[0];
  if (asked === undefined) return { report };
  await after.operator.answer(asked, {
    decision: "approved",
    principal: "pat",
  });
  return { report, asked, end: await after.operator.run(runId) };
}

test("a run whose version its node keeps in `previous` ends under it, and nobody is asked [sdk.workflow.changed.parks]", async () => {
  const { report } = await goesOn(edited({ previous: [earlier] }));
  expect(report.gates).toEqual([]);
  expect(report.output).toBe("first");
});

test("a workflow that names the earlier hash in `takesOver` goes on with its runs, and nobody is asked [sdk.workflow.changed.parks][sdk.stored.takes-over]", async () => {
  const { report } = await goesOn(renamed({ takesOver: [earlier.hash] }));
  expect(report.gates).toEqual([]);
  expect(report.output).toBe("second");
});

test("a run whose version is not held goes on under one that has its steps, with its new functions, and nobody is asked [sdk.workflow.changed.unasked]", async () => {
  const { report } = await goesOn(edited());
  expect(report.gates).toEqual([]);
  expect(report.output).toBe("second");
});

test("a run that did a step the new version has not waits for a person, told which, and goes on once approved [sdk.workflow.changed.parks][sdk.workflow.changed.approved]", async () => {
  const { asked, end } = await goesOn(renamed());
  expect(asked?.gateId).toBe("workflow-changed-1");
  expect(asked?.request).toMatchObject({
    problem: { stepsNoLongerThere: ["look"], stepsOfAnotherKind: [] },
  });
  expect(end?.output).toBe("second");
});

test("a parked run goes back by itself once its node holds the version it came from beside the one that parked it, after a second bad deploy too [exec.resolve][sdk.workflow.changed.tried]", async () => {
  const stores = memory();
  const under = async (now: Workflow, runId: string) => {
    await using node = testRuntime({ stores, uses: [now] });
    // Any cause will do: nobody answers the gate it is parked at.
    const inputId = `s-${now.hash}-${String(now.previous?.length ?? 0)}`;
    const data = { inputId, signalId: inputId, signalName: "nudge" };
    await node.operator.push(runId, {
      kind: "input.signal",
      data: { ...data, payload: null },
    });
    return (await node.operator.run(runId)).gates.map(({ gateId }) => gateId);
  };
  await using before = testRuntime({ stores });
  const { runId } = await before.operator.run(earlier, { input: "kettle" });
  const asked = "answer-ask-1";
  expect(await under(renamed(), runId)).toEqual([asked, "workflow-changed-1"]);
  expect(await under(other(), runId)).toEqual([asked, "workflow-changed-2"]);
  expect(await under(other({ previous: [renamed(), earlier] }), runId)).toEqual(
    [asked],
  );
});

test("what a workflow takes over is no part of its hash [sdk.stored.takes-over]", () => {
  expect(renamed({ takesOver: ["sha256-1"] }).hash).toBe(renamed().hash);
});
