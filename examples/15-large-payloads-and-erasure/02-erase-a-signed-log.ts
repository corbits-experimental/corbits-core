// Erasing a run's content keeps its evidence. With `erasable: true` every
// payload goes to the blob store, and a signed event names each one by a
// salted hash. The chain covers the event as stored, so it covers the hash
// and not the value. Erasing appends a record, `values.erased`, from which
// every value reads absent, then deletes the blobs. Every event before the
// record is unchanged, the log still verifies, and a reader finds each
// erased value listed as absent, not a silent gap.

import { createCryptoWebcrypto } from "@corbits-experimental/core-adapter-crypto-webcrypto";
import { createIntegritySha256 } from "@corbits-experimental/core-adapter-integrity-sha256";
import { agent } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";
import { readRun, verifyLog } from "@corbits-experimental/core-protocol";

const webcrypto = createCryptoWebcrypto();
const integrity = createIntegritySha256({
  crypto: webcrypto,
  signingKey: await webcrypto.generateSigningKeyPair(),
});
const schemes = [integrity];
const trusted = [integrity.key];

const confidant = agent({ name: "confidant", instructions: "Listen." });
await using app = testRuntime({
  integrity,
  erasable: true,
  replies: ["Your secret is safe."],
});
const run = await app.start(confidant, "My PIN is 4921.");
console.log((await run.settled()).status); // "completed"

const storedBeforeErase = await run.log({ stored: true });
console.log((await verifyLog(storedBeforeErase, { schemes, trusted })).ok); // true
const wholeBeforeErase = await run.log();
console.log(JSON.stringify(wholeBeforeErase).includes("PIN is 4921")); // true

await app.operator.erase(run.id);
const storedAfterErase = await run.log({ stored: true });
const before = storedAfterErase.slice(0, -1);
console.log(JSON.stringify(before) === JSON.stringify(storedBeforeErase)); // true
console.log(storedAfterErase.at(-1)?.kind); // "values.erased"
console.log((await verifyLog(storedAfterErase, { schemes, trusted })).ok); // true

// Read whole again, the values are gone, and the read says which.
const wholeAfterErase = await run.log();
console.log(JSON.stringify(wholeAfterErase).includes("PIN is 4921")); // false
const readResult = readRun(wholeAfterErase);
const absentKinds = readResult.ok
  ? readResult.absent.map((value) => value.kind)
  : [];
console.log(absentKinds.slice(0, 2)); // ["run.started", "turn.appended"]
