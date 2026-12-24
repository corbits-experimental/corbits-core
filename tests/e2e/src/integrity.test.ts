// The default integrity scheme signing through the crypto adapter, and a
// chain a node seals across a hub's HTTP binding and a fork.

import { expect, test } from "bun:test";
import { createCryptoWebcrypto } from "@corbits-experimental/core-adapter-crypto-webcrypto";
import {
  createIntegritySha256,
  eventLink,
} from "@corbits-experimental/core-adapter-integrity-sha256";
import {
  appendAs,
  memoryHub,
  start,
} from "@corbits-experimental/core-tests-hub";
import {
  agent as agentOf,
  runtime as runtimeOf,
} from "@corbits-experimental/core";
import { scripted } from "@corbits-experimental/core/testing";
import {
  type Event,
  type NewEvent,
  verifyLog,
} from "@corbits-experimental/core-protocol";
import { integrityCases } from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { afterStart } from "./hub-support.ts";

const crypto = createCryptoWebcrypto();
const signingKey = await crypto.generateSigningKeyPair();
const signing = (): ReturnType<typeof createIntegritySha256> =>
  createIntegritySha256({ crypto, signingKey });

conformance(
  "integrity-sha256, signing",
  () => Promise.resolve({ port: signing() }),
  integrityCases,
);

test("a hub with a scheme seals, over HTTP, what an executor appends bare, and the run's log verifies [integrity.seals.all-appends][hub.shape.integrity]", async () => {
  const { hub, ports } = memoryHub({ integrity: createIntegritySha256() });
  const runId = await start(hub, "anything");
  const { resolved, append } = await afterStart(hub, runId);
  expect(await append(resolved)).toEqual({ ok: true, head: 2 });
  const events = await ports.logStore.read({ runId });
  const schemes = [createIntegritySha256()];
  expect((await verifyLog(events, { schemes })).ok).toBe(true);
});

test("a fork of a signed run copies each event under the new runId with its id and at kept, and the node's door seals the copy afresh for the new run: its proofs are not the original's and its log verifies, signed by whoever signed the original's [fork.copy.bare][fork.copy.sealed]", async () => {
  const agent = agentOf({
    name: "chat",
    instructions: "Chat.",
    conversation: true,
  });
  const integrity = signing();
  await using app = runtimeOf({
    inference: scripted(["One.", "Two."]),
    integrity,
  });
  const runtime = app.operator;
  const { runId } = await runtime.run(agent, { input: "a" });
  await runtime.send(runId, "b");
  await runtime.run(runId);
  const events = await runtime.events(runId);
  const through = events.findIndex((e) => e.kind === "input.message");
  const forkId = await runtime.fork(runId, { through });
  const copy = await runtime.events(forkId);
  const options = {
    schemes: [createIntegritySha256({ crypto })],
    trusted: [integrity.key ?? ""],
  };
  expect(copy.map((e) => e.runId)).toEqual(copy.map(() => forkId));
  const prefix = events.slice(0, through);
  expect(copy.map((e) => [e.id, e.at])).toEqual(
    prefix.map((e) => [e.id, e.at]),
  );
  for (const [i, event] of copy.entries()) {
    expect(event.proof).toBeDefined();
    expect(event.proof).not.toEqual(prefix[i]?.proof);
  }
  expect((await verifyLog(copy, options)).ok).toBe(true);
  // The fork goes on from the cut, sealed after the copied chain.
  await runtime.send(forkId, "c");
  await runtime.run(forkId);
  expect((await verifyLog(await runtime.events(forkId), options)).ok).toBe(
    true,
  );
});

test("a local runtime given `integrity` (`runtime({ integrity })`) seals its appends as a hub does: every event of a run, `run.started` and what its executor appends, is linked and proven by the scheme's key, and the log verifies [integrity.seals.all-appends]", async () => {
  const agent = agentOf({ name: "chat", instructions: "Chat." });
  const integrity = signing();
  await using app = runtimeOf({ inference: scripted(["One."]), integrity });
  const runtime = app.operator;
  const { runId } = await runtime.run(agent, { input: "a" });
  const events = await runtime.events(runId, { stored: true });
  expect(events.length).toBeGreaterThan(2);
  expect(events.map((e) => [typeof e.prev, e.proof?.key])).toEqual(
    events.map(() => ["string", integrity.key]),
  );
  const schemes = [createIntegritySha256({ crypto })];
  expect((await verifyLog(events, { schemes })).ok).toBe(true);
});

const bare = (id: string): NewEvent =>
  ({
    v: 1,
    runId: "run-1",
    id,
    at: "2026-12-09T10:00:00.000Z",
    actor: { lease: 1, executorId: "host" },
    kind: "run.started",
    data: { trigger: { type: "manual" }, directorRef: "d" },
  }) as NewEvent;

test("createIntegritySha256 makes the scheme whose id is sha256, and given a signingKey its key is the string ed25519- and the public key [port.integrity.sha256.create]", () => {
  expect(createIntegritySha256().id).toBe("sha256");
  expect(createIntegritySha256().key).toBeUndefined();
  expect(signing().id).toBe("sha256");
  expect(signing().key).toBe(`ed25519-${signingKey.publicKey}`);
});

test("given an Ed25519 signingKey and a crypto port, the sha256 scheme seals every event with proof { key: ed25519- and the public key, sig } [port.integrity.sha256.proof]", async () => {
  const sealed = await signing().seal(undefined, [bare("ev-1"), bare("ev-2")]);
  expect(sealed.map((e) => Object.keys(e.proof ?? {}).toSorted())).toEqual([
    ["key", "sig"],
    ["key", "sig"],
  ]);
  expect(sealed.map((e) => e.proof?.key)).toEqual([
    `ed25519-${signingKey.publicKey}`,
    `ed25519-${signingKey.publicKey}`,
  ]);
});

test("a proof's sig is the base64 Ed25519 signature, which crypto.verify takes, of the UTF-8 of intx-event: followed by the event's link, and of nothing else [port.integrity.sha256.proof.sig]", async () => {
  const [event] = await signing().seal(undefined, [bare("ev-1")]);
  if (event?.proof === undefined) throw new Error("no proof");
  const link = await eventLink(event);
  const signature = Uint8Array.fromBase64(event.proof.sig);
  const holds = (text: string): Promise<boolean> => {
    const content = new TextEncoder().encode(text);
    const publicKey = signingKey.publicKey;
    return crypto.verify({ publicKey, content, signature });
  };
  expect(await holds(`intx-event:${link}`)).toBe(true);
  expect(await holds(link)).toBe(false);
});

test("a hub given no integrity scheme writes events with no prev and no proof [port.integrity.unless-given]", async () => {
  const { hub, ports } = memoryHub();
  const runId = await start(hub, "anything");
  const events = await ports.logStore.read({ runId });
  expect(events.length).toBeGreaterThan(0);
  expect(events.filter((e) => "prev" in e || "proof" in e)).toEqual([]);
});

test("verifyLog given as `trusted` the node's current key and its earlier one accepts a log signed across the rotation, and given the current key alone refuses it at the first event the earlier key signed [integrity.key.trusted]", async () => {
  const earlier = createIntegritySha256({ crypto, signingKey });
  const rotated = await crypto.generateSigningKeyPair();
  const current = createIntegritySha256({ crypto, signingKey: rotated });
  const [first] = await earlier.seal(undefined, [bare("ev-1")]);
  const [second] = await current.seal(first, [bare("ev-2")]);
  const events = [first, second].map(
    (e, i) => Object.assign({ seq: i + 1 }, e) as Event,
  );
  const schemes = [createIntegritySha256({ crypto })];
  const signers = [earlier.key, current.key];
  expect(
    await verifyLog(events, { schemes, trusted: signers.toReversed() }),
  ).toEqual({ ok: true, scheme: "sha256", signers });
  expect(await verifyLog(events, { schemes, trusted: [current.key] })).toEqual({
    ok: false,
    seq: 1,
    reason: "seq 1: it is signed by a key not trusted",
  });
});

test("a hub with a scheme that signs links and proves every event it appends, an executor's, sent bare, its own `run.started` and that of the child it starts, each after the event before it: each log verifies [hub.shape.integrity][integrity.seals.store][integrity.seals.all-appends]", async () => {
  const { hub, ports } = memoryHub({ integrity: signing() });
  const runId = await start(hub, "parent");
  const spawn = { childRunId: "kid-1", directorRef: "kid" };
  await appendAs(hub, runId, [
    ["child.spawned", { ...spawn, input: { ref: "text:in" } }],
  ]);
  const logs = await Promise.all(
    [runId, "kid-1"].map((id) => ports.logStore.read({ runId: id })),
  );
  expect(logs.map((events) => events.map((e) => e.kind))).toEqual([
    ["run.started", "director.resolved", "child.spawned"],
    ["run.started"],
  ]);
  const sealed = logs.flat().map((e) => [typeof e.prev, typeof e.proof?.sig]);
  expect(sealed).toEqual(logs.flat().map(() => ["string", "string"]));
  const schemes = [signing()];
  const verified = await Promise.all(
    logs.map((events) => verifyLog(events, { schemes })),
  );
  expect(verified.map(({ ok }) => ok)).toEqual([true, true]);
});
