// The same director in a runtime of one process and on a hub with a worker: each node
// returns from `run` at the same point, authorizes the same calls and
// forgets the same kept state after an erase.

import { expect, test } from "bun:test";
import { createHubClient, HubError } from "@corbits-experimental/core-client";
import {
  agent,
  Failed,
  memory,
  pending,
  runtime,
  tool,
} from "@corbits-experimental/core";
import { worker } from "@corbits-experimental/core-service";
import { plan } from "@corbits-experimental/core/plan";
import { scripted } from "@corbits-experimental/core/testing";
import {
  memoryHub,
  memoryPorts,
  OPERATOR,
} from "@corbits-experimental/core-tests-hub";
import {
  ofKind,
  toolResults,
  type Blobs,
  type Failure,
  type GateAnswer,
  type RunReport,
  type RunState,
  type ValueRef,
  createBlobsMemory,
} from "@corbits-experimental/core-protocol";
import { reach } from "./hub-support.ts";

test("a worker with no access port allows every call, as a runtime of one process does [port.access.default]", async () => {
  const clock = tool({ name: "clock", run: () => "noon" });
  const timer = agent({ name: "timer", instructions: "t", tools: [clock] });
  const inference = scripted([clock.calls(), "It is noon."]);
  const { hub } = memoryHub();
  await using _ = worker({
    ...reach(hub),
    uses: [timer],
    backoffMs: 5,
    inference,
  });
  const client = createHubClient(hub.connect(OPERATOR));
  await using local = runtime({ inference });
  const reports = await Promise.all([
    client.run(timer, { input: "time?" }),
    local.operator.run(timer, { input: "time?" }),
  ]);
  for (const report of reports) {
    expect(report.status).toBe("completed");
    expect(toolResults(report.state).map((r) => r.text)).toEqual(["noon"]);
  }
  const [far, near] = reports.map(({ runId }) => runId);
  const logs = await Promise.all([
    client.events(far!),
    local.operator.events(near!),
  ]);
  // What a decision matched says that nobody's rule allowed it.
  for (const log of logs) {
    const decided = ofKind(log, "outcome.access.decide");
    expect(decided.map(({ data }) => data.result)).toMatchObject([
      { ok: true, output: { matched: [{ grantId: "allow-all" }] } },
    ]);
  }
});

interface Node {
  begin(): Promise<RunReport<unknown>>;
  run(runId: string): Promise<RunReport<unknown>>;
  answer(gate: RunReport["gates"][number], answer: GateAnswer): Promise<void>;
}

// Runs to the gate, answers it, and runs to the end.
async function answered(node: Node): Promise<RunReport<unknown>[]> {
  const waiting = await node.begin();
  const [gate] = waiting.gates;
  if (gate) await node.answer(gate, { content: "yes" });
  return [waiting, await node.run(waiting.runId)];
}

test("a gate with a deadline leaves run waiting on its answer, on the hub and in a runtime of one process alike [readers.waiting-on#answer][readers.report.every-node][readers.settled.run-stops]", async () => {
  const ask = tool({ name: "ask", run: () => pending<string>("ok?") });
  const signoff = plan({ name: "signoff" }, (p) => {
    p.call("approve", ask, {}, { timeout: "1m" });
  });
  const { hub } = memoryHub();
  await using _ = worker({
    ...reach(hub),
    uses: [signoff],
    backoffMs: 5,
  });
  const client = createHubClient(hub.connect(OPERATOR));
  await using app = runtime();
  const local = app.operator;
  const runs = await Promise.all([
    answered({
      begin: () => client.run(signoff, { input: "x" }),
      run: (runId) => client.run(runId),
      answer: (gate, answer) => client.answer(gate, answer),
    }),
    answered({
      begin: () => local.run(signoff, { input: "x" }),
      run: (runId) => local.run(runId),
      answer: (gate, answer) => local.answer(gate, answer),
    }),
  ]);
  for (const [waiting, done] of runs) {
    expect(waiting?.waitingOn).toBe("answer");
    expect(waiting?.gates.map((gate) => gate.request)).toEqual(["ok?"]);
    expect([done?.status, done?.output]).toEqual([
      "completed",
      { approve: "yes" },
    ]);
  }
});

// What each node threw: the failure it carries, and its message.
function refusalOf(error: unknown): readonly [Failure, string] {
  if (error instanceof Failed) return [error.toJSON(), error.message];
  if (error instanceof HubError) return [error.failure, error.message];
  throw error;
}

test("a call the hub refuses throws a `HubError` whose `failure` is the `Failure`, code and message, that the `Failed` of a runtime of one process carries for the same mistake, and whose message is the same words; `client.run` given `{ ref }` runs the director the ref names [input.push.every-node][client.refusal.failure][hub.refusal.words][client.run.start]", async () => {
  const chat = agent({ name: "chat", instructions: "c" });
  const { hub } = memoryHub();
  await using _ = worker({
    ...reach(hub),
    uses: [chat],
    backoffMs: 5,
    inference: scripted(["Hi."]),
  });
  const client = createHubClient(hub.connect(OPERATOR));
  await using app = runtime({ inference: scripted(["Hi."]) });
  const local = app.operator;
  const onHub = await client.run({ ref: chat.ref }, { input: "hi" });
  expect(onHub).toMatchObject({ status: "completed", output: "Hi." });
  const onLocal = await local.run(chat, { input: "hi" });
  const refusals = await Promise.all([
    client.send(onHub.runId, "more").catch(refusalOf),
    local.send(onLocal.runId, "more").catch(refusalOf),
    client.send("nobody", "more").catch(refusalOf),
    local.send("nobody", "more").catch(refusalOf),
  ]);
  // What each said, the run's own id aside.
  const said = refusals.map((refusal, i) => {
    const runId = [onHub.runId, onLocal.runId][i] ?? "nobody";
    const words = JSON.stringify(refusal);
    return JSON.parse(words.replaceAll(runId, "<run>")) as unknown;
  });
  const ended = { code: "run-ended", message: "run <run> has ended" };
  expect(said[0]).toEqual([ended, ended.message]);
  expect(said[1]).toEqual(said[0]);
  const none = { code: "no-such-run", message: "no such run <run>" };
  expect(said[2]).toEqual([none, none.message]);
  expect(said[3]).toEqual(said[2]);
});

// A node that serves a run's state keeps it, its spilled values filled in,
// so it must drop what it kept once any of that content may be gone.
interface Erasing {
  state(): Promise<Pick<RunState, "status">>;
  erase(values?: ValueRef[]): Promise<unknown>;
}

const reader = agent({ name: "reader", instructions: "Read." });

// The hub with a worker, and a runtime of one process, each having run `reader`
// on a PIN to its end with every value spilled to its own `blobs()`.
async function bothNodes(
  blobs: () => Blobs,
): Promise<{ nodes: Erasing[]; [Symbol.asyncDispose](): Promise<void> }> {
  const spill = { over: 0 };
  const { hub } = memoryHub({
    spill,
    ports: { ...memoryPorts(), blobs: blobs() },
  });
  const working = worker({
    ...reach(hub),
    uses: [reader],
    backoffMs: 5,
    inference: scripted(["Read."]),
  });
  const client = createHubClient(hub.connect(OPERATOR));
  const app = runtime({
    spill,
    stores: { ...memory(), blobs: blobs() },
    inference: scripted(["Read."]),
  });
  const local = app.operator;
  const input = { input: "My PIN is 4921." };
  const onHub = (await client.run(reader, input)).runId;
  const onLocal = (await local.run(reader, input)).runId;
  return {
    nodes: [
      {
        state: async () => (await client.state(onHub)).state,
        erase: (values) => client.erase(onHub, values),
      },
      {
        state: () => local.state(onLocal),
        erase: (values) => local.erase(onLocal, values),
      },
    ],
    [Symbol.asyncDispose]: async () => {
      await working[Symbol.asyncDispose]();
      await app[Symbol.asyncDispose]();
    },
  };
}

// Deletes or closes what it is asked to and then fails, as a store that
// dies half way through either would; an erase of the whole run closes.
function failing(): Blobs {
  const blobs = createBlobsMemory();
  return {
    ...blobs,
    delete: async (req, signal) => {
      await blobs.delete(req, signal);
      throw new Error("blob store down");
    },
    close: async (req, signal) => {
      await blobs.close(req, signal);
      throw new Error("blob store down");
    },
  };
}

const trigger = [{ seq: 1, path: "/trigger/payload" }];

// The trigger as the node serves it before and after erasing it.
async function triggerErased(node: Erasing): Promise<unknown[]> {
  const before = (await node.state()).status.trigger?.payload;
  await node.erase(trigger);
  return [before, (await node.state()).status.trigger?.payload];
}

// Whether the node serves the PIN before and after an erase of the whole
// run, and whether that erase failed.
async function runErased(node: Erasing): Promise<Record<string, boolean>> {
  const before = JSON.stringify(await node.state()).includes("PIN is 4921");
  const failed = await node.erase().then(
    () => false,
    () => true,
  );
  const after = JSON.stringify(await node.state()).includes("PIN is 4921");
  return { before, failed, after };
}

test("after erasing a value its state holds, neither node serves it from the state it kept [erase.forget]", async () => {
  await using both = await bothNodes(createBlobsMemory);
  const [onHub, onLocal] = await Promise.all(both.nodes.map(triggerErased));
  expect({ onHub, onLocal }).toEqual({
    onHub: ["My PIN is 4921.", ""],
    onLocal: ["My PIN is 4921.", ""],
  });
});

test("after an erase that failed part way, neither node serves what it deleted from the state it kept [erase.forget]", async () => {
  await using both = await bothNodes(failing);
  const [onHub, onLocal] = await Promise.all(both.nodes.map(runErased));
  const kept = { before: true, failed: true, after: false };
  expect({ onHub, onLocal }).toEqual({ onHub: kept, onLocal: kept });
});
