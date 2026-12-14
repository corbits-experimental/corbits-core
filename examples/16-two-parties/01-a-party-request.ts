// Two parties. Acme asks Globex's hub for work, and later anyone who holds
// only the log and its blobs can check who asked whom for what. Acme is a
// card of keys: Ed25519 through the crypto port and ML-DSA-65 through
// node:crypto. Its party id, the card's hash, is the run's `principal`. It
// signs its start's short fields, and the signatures travel in `sigs`, which
// Core carries and never reads. Globex's door is its hub's `authenticate`.
// Globex's key signs the log, and the door takes only parties in Globex's
// table, so a party that changes keys needs a new row. The convention is in
// the companion file.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAccessStatic } from "@corbits-experimental/core-adapter-access-static";
import { createBlobsFs } from "@corbits-experimental/core-adapter-blobs-fs";
import { createCryptoWebcrypto } from "@corbits-experimental/core-adapter-crypto-webcrypto";
import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import { createInferenceScripted } from "@corbits-experimental/core-adapter-inference-scripted";
import { createIntegritySha256 } from "@corbits-experimental/core-adapter-integrity-sha256";
import { createLeaseMemory } from "@corbits-experimental/core-adapter-lease-memory";
import { createLogStoreMemory } from "@corbits-experimental/core-adapter-log-store-memory";
import { createHubClient } from "@corbits-experimental/core-client";
import { createHub } from "@corbits-experimental/core-hub";
import { callTool, defineTool } from "@corbits-experimental/core-local";
import {
  answers,
  byteStream,
  createBlobsMemory,
  fillEvents,
  ofKind,
  readAll,
  SALT_BYTES,
  verifyLog,
  type DecisionEvent,
  type Event,
  type Proof,
} from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";
import { createWorker } from "@corbits-experimental/core-worker";
import {
  verifiersFor,
  answer,
  answerProblem,
  door,
  ed25519,
  INPUT,
  inputHash,
  mldsa65,
  idOf,
  party,
  request,
  requestProblem,
} from "./01-a-party-request.party.ts";

const webcrypto = createCryptoWebcrypto();
const verifiers = verifiersFor(webcrypto);

// Globex: a hub with a blob store and a worker, its key signing the log.
const integrity = createIntegritySha256({
  crypto: webcrypto,
  signingKey: await webcrypto.generateSigningKeyPair(),
});
const globexKey = integrity.key ?? "";
const GLOBEX = idOf([globexKey]);
const reserve = defineTool({
  name: "reserve",
  description: "Reserve the stock.",
  handler: () => "Reserved.",
});
const quoter = defineAgent({
  id: "quoter",
  systemPrompt: "Quote.",
  tools: [reserve],
});
const hashOf = (ref: string) => (ref === quoter.ref ? quoter.hash : undefined);
const logStore = createLogStoreMemory();
const blobDir = mkdtempSync(join(tmpdir(), "intx-parties-"));
const blobs = createBlobsFs({ dir: blobDir });
const gateEvent = async (runId: string, gateId: string) =>
  (await logStore.read({ runId })).findLast(
    (event) => event.kind === "gate.opened" && event.data.gateId === gateId,
  )?.id;
// The parties Globex deals with, by party id: its door's table.
const customers = new Set<string>();
await using hub = createHub({
  ports: {
    logStore,
    lease: createLeaseMemory(),
    inbox: createInboxMemory(),
    blobs,
  },
  tokens: {
    operator: [{ id: "op", token: "op", erase: true }],
    executor: [{ id: "worker", token: "ex", serves: ["*"] }],
  },
  authenticate: door(verifiers, GLOBEX, {
    gateEvent,
    hashOf,
    knows: (id) => customers.has(id),
  }),
  integrity,
  // Every payload moves out of the log, so erasing the run removes all of it.
  spill: { over: 0 },
});
await using worker = createWorker({
  ...hub.connect("ex"),
  directors: [quoter],
  ports: {
    inference: createInferenceScripted({
      script: [
        callTool("reserve"),
        "400 bolts at 40 EUR, reserved.",
        callTool("reserve"),
        "400 bolts at 41 EUR, reserved.",
      ],
    }),
    access: createAccessStatic({
      rules: [{ action: "tool:reserve", resource: "*", decision: "ask" }],
    }),
  },
});
const operator = createHubClient(hub.connect("op"));

// Acme is a hybrid card of two keys. It holds no token at Globex: its
// signatures are its credential.
const acme = party([
  ed25519(webcrypto, await webcrypto.generateSigningKeyPair()),
  mldsa65(),
]);
customers.add(acme.id);
const asAcme = createHubClient(hub.connect("acme"));
const inAMinute = new Date(Date.now() + 60_000).toISOString();
const job = { to: GLOBEX, directorRef: "quoter", input: "Quote 400 M8 bolts." };
// Acme pins the version of the quoter it asks for. Without `hash` it would
// ask for whatever version Globex runs.
const signedRequest = await request(acme, {
  ...job,
  hash: quoter.hash,
  until: inAMinute,
});
console.log(acme.id.length); // 77
console.log(signedRequest.sigs.map((proof) => proof.sig.length)); // [88, 4412]
const runId = await asAcme.start("quoter", signedRequest);
console.log(runId === signedRequest.runId); // true

// Globex's agent asks before it reserves. Acme signs its approval of the
// gate Globex opened, and names the gate by the event that opened it.
const [gate] = (await operator.run(runId)).gates;
const gateOpened = (await gateEvent(runId, gate?.gateId ?? "")) ?? "";
const approval = { decision: "approved", reason: "at 40 EUR" } as const;
await asAcme.answer(gate, await answer(acme, GLOBEX, gateOpened, approval));
const quoted = await operator.run(runId);
console.log(quoted.output); // "400 bolts at 40 EUR, reserved."
console.log(quoted.state.status.principal === acme.id); // true
// The director was handed the input with its salt, and the answer without
// its signatures, which the log keeps for a reader.
console.log(Object.keys(quoted.state.status.trigger?.payload as object)); // ["input", "salt"]
const [answered] = answers(await operator.events(runId));
console.log(answered?.answer.principal === acme.id); // true
console.log(Object.keys(answered?.answer ?? {})); // ["decision", "reason", "principal"]

// An export: the log as stored and the blobs it names. A reader holds only
// that, Globex's key, and its own table of display names.
const names: Record<string, string> = { [acme.id]: "acme" };
async function exportRun(exportedRunId: string): Promise<string> {
  const stored = await operator.events(exportedRunId, { stored: true });
  const named = new Set(
    stored.flatMap((e) => e.blobs ?? []).map((b) => b.blob),
  );
  // As stored, salt and all, so the reader can check each name.
  const read = [...named].map(async (blob) => {
    const req = { runId: exportedRunId, blob, stored: true as const };
    const held = await blobs.get(req);
    return held ? [[blob, (await readAll(held.bytes)).toBase64()]] : [];
  });
  const heldBlobs = Object.fromEntries((await Promise.all(read)).flat());
  return JSON.stringify({ stored, blobs: heldBlobs });
}

async function readExport(file: string, nodeKey: string) {
  const { stored, blobs: heldBlobs } = JSON.parse(file) as {
    stored: Event[];
    blobs: Record<string, string>;
  };
  const nodeId = idOf([nodeKey]);
  const schemes = [integrity];
  const chain = (await verifyLog(stored, { schemes, trusted: [nodeKey] })).ok;
  const storedRunId = stored[0]?.runId ?? "";
  // The blobs put back as stored, so each keeps the name the log knows.
  const copied = createBlobsMemory();
  const copies = Object.values(heldBlobs).map((base64) => {
    const bytes = Uint8Array.fromBase64(base64);
    const size = bytes.length - SALT_BYTES;
    const copy = { size, bytes: byteStream(bytes), stored: true as const };
    return copied.put({ runId: storedRunId, ...copy });
  });
  await Promise.all(copies);
  const { events, absent } = await fillEvents(copied, storedRunId, stored);
  const start = events[0] as DecisionEvent<"run.started">;
  const asked =
    (await requestProblem(verifiers, start.data, nodeId, start.at)) ?? "holds";
  const input = absent.some((value) => value.seq === 1)
    ? "erased"
    : inputHash(start.data.trigger.payload) === start.data.labels?.[INPUT];
  const [answerEvent] = ofKind(events, "input.answer");
  const opened = ofKind(events, "gate.opened")[0]?.id ?? "";
  const approved =
    answerEvent &&
    ((await answerProblem(
      verifiers,
      answerEvent.data.answer,
      opened,
      nodeId,
    )) ??
      "holds");
  const who = names[start.data.principal ?? ""] ?? start.data.principal;
  return { chain, who, asked, input, approved };
}
console.log(await readExport(await exportRun(runId), globexKey)); // {"chain":true,"who":"acme","asked":"holds","input":true,"approved":"holds"}
await operator.erase(runId);
const erased = await exportRun(runId);
console.log(await readExport(erased, globexKey)); // {"chain":true,"who":"acme","asked":"holds","input":"erased","approved":"holds"}

// What the door refuses, saying why.
const refusalOf = (call: Promise<unknown>) =>
  call.then(
    () => "started",
    (error: Error) => error.message,
  );
const [ed25519Sig, mldsaSig] = signedRequest.sigs as [Proof, Proof];
const { sig } = ed25519Sig;
const flippedSig = `${sig.startsWith("A") ? "B" : "A"}${sig.slice(1)}`;
const forgedSigs = [{ ...ed25519Sig, sig: flippedSig }, mldsaSig];
const forged = { ...signedRequest, sigs: forgedSigs };
console.log(await refusalOf(asAcme.start("quoter", forged))); // "its ed25519 signature does not hold"
const stripped = { ...signedRequest, sigs: [ed25519Sig] };
console.log(await refusalOf(asAcme.start("quoter", stripped))); // "principal is not the party whose keys signed"
const anHourAgo = new Date(Date.now() - 3_600_000).toISOString();
const stale = await request(acme, { ...job, until: anHourAgo });
console.log(await refusalOf(asAcme.start("quoter", stale))); // "it had expired"
const unknownVersion = { ...job, hash: "sha256-another", until: inAMinute };
const otherVersion = await request(acme, unknownVersion);
console.log(await refusalOf(asAcme.start("quoter", otherVersion))); // "it names a version of quoter this node does not run"
await using initech = createHub({
  ports: {
    logStore: createLogStoreMemory(),
    lease: createLeaseMemory(),
    inbox: createInboxMemory(),
  },
  authenticate: door(verifiers, idOf(["ed25519-initech"]), {
    gateEvent,
    hashOf,
    knows: () => false,
  }),
});
const asAcmeAtInitech = createHubClient(initech.connect("acme"));
console.log(await refusalOf(asAcmeAtInitech.start("quoter", signedRequest))); // "it is for another party"

// The same signed request again is refused while its run's log is kept,
// and after the run is deleted too, because a node uses a run id once.
// Neither Acme nor the door has to remember anything for this.
const startAgain = () => refusalOf(asAcme.start("quoter", signedRequest));
console.log((await startAgain()).replace(runId, "<id>")); // "run <id> already exists"
await operator.delete(runId);
console.log((await startAgain()).replace(runId, "<id>")); // "run <id> was deleted: a run id is used once"

// Acme changes its keys. New keys are a new party id, which Acme gives
// Globex the way it gave the first. Globex adds the new row and drops the
// old one, so the old keys stop counting here at once. That the two ids are
// one party is the word of Globex's table and the reader's, never the log's.
const newAcme = party([
  ed25519(webcrypto, await webcrypto.generateSigningKeyPair()),
  mldsa65(),
]);
console.log(newAcme.id === acme.id); // false
customers.add(newAcme.id);
customers.delete(acme.id);
const newRunId = await asAcme.start(
  "quoter",
  await request(newAcme, { ...job, until: inAMinute }),
);
const [newGate] = (await operator.run(newRunId)).gates;
const newOpened = (await gateEvent(newRunId, newGate?.gateId ?? "")) ?? "";
const oldKeysAnswer = await answer(acme, GLOBEX, newOpened, approval);
console.log(await refusalOf(asAcme.answer(newGate, oldKeysAnswer))); // "it is from a party this node does not deal with"
const newKeysAnswer = await answer(newAcme, GLOBEX, newOpened, approval);
await asAcme.answer(newGate, newKeysAnswer);
console.log((await operator.run(newRunId)).output); // "400 bolts at 41 EUR, reserved."
const oldKeysRequest = await request(acme, { ...job, until: inAMinute });
console.log(await refusalOf(asAcme.start("quoter", oldKeysRequest))); // "it is from a party this node does not deal with"
// A reader keeps every row it had: old logs were signed under the old id.
names[newAcme.id] = "acme";
const exports = [erased, await exportRun(newRunId)];
console.log(
  await Promise.all(
    exports.map(async (file) => (await readExport(file, globexKey)).who),
  ),
); // ["acme","acme"]
rmSync(blobDir, { recursive: true });
