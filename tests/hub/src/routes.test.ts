import { expect, test } from "bun:test";
import { createHubClient, HubError } from "@corbits-experimental/core-client";
import type { Hub } from "@corbits-experimental/core-hub";
import type { RunId } from "@corbits-experimental/core-protocol";
import { call, live, memoryHub, memoryPorts, OPERATOR } from "./index.ts";

const TRIGGER = { type: "manual", payload: { hello: "world" } };

async function startRun(hub: Hub): Promise<RunId> {
  const { status, body } = await call<{ runId: RunId }>(hub, "POST", "/runs", {
    directorRef: "greeter",
    trigger: TRIGGER,
  });
  expect(status).toBe(201);
  return body.runId;
}

test("a client made from `hub.connect(token)` reaches a hub in the same process: `state` resolves the run's `RunReport<ServedState>`, `events` its events, `view` the view it names, and a view that is none is 404 `no such view` [op.operator.report][client.state][client.create.in-process][op.started.http][op.runs-page.http][op.operator.report.http][view.names.http][hub.view.named][hub.answers.own#no-such-view]", async () => {
  const { hub } = memoryHub();
  const client = createHubClient(hub.connect(OPERATOR));
  const runId = await client.start("greeter", { input: { hello: "world" } });
  expect(await client.state(runId)).toMatchObject({
    runId,
    status: "running",
    gates: [],
    state: { head: 1 },
  });
  expect((await client.events(runId)).map((e) => e.seq)).toEqual([1]);
  expect(await client.view(runId, "status")).toMatchObject({
    status: "running",
    trigger: TRIGGER,
  });
  const missing = await call(hub, "GET", `/runs/${runId}/nothing`);
  expect(missing).toEqual({ status: 404, body: { error: "no such view" } });
  const { runs } = await client.runs();
  expect(runs.map((r) => r.runId)).toEqual([runId]);
});

test("inputs and cancel reach the run's inbox, the hub minting input ids and stamping who sent them [hub.auth.operator.recorded][gate.principal.others][input.id.node-mints][input.id.send-mints][input.cancel-input.signature.http][op.operator.input-id.http]", async () => {
  const { hub, ports } = memoryHub();
  const client = createHubClient(hub.connect(OPERATOR));
  const runId = await startRun(hub);
  const signal = {
    kind: "input.signal",
    data: { inputId: "s1", signalName: "go", signalId: "s1", payload: 1 },
  } as const;
  await client.push(runId, signal);
  await client.send(runId, "hi");
  await client.cancel(runId, { reason: "enough", principal: "someone else" });
  const [pushed, sent, cancel] = await ports.inbox.pull(
    { runId, max: 10 },
    live(),
  );
  expect(pushed).toEqual({
    ...signal,
    data: { ...signal.data, principal: "operator" },
  });
  expect(sent).toMatchObject({
    kind: "input.message",
    data: { message: { content: "hi" }, principal: "operator" },
  });
  expect(sent?.data.inputId).toBeString();
  expect(cancel).toMatchObject({
    kind: "input.cancel",
    data: { reason: "enough", origin: "operator", principal: "operator" },
  });
});

test("an input the inbox refuses answers its refusal and is not queued [input.push.inbox-refusal]", async () => {
  const stores = memoryPorts();
  const { inbox } = stores;
  const { hub } = memoryHub({
    ports: {
      ...stores,
      inbox: {
        ...inbox,
        push: (req, signal) =>
          req.input.kind === "input.message"
            ? Promise.resolve({
                ok: false,
                error: { code: "denied", message: "unsigned" },
              })
            : inbox.push(req, signal),
      },
    },
  });
  const runId = await startRun(hub);
  const message = {
    kind: "input.message",
    data: { inputId: "m1", message: { content: "x" } },
  };
  expect(await call(hub, "POST", `/runs/${runId}/inputs`, message)).toEqual({
    status: 403,
    body: { error: "denied", detail: "unsigned" },
  });
  expect(await inbox.pull({ runId, max: 10 }, live())).toEqual([]);
});

test("the client rejects with the hub's refusal as `failureOf` reads it, and `answer(undefined, ...)` is refused with `no open gate to answer` [op.failure-of.client][client.refusal.hub-error][client.answer.no-gate]", async () => {
  const client = createHubClient(memoryHub().hub.connect(OPERATOR));
  const refused = client.state("nobody");
  await expect(refused).rejects.toBeInstanceOf(HubError);
  await expect(refused).rejects.toMatchObject({
    status: 404,
    error: "no such run",
    failure: { code: "no-such-run", message: "no such run nobody" },
  });
  const unauthorized = createHubClient(memoryHub().hub.connect("nope")).runs();
  // A 401 is no node procedure's refusal, so its Failure has no code.
  const failure = { message: "unauthorized (401)" };
  await expect(unauthorized).rejects.toHaveProperty("failure", failure);
  await expect(client.answer(undefined, { content: "6" })).rejects.toThrow(
    "no open gate to answer",
  );
});
