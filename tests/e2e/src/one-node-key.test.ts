// A node that signs has one key, and only its door holds it (rules
// `integrity.door.*`): the hub links and proves every event it admits, a worker sends
// its events bare, and nothing the door did not admit carries the node's
// proof.

import { expect, test } from "bun:test";
import { createCryptoWebcrypto } from "@corbits-experimental/core-adapter-crypto-webcrypto";
import { createInferenceScripted } from "@corbits-experimental/core-adapter-inference-scripted";
import { createIntegritySha256 } from "@corbits-experimental/core-adapter-integrity-sha256";
import { createHubClient } from "@corbits-experimental/core-client";
import { verifyLog, type Event } from "@corbits-experimental/core-protocol";
import {
  call,
  EXECUTOR,
  memoryHub,
  OPERATOR,
  type TestHub,
} from "@corbits-experimental/core-tests-hub";
import { defineAgent } from "@corbits-experimental/core";
import { createWorker } from "@corbits-experimental/core-worker";
import { afterStart } from "./hub-support.ts";

const crypto = createCryptoWebcrypto();
const signingKey = await crypto.generateSigningKeyPair();
const signing = (): ReturnType<typeof createIntegritySha256> =>
  createIntegritySha256({ crypto, signingKey });
const NODE_KEY = signing().key ?? "";
const verifying = {
  schemes: [createIntegritySha256({ crypto })],
  trusted: [NODE_KEY],
};

const chat = defineAgent({ id: "chat", systemPrompt: "Chat." });

const append = (hub: TestHub["hub"], body: unknown, token = EXECUTOR) =>
  call(hub, "POST", "/ports/log-store/append", body, token);

// A run's `run.started` as an operator would copy it into another run.
const copyOf = (started: Event, runId: string) => {
  const { seq: _seq, ...event } = started;
  return { ...event, runId };
};

test("a signing hub seals what a worker that holds no key appends: every event carries the node's proof and the log verifies [integrity.key.worker-none]", async () => {
  const { hub } = memoryHub({ integrity: signing() });
  await using worker = createWorker({
    ...hub.connect(EXECUTOR),
    directors: [chat],
    backoffMs: 5,
    ports: { inference: createInferenceScripted({ script: ["Hi."] }) },
  });
  const client = createHubClient(hub.connect(OPERATOR));
  const { runId, status } = await client.run(chat, { input: "hi" });
  expect(status).toBe("completed");
  const events = await client.events(runId, { stored: true });
  expect(new Set(events.map((e) => e.proof?.key))).toEqual(new Set([NODE_KEY]));
  expect((await verifyLog(events, verifying)).ok).toBe(true);
});

test("an executor's append that carries prev or proof is refused, so a proven event of one run is never replayed into another", async () => {
  const { hub } = memoryHub({ integrity: signing() });
  const client = createHubClient(hub.connect(OPERATOR));
  const runId = await client.start("anything", { input: "hi" });
  const { started, resolved } = await afterStart(hub, runId);
  const proven = await signing().seal(started, resolved);
  const lease = proven[0]?.actor.lease;
  const refused = await append(hub, {
    runId,
    expectedSeq: 1,
    lease,
    events: proven,
  });
  expect(refused).toEqual({
    status: 403,
    body: {
      error: "forbidden",
      detail:
        "events[0] (director.resolved) carries prev and proof: the node seals its logs, so send events without prev or proof",
    },
  });
});

test("an executor's bare append is sealed and answered with the head alone, and its retry the same [integrity.door.answer]", async () => {
  const { hub, ports } = memoryHub({ integrity: signing() });
  const runId = await createHubClient(hub.connect(OPERATOR)).start("anything", {
    input: "hi",
  });
  const { resolved, append: bare } = await afterStart(hub, runId);
  expect(await bare(resolved)).toEqual({ ok: true, head: 2 });
  expect(await bare(resolved)).toEqual({ ok: true, head: 2 });
  const stored = await ports.logStore.read({ runId });
  expect(stored.map((e) => e.proof?.key)).toEqual([NODE_KEY, NODE_KEY]);
  expect((await verifyLog(stored, verifying)).ok).toBe(true);
});

// An operator's raw append, on `hub`, of a `run.started` copied bare from
// a run it started.
async function runStarted(hub: TestHub["hub"]) {
  const runId = await createHubClient(hub.connect(OPERATOR)).start("anything", {
    input: "hi",
  });
  const [started] = await createHubClient(hub.connect(OPERATOR)).events(runId, {
    stored: true,
  });
  const {
    prev: _prev,
    proof: _proof,
    ...bare
  } = copyOf(started as Event, "intruder");
  return append(
    hub,
    { runId: "intruder", expectedSeq: 0, lease: 1, events: [bare] },
    OPERATOR,
  );
}

test("an operator's raw append of events is refused 403 on a signing hub, and linked and taken on a hub that signs nothing [integrity.seals.node-only][op.door.operator-append]", async () => {
  const signed = memoryHub({ integrity: signing() });
  expect(await runStarted(signed.hub)).toMatchObject({
    status: 403,
    body: { error: "forbidden" },
  });
  expect(await signed.ports.logStore.head({ runId: "intruder" })).toBe(0);
  const unsigned = memoryHub({ integrity: createIntegritySha256({ crypto }) });
  expect((await runStarted(unsigned.hub)).body).toEqual({ ok: true, head: 1 });
  const [linked] = await unsigned.ports.logStore.read({ runId: "intruder" });
  expect(linked?.prev).toStartWith("sha256-");
});
