// Two parties. Acme asks Globex's hub for work, and later anyone who holds
// only the log and its blobs can check who asked whom for what. Acme is a
// card of keys: Ed25519 through the crypto port and ML-DSA-65 through
// node:crypto. Its party id, the card's hash, is the run's `principal`. It
// signs its start's short fields, and the signatures travel in `sigs`, which
// Core carries and never reads. Globex's door is its hub's `authenticate`.
// Globex's key signs the log, and the door takes only parties in Globex's
// table, so a party that changes keys needs a new row. The convention is in
// the companion file.

import { createCryptoWebcrypto } from "@corbits-experimental/core-adapter-crypto-webcrypto";
import { createIntegritySha256 } from "@corbits-experimental/core-adapter-integrity-sha256";
import { agent, tool, type Event, ofKind } from "@corbits-experimental/core";
import { connect, hub, worker } from "@corbits-experimental/core-service";
import { sqlite } from "@corbits-experimental/core/sqlite";
import { scripted } from "@corbits-experimental/core/testing";
import {
  answers,
  byteStream,
  createBlobsMemory,
  fillEvents,
  readAll,
  SALT_BYTES,
  verifyLog,
  type DecisionEvent,
  type Proof,
} from "@corbits-experimental/core-protocol";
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

// Globex: a hub and a worker, its key signing the log. Its agent asks
// before it reserves.
const integrity = createIntegritySha256({
  crypto: webcrypto,
  signingKey: await webcrypto.generateSigningKeyPair(),
});
const globexKey = integrity.key ?? "";
const GLOBEX = idOf([globexKey]);
const reserve = tool({
  name: "reserve",
  description: "Reserve the stock.",
  approve: true,
  run: () => "Reserved.",
});
const quoter = agent({
  name: "quoter",
  instructions: "Quote.",
  tools: [reserve],
});
const hashOf = (ref: string) => (ref === quoter.ref ? quoter.hash : undefined);
using stores = sqlite(":memory:");
const gateEvent = async (runId: string, gateId: string) =>
  (await stores.logStore.read({ runId })).findLast(
    (event) => event.kind === "gate.opened" && event.data.gateId === gateId,
  )?.id;
// The parties Globex deals with, by party id: its door's table.
const customers = new Set<string>();
await using globex = hub({
  stores,
  operators: { op: { token: "op", erase: true } },
  workers: { worker: { token: "ex", serves: [quoter] } },
  authenticate: door(verifiers, GLOBEX, {
    gateEvent,
    hashOf,
    knows: (id) => customers.has(id),
  }),
  integrity,
  // Every payload is kept apart from the log, so erasing the run removes
  // all of it.
  erasable: true,
});
await using quoting = worker({
  hub: globex.url,
  token: "ex",
  uses: [quoter],
  inference: scripted([
    reserve.calls({}),
    "400 bolts at 40 EUR, reserved.",
    reserve.calls({}),
    "400 bolts at 41 EUR, reserved.",
  ]),
});
const app = connect({ hub: globex.url, token: "op" });
const { operator } = app;

// Acme is a hybrid card of two keys. It holds no token at Globex: its
// signatures are its credential.
const acme = party([
  ed25519(webcrypto, await webcrypto.generateSigningKeyPair()),
  mldsa65(),
]);
customers.add(acme.id);
const asAcme = connect({ hub: globex.url, token: "acme" }).operator;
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

// The agent wants to reserve. Acme signs its approval of the gate Globex
// opened, and names the gate by the event that opened it.
const run = app.open(quoter, runId);
const { id: gateId } = await run.gate("reserve");
const gateOpened = (await gateEvent(runId, gateId)) ?? "";
const approval = { decision: "approved", reason: "at 40 EUR" } as const;
const signedApproval = await answer(acme, GLOBEX, gateOpened, approval);
await asAcme.answer({ runId, gateId }, signedApproval);
console.log(await run.output()); // "400 bolts at 40 EUR, reserved."
const { status } = await run.state();
console.log(status.principal === acme.id); // true
// The director was handed the input with its salt, and the answer without
// its signatures, which the log keeps for a reader.
console.log(Object.keys(status.trigger?.payload as object)); // ["input", "salt"]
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
    const held = await stores.blobs.get(req);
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
await using initech = hub({
  stores: sqlite(":memory:"),
  workers: {},
  authenticate: door(verifiers, idOf(["ed25519-initech"]), {
    gateEvent,
    hashOf,
    knows: () => false,
  }),
});
const asAcmeAtInitech = connect({ hub: initech.url, token: "acme" }).operator;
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
const newRun = app.open(quoter, newRunId);
const { id: newGateId } = await newRun.gate("reserve");
const newGate = { runId: newRunId, gateId: newGateId };
const newOpened = (await gateEvent(newRunId, newGateId)) ?? "";
const oldKeysAnswer = await answer(acme, GLOBEX, newOpened, approval);
console.log(await refusalOf(asAcme.answer(newGate, oldKeysAnswer))); // "it is from a party this node does not deal with"
const newKeysAnswer = await answer(newAcme, GLOBEX, newOpened, approval);
await asAcme.answer(newGate, newKeysAnswer);
console.log(await newRun.output()); // "400 bolts at 41 EUR, reserved."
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
