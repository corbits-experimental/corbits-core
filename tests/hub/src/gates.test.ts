// Answering a gate through the client (rules `hub.gates.*`), and the open gates of a
// run's tree. What the gate routes answer is data (conformance
// hub/http-gates.jsonl).

import { expect, test } from "bun:test";
import type { RunId } from "@corbits-experimental/core-protocol";
import { createHubClient } from "@corbits-experimental/core-client";
import {
  ALICE,
  appendAs,
  call,
  live,
  memoryHub,
  start,
  OPERATOR,
  type TestHub,
} from "./index.ts";

async function gated(): Promise<TestHub & { runId: RunId }> {
  const testHub = memoryHub();
  const runId = await start(testHub.hub);
  await appendAs(testHub.hub, runId, [
    ["gate.opened", { gateId: "g1", type: "approval", request: { send: 1 } }],
  ]);
  return { ...testHub, runId };
}

test("an answer is pushed to the run's inbox as `input.answer { inputId, gateId, answer }`, its `inputId` one the hub minted and `answer.principal` the principal id of the token's holder, replacing the `principal` the body sent [gate.principal.authenticated][hub.answer.pushed][hub.auth.operator.recorded][gate.answered-by.http]", async () => {
  const { hub, ports, runId } = await gated();
  const [row] = await createHubClient(hub.connect(OPERATOR)).gates({
    runId,
  });
  expect(row?.gateId).toBe("g1");
  await createHubClient(hub.connect(ALICE)).answer(row, {
    decision: "approved",
    reason: "fine",
    principal: "mallory",
  });
  const [input] = await ports.inbox.pull({ runId, max: 10 }, live());
  expect(input).toMatchObject({
    kind: "input.answer",
    data: {
      inputId: expect.stringMatching(/^id-\d+$/u),
      gateId: "g1",
      answer: { decision: "approved", reason: "fine", principal: "alice" },
    },
  });
});

test("the open gates of every live run, or of one run's tree, are listed with their parent and director, and `GET /gates?runId=<id>` is 404 `no such run` for a run with no log [gate.open-gates.given][gate.open-gates.given.http][gate.open-gates.http][gate.open-gates.http][hub.gates.tree.no-run]", async () => {
  const { hub, runId } = await gated();
  const client = createHubClient(hub.connect(OPERATOR));
  const child = "child-1";
  await appendAs(hub, runId, [
    [
      "child.spawned",
      { childRunId: child, directorRef: "kid", input: { ref: "text:in" } },
    ],
  ]);
  await appendAs(hub, child, [
    ["gate.opened", { gateId: "g2", type: "answer", request: "name?" }],
  ]);
  const other = await client.start("p", { runId: "other" });
  await appendAs(hub, other, [
    ["gate.opened", { gateId: "g3", type: "answer", request: "?" }],
  ]);
  const tree = [
    expect.objectContaining({ runId, directorRef: "p", gateId: "g1" }),
    expect.objectContaining({
      runId: child,
      parentRunId: runId,
      directorRef: "kid",
      gateId: "g2",
      request: "name?",
    }),
  ];
  expect(await client.gates({ runId })).toEqual(tree);
  const listed = await call(hub, "GET", `/gates?runId=${runId}`);
  expect(listed).toEqual({ status: 200, body: tree });
  expect(await client.gates()).toEqual([
    ...tree,
    expect.objectContaining({ runId: other, directorRef: "p" }),
  ]);
  const { runs } = await client.runs();
  expect(runs.map((run) => [run.runId, run.openGates])).toEqual([
    [runId, 1],
    [child, 1],
    [other, 1],
  ]);
  await expect(client.gates({ runId: "nobody" })).rejects.toThrow(
    "no such run nobody",
  );
});
