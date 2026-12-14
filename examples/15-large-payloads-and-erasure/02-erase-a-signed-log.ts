// Erasing a run's content keeps its evidence. With `spill: { over: 0 }`
// every payload goes to the blob store, and a signed event names each one
// by a salted hash. The chain covers the event as stored, so it covers the
// hash and not the value. Erasing appends a record, `values.erased`, from
// which every value reads absent, then deletes the blobs. Every event
// before the record is unchanged, the log still verifies, and a reader
// finds each erased value listed as absent, not a silent gap.

import { createCryptoWebcrypto } from "@corbits-experimental/core-adapter-crypto-webcrypto";
import { createIntegritySha256 } from "@corbits-experimental/core-adapter-integrity-sha256";
import { createLocalRuntime } from "@corbits-experimental/core-local";
import { readRun, verifyLog } from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";

const webcrypto = createCryptoWebcrypto();
const integrity = createIntegritySha256({
  crypto: webcrypto,
  signingKey: await webcrypto.generateSigningKeyPair(),
});
const schemes = [integrity];
const trusted = [integrity.key];

const agent = defineAgent({ id: "confidant", systemPrompt: "Listen." });
await using runtime = createLocalRuntime({
  integrity,
  spill: { over: 0 },
  script: ["Your secret is safe."],
});
const { runId, status } = await runtime.run(agent, {
  input: "My PIN is 4921.",
});
console.log(status); // "completed"

const storedBeforeErase = await runtime.events(runId, { stored: true });
console.log((await verifyLog(storedBeforeErase, { schemes, trusted })).ok); // true
const wholeBeforeErase = await runtime.events(runId);
console.log(JSON.stringify(wholeBeforeErase).includes("PIN is 4921")); // true

await runtime.erase(runId);
const storedAfterErase = await runtime.events(runId, { stored: true });
const before = storedAfterErase.slice(0, -1);
console.log(JSON.stringify(before) === JSON.stringify(storedBeforeErase)); // true
console.log(storedAfterErase.at(-1)?.kind); // "values.erased"
console.log((await verifyLog(storedAfterErase, { schemes, trusted })).ok); // true

// Read whole again, the values are gone, and the read says which.
const wholeAfterErase = await runtime.events(runId);
console.log(JSON.stringify(wholeAfterErase).includes("PIN is 4921")); // false
const readResult = readRun(wholeAfterErase);
const absentKinds = readResult.ok
  ? readResult.absent.map((value) => value.kind)
  : [];
console.log(absentKinds.slice(0, 2)); // ["run.started", "turn.appended"]
