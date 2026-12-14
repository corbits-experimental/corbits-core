// Signatures that leave an event no room (rules `run.sigs.*`),
// 320 KB of them, refused on each route that takes them. That the routes
// keep sigs beside the authenticated `principal` is data (conformance
// hub/http-inputs.jsonl).

import { expect, test } from "bun:test";
import { appendAs, call, memoryHub, start } from "./index.ts";

test("a start, a cancel, an answer and an input whose sigs leave an event no room are each refused 413, the start saying its sigs never leave the log, whatever the blob store [run.sigs.too-large][run.start.requested.too-large][run.start.requested.answers#too-large][run.sigs.too-large.http]", async () => {
  const { hub } = memoryHub();
  const huge = Array.from({ length: 8 }, () => ({
    key: `slhdsa-${"A".repeat(88)}`,
    sig: "S".repeat(40_000),
  }));
  const started = await call(hub, "POST", "/runs", {
    directorRef: "p",
    trigger: { type: "manual", payload: null },
    sigs: huge,
  });
  expect(started.status).toBe(413);
  expect(JSON.stringify(started.body)).toContain(
    "its sigs never leave the log",
  );
  expect(JSON.stringify(started.body)).not.toContain(
    "blob store (ports.blobs)",
  );
  const runId = await start(hub);
  await appendAs(hub, runId, [
    ["gate.opened", { gateId: "g1", type: "approval", request: {} }],
  ]);
  const signal = {
    inputId: "s1",
    signalName: "go",
    signalId: "s1",
    payload: 1,
  };
  const posted = await Promise.all(
    [
      ["cancel", { reason: "enough", sigs: huge }],
      ["gates/g1/answer", { decision: "approved", sigs: huge }],
      ["inputs", { kind: "input.signal", data: { ...signal, sigs: huge } }],
    ].map(([route, body]) =>
      call(hub, "POST", `/runs/${runId}/${route}`, body),
    ),
  );
  expect(posted.map((answer) => answer.status)).toEqual([413, 413, 413]);
});
