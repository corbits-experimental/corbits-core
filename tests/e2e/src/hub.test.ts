// Runs started through the hub's public API, claimed and run
// by a worker that reaches the log, lease and inbox only through the hub,
// children started and reported by the hub, watched over SSE.

import { expect, test } from "bun:test";
import { quickstartAgent } from "./agent-directors.ts";
import { say } from "@corbits-experimental/core-adapter-inference-scripted";
import {
  DIRECTORS,
  PUBLISHED,
  publishTool,
  SCRIPT,
  TRIGGER,
} from "./tagline-workflow.ts";
import {
  ofKind,
  refValue,
  timerInput,
  type Event,
  type RunId,
  type RunState,
  type RunStatusView,
} from "@corbits-experimental/core-protocol";
import {
  EXEC,
  EXECUTOR,
  json,
  OPERATOR,
  rig,
  streamedKinds,
  type Rig,
} from "./hub-support.ts";
import { eventually, hanging, wordCountTool } from "./support.ts";

async function start(r: Rig, directorRef: string, trigger: unknown) {
  const started = await r.call("POST", "/runs", { directorRef, trigger });
  expect(started.status).toBe(201);
  return ((await started.json()) as { runId: RunId }).runId;
}

const status = (r: Rig, runId: RunId): Promise<RunStatusView> =>
  json(r.call("GET", `/runs/${runId}/status`));

const events = (r: Rig, runId: RunId): Promise<Event[]> =>
  json(r.call("GET", `/runs/${runId}/events`));

const childrenOf = async (r: Rig, runId: RunId): Promise<RunId[]> =>
  Object.keys(
    await json<RunState["children"]>(r.call("GET", `/runs/${runId}/children`)),
  );

// Nothing the hub answered, to the operator or the worker, holds a token.
async function expectNoTokens(r: Rig): Promise<void> {
  const bodies = await Promise.all(r.bodies);
  expect(bodies.length).toBeGreaterThan(0);
  for (const body of bodies) {
    expect(body).not.toContain(OPERATOR);
    expect(body).not.toContain(EXECUTOR);
  }
}

async function taglineWorkflow(socket: boolean): Promise<void> {
  const published: string[] = [];
  const r = rig({
    directors: DIRECTORS,
    script: SCRIPT,
    tools: [wordCountTool, publishTool(published)],
    socket,
  });
  const runId = await start(r, "tagline-review", TRIGGER);
  const stream = await r.call("GET", `/runs/${runId}/stream`);
  const kinds = await streamedKinds(stream);
  expect(kinds[0]).toBe("run.started");
  expect(kinds).toContain("child.spawned");
  expect(kinds.at(-1)).toBe("run.completed");
  expect((await status(r, runId)).status).toBe("completed");
  const iterations = await childrenOf(r, runId);
  expect(iterations).toHaveLength(2);
  // The hub, not the worker, started each child.
  const [first] = await json<Event[]>(
    r.call("GET", `/runs/${iterations[0] ?? ""}/events?limit=1`),
  );
  expect(first?.actor.executorId).toBe("hub");
  const { runs } = await json<{ runs: RunStatusView[] }>(
    r.call("GET", "/runs"),
  );
  // The workflow, two iterations and the agent inside each.
  expect(runs).toHaveLength(5);
  expect(runs.every((run) => run.status === "completed")).toBe(true);
  expect(published).toEqual([PUBLISHED]);
  await r.close();
  expect(r.errors).toEqual([]);
  await expectNoTokens(r);
}

test("a workflow started through the hub runs its children to completion", () =>
  taglineWorkflow(false));

test("the same workflow with the hub behind a real socket", () =>
  taglineWorkflow(true));

test("a run whose child and grandchild ids are at the length limit completes", async () => {
  let n = 0;
  // Run ids near the 128-character limit, so every child id the workflow
  // derives from its parent's is cut to the limit and every child signal
  // must stay inside the id character set on its own.
  const ids = (): string => {
    n += 1;
    return `${"r".repeat(118)}-${String(n)}`;
  };
  const r = rig({
    directors: DIRECTORS,
    script: SCRIPT,
    tools: [wordCountTool, publishTool([])],
    ids,
  });
  const runId = await start(r, "tagline-review", TRIGGER);
  await eventually(async () => (await status(r, runId)).status === "completed");
  const iterations = await childrenOf(r, runId);
  const agents = (
    await Promise.all(iterations.map((id) => childrenOf(r, id)))
  ).flat();
  expect(iterations.length).toBeGreaterThan(0);
  expect(agents.length).toBeGreaterThan(0);
  const descendants = [...iterations, ...agents];
  for (const id of descendants) expect(id).toHaveLength(128);
  const views = await Promise.all(descendants.map((id) => status(r, id)));
  expect(views.every((view) => view.status === "completed")).toBe(true);
  // Each parent took its children's ends under bounded input ids.
  const parents = [runId, ...iterations];
  const logs = await Promise.all(parents.map((id) => events(r, id)));
  for (const log of logs) {
    const ends = ofKind(log, "input.childEnded").map((e) => e.data);
    expect(ends.length).toBeGreaterThan(0);
    for (const end of ends) {
      expect(end.inputId).toMatch(/^_child-[0-9a-f]{16}$/u);
    }
  }
  await r.close();
  expect(r.errors).toEqual([]);
});

test("an agent started through the hub completes with its reply", async () => {
  const r = rig({
    directors: { [quickstartAgent.ref]: quickstartAgent },
    script: [say("hello from the worker")],
  });
  const runId = await start(r, quickstartAgent.ref, {
    type: "manual",
    payload: "hello",
  });
  await eventually(async () => (await status(r, runId)).status === "completed");
  const view = await status(r, runId);
  expect(refValue(view.output)).toBe("hello from the worker");
  // The hub wrote run.started alone; the worker's executor resolved the
  // director in the batch that decided the start.
  const [started, resolved] = await events(r, runId);
  expect(started?.actor.executorId).toBe("hub");
  expect(resolved).toMatchObject({
    kind: "director.resolved",
    actor: { executorId: EXEC },
    data: {
      directorRef: quickstartAgent.ref,
      directorHash: quickstartAgent.hash,
    },
  });
  expect(view.directorHash).toBe(quickstartAgent.hash);
  await r.close();
  await expectNoTokens(r);
});

test("a retry's timer is fired by the hub and the run completes", async () => {
  const r = rig({
    directors: { [quickstartAgent.ref]: quickstartAgent },
    script: [
      {
        message: "slow down",
        code: "rate-limited",
        retryable: true,
        retryAfterMs: 20,
      },
      say("hello after a retry"),
    ],
  });
  const runId = await start(r, quickstartAgent.ref, {
    type: "manual",
    payload: "hello",
  });
  await eventually(async () => (await status(r, runId)).status === "completed");
  expect(refValue((await status(r, runId)).output)).toBe("hello after a retry");
  const log = await events(r, runId);
  const set = ofKind(log, "timer.set").map((e) => e.data);
  const fired = ofKind(log, "input.timer").map((e) => e.data);
  expect(set).toHaveLength(1);
  expect(fired).toEqual(set.map(({ timerId }) => timerInput(timerId).data));
  await r.close();
  expect(r.errors).toEqual([]);
});

test("cancelling through the hub cancels the running child and grandchild", async () => {
  const stuck = hanging(wordCountTool);
  const r = rig({
    directors: DIRECTORS,
    script: SCRIPT,
    tools: [stuck.tool, publishTool([])],
  });
  const runId = await start(r, "tagline-review", TRIGGER);
  await stuck.called;
  const [iteration = ""] = await childrenOf(r, runId);
  const [agent = ""] = await childrenOf(r, iteration);
  const tree = [runId, iteration, agent];

  const cancelled = await r.call("POST", `/runs/${runId}/cancel`, {
    reason: "operator",
  });
  expect(cancelled.status).toBe(202);
  await eventually(async () => {
    const views = await Promise.all(tree.map((id) => status(r, id)));
    return views.every((view) => view.status === "cancelled");
  });
  const logs = await Promise.all(tree.slice(1).map((id) => events(r, id)));
  for (const log of logs) {
    const cancel = log.find((e) => e.kind === "input.cancel");
    expect(cancel?.data).toMatchObject({ origin: "parent" });
    // Only outcomes of calls that were in flight follow the terminal event.
    const decided = log.filter((e) => !e.kind.startsWith("outcome."));
    expect(decided.at(-1)?.kind).toBe("run.cancelled");
  }
  // The stuck tool's call is aborted and its outcome lands after the end.
  await eventually(async () =>
    (await events(r, agent)).some((e) => e.kind === "outcome.tools.run"),
  );
  const log = await events(r, agent);
  const ended = log.findIndex((e) => e.kind === "run.cancelled");
  const aborted = log.findIndex((e) => e.kind === "outcome.tools.run");
  expect(aborted).toBeGreaterThan(ended);
  expect(log[aborted]?.data).toMatchObject({
    result: { ok: false, error: { code: "aborted" } },
  });
  await r.close();
  expect(r.errors).toEqual([]);
  await expectNoTokens(r);
});
