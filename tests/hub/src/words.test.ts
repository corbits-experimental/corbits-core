// This hub's own words: the `detail` of each problem a conformance row
// matches by status and code alone (hub/http-*.jsonl). Another hub may word
// them otherwise; these pin the reference's.

import { expect, test } from "bun:test";
import {
  acquire,
  appendAs,
  call,
  event,
  EXECUTOR,
  memoryHub,
  OPERATOR,
  start,
} from "./index.ts";

const TRIGGER = { type: "manual", payload: null };

const detailOf = async (
  answer: Promise<{ body?: { detail?: string } }>,
): Promise<string | undefined> => (await answer).body?.detail;

test("an unknown run, a bad id and a bad body are worded as the parser and the hub say [hub.problem.default-words]", async () => {
  const { hub } = memoryHub();
  expect(await detailOf(call(hub, "GET", "/runs/nobody"))).toBe(
    "no such run nobody",
  );
  expect(await detailOf(call(hub, "GET", "/runs/no%20body"))).toStartWith(
    "run id: must be matched by",
  );
  expect(
    await detailOf(call(hub, "POST", "/runs", { directorRef: "a b" })),
  ).toBe(
    'directorRef must be a name: lowercase letters, digits and -, in segments joined by /, at most 100 characters (was "a b"); trigger must be an object (was missing)',
  );
  const runId = await start(hub);
  const cancel = { kind: "input.cancel", data: { inputId: "x" } };
  expect(
    await detailOf(call(hub, "POST", `/runs/${runId}/inputs`, cancel)),
  ).toStartWith("input: data.origin must be");
});

test("a retried start, an unexplained cancel and an ended run are worded as the hub says [hub.problem.default-words]", async () => {
  const { hub } = memoryHub();
  const mine = { directorRef: "p", trigger: TRIGGER, runId: "mine" };
  await call(hub, "POST", "/runs", mine);
  expect(await detailOf(call(hub, "POST", "/runs", mine))).toBe(
    "run mine already exists",
  );
  const runId = await start(hub);
  const cancel = (reason: string) =>
    detailOf(call(hub, "POST", `/runs/${runId}/cancel`, { reason }));
  expect(await cancel("")).toBe("reason must be non-empty");
  await appendAs(hub, runId, [["run.completed", {}]]);
  expect(await cancel("again")).toBe(`run ${runId} has ended`);
});

test("a label filter contradicting a scoped caller's scope is worded by the label [hub.problem.default-words]", async () => {
  const { hub } = memoryHub({
    authenticate: ({ token }) =>
      token === "gus" ? { id: "gus", scope: { tenant: "globex" } } : undefined,
  });
  const asked = call<{ detail?: string }>(
    hub,
    "GET",
    "/runs?label.tenant=acme",
    undefined,
    "gus",
  );
  expect(await detailOf(asked)).toBe("label tenant is globex for this caller");
});

test("a bad query, a bad pool and a module the run does not declare are worded as the hub says [hub.problem.default-words]", async () => {
  const { hub } = memoryHub();
  const runId = await start(hub);
  expect(await detailOf(call(hub, "GET", "/runs?order=sideways"))).toBe(
    "order must be oldest or newest",
  );
  expect(await detailOf(call(hub, "GET", "/runs?live=maybe"))).toBe(
    "live must be true or false",
  );
  expect(
    await detailOf(call(hub, "GET", `/runs/${runId}/events?from=0`)),
  ).toContain("from");
  const pool = { directorRef: "p", trigger: TRIGGER, pool: "a b" };
  expect(await detailOf(call(hub, "POST", "/runs", pool))).toContain("pool");
  await appendAs(hub, runId, [["checkpoint", { message: "resolved" }]]);
  const settled = {
    kind: "input.payments:settled",
    data: { inputId: "payments:evt_1", data: { paid: true } },
  };
  expect(
    await detailOf(call(hub, "POST", `/runs/${runId}/inputs`, settled)),
  ).toBe(`run ${runId} declares no module payments`);
});

test("a refused transition is worded by the event it refuses [hub.problem.default-words]", async () => {
  const { hub } = memoryHub();
  const runId = await start(hub);
  const lease = await acquire(hub, runId);
  const resolved = { directorRef: "p", directorHash: "sha256-p" };
  const restart = { directorRef: "coder", trigger: TRIGGER };
  const events = [
    event(runId, lease, "director.resolved", resolved),
    event(runId, lease, "run.started", restart),
  ];
  const append = { runId, expectedSeq: 1, lease, events };
  const refused = call<{ detail?: string }>(
    hub,
    "POST",
    "/ports/log-store/append",
    append,
    EXECUTOR,
  );
  expect(await detailOf(refused)).toStartWith("events[1] (run.started): ");
});

test("a value a live run's state holds, and a body nested too deep, are worded as the hub says [hub.problem.default-words]", async () => {
  const { hub } = memoryHub({ spill: { over: 0 } });
  const pin = {
    directorRef: "p",
    trigger: { type: "manual", payload: "4921" },
  };
  const { body } = await call<{ runId: string }>(hub, "POST", "/runs", pin);
  const values = [{ seq: 1, path: "/trigger/payload" }];
  const erase = call<{ detail?: string }>(
    hub,
    "POST",
    `/runs/${body.runId}/erase`,
    { values },
  );
  expect(await detailOf(erase)).toContain(
    "its state holds seq 1 /trigger/payload",
  );
  const deep = `${"[".repeat(62)}${"]".repeat(62)}`;
  const nested = await hub.fetch(
    new Request("https://hub.test/runs", {
      method: "POST",
      headers: {
        authorization: `Bearer ${OPERATOR}`,
        "content-type": "application/json",
      },
      body: `{"directorRef":"p","trigger":{"type":"manual","payload":${deep}}}`,
    }),
  );
  const { detail } = (await nested.json()) as { detail?: string };
  expect(detail).toContain("deeper than 64");
});

test("a gate that is not open, or already answered, and a bad answer are worded as the hub says [hub.problem.default-words]", async () => {
  const { hub } = memoryHub();
  const runId = await start(hub);
  const opened = { gateId: "g1", type: "approval", request: {} };
  await appendAs(hub, runId, [["gate.opened", opened]]);
  const answer = (gateId: string, decision: string) =>
    detailOf(
      call(hub, "POST", `/runs/${runId}/gates/${gateId}/answer`, { decision }),
    );
  expect(await answer("g2", "approved")).toBe(
    `no open gate g2 on run ${runId}`,
  );
  expect(await answer("g1", "maybe")).toBe(
    'answer: decision must be "approved" or "denied" (was "maybe")',
  );
  await answer("g1", "approved");
  expect(await answer("g1", "approved")).toBe(
    `no open gate g1 on run ${runId}: an answer to it is already queued`,
  );
});

test("a start under a deleted run's id is worded as the hub says [hub.problem.default-words]", async () => {
  const { hub } = memoryHub();
  const r1 = { directorRef: "p", trigger: TRIGGER, runId: "r1" };
  await call(hub, "POST", "/runs", r1);
  await appendAs(hub, "r1", [["run.completed", {}]]);
  await call(hub, "DELETE", "/runs/r1");
  expect(await detailOf(call(hub, "POST", "/runs", r1))).toBe(
    "run r1 was deleted: a run id is used once",
  );
});

test("a claim of a format this hub does not read, or naming a key it does not know, is worded as the hub says [hub.problem.default-words][hub.claim.unfit.detail]", async () => {
  const { hub } = memoryHub();
  const priority = { format: 1, max: 1, priority: 1 };
  expect(
    await detailOf(call(hub, "POST", "/work/claim", priority, EXECUTOR)),
  ).toBe("priority must be removed");
  const unfit = { format: 2, max: 1 };
  expect(
    await detailOf(call(hub, "POST", "/work/claim", unfit, EXECUTOR)),
  ).toBe(
    "this hub reads format 1, and this worker writes format 2: upgrade the hub before its workers",
  );
});

test("a cancel naming a key it may not and an input naming no inputId are worded as the hub says [hub.problem.default-words]", async () => {
  const { hub } = memoryHub();
  const runId = await start(hub);
  const cancel = { reason: "enough", signatures: [] };
  expect(
    await detailOf(call(hub, "POST", `/runs/${runId}/cancel`, cancel)),
  ).toBe("signatures must be removed");
  const kind = "input.message";
  const input = { kind, data: { message: { content: "hi" } } };
  expect(
    await detailOf(call(hub, "POST", `/runs/${runId}/inputs`, input)),
  ).toBe(
    `input: ${kind} needs data.inputId, the event's id at its source, the same each time it is sent`,
  );
});
