// Erasing one message from a conversation that goes on. With
// `spill: { over: 0 }` every value is in a blob, and `erase(runId, values)`
// deletes the blobs of only the values named, keeping the log. But a run
// that has not ended still holds its turns in its state, so erasing a
// turn's values is refused until a `turn.compacted` event replaces that
// turn. Here a layer made with `extend`
// (14-opening-up-the-agent/03-a-handoff-with-extend) appends one when it
// gets a `redact` signal. Then the values can go, the signed log still
// verifies, and the run answers on.

import { createCryptoWebcrypto } from "@corbits-experimental/core-adapter-crypto-webcrypto";
import { createIntegritySha256 } from "@corbits-experimental/core-adapter-integrity-sha256";
import { createLocalRuntime } from "@corbits-experimental/core-local";
import {
  ofKind,
  verifyLog,
  type Event,
} from "@corbits-experimental/core-protocol";
import { defineAgent, extend } from "@corbits-experimental/core";

const webcrypto = createCryptoWebcrypto();
const integrity = createIntegritySha256({
  crypto: webcrypto,
  signingKey: await webcrypto.generateSigningKeyPair(),
});

const clerk = defineAgent({
  id: "clerk",
  systemPrompt: "Note.",
  conversation: "open",
});
// On a `redact` signal, each turn it names is replaced by an "[erased]"
// turn of the same role.
const redactingClerk = extend(clerk, {
  id: "redact",
  decide: ({ state, cause, inner }) => {
    const input = cause.type === "input" ? cause.event : undefined;
    if (input?.kind !== "input.signal" || input.data.signalName !== "redact") {
      return inner();
    }
    const seqsToErase = input.data.payload as number[];
    return state.conversation
      .filter(({ seq }) => seqsToErase.includes(seq))
      .map(({ seq, turn }) => ({
        type: "append" as const,
        event: {
          kind: "turn.compacted" as const,
          data: {
            fromSeq: seq,
            toSeq: seq,
            compactor: "redact",
            reason: "erasure request",
            summary: [
              {
                ...turn,
                content: [{ type: "text" as const, text: "[erased]" }],
              },
            ],
          },
        },
      }));
  },
});

await using runtime = createLocalRuntime({
  integrity,
  spill: { over: 0 },
  script: ["Hello.", "Noted.", "Yes, still here."],
});
const { runId } = await runtime.run(redactingClerk, { input: "Hi." });
await runtime.send(runId, "My PIN is 4921.");
await runtime.run(runId);

// Every value holding the PIN, by seq and path.
const eventsHoldingPin = (events: readonly Event[]) =>
  events.filter((event) => JSON.stringify(event.data).includes("PIN is 4921"));
const pinEvents = eventsHoldingPin(await runtime.events(runId));
const pinValues = pinEvents.flatMap((event) =>
  (event.blobs ?? []).map(({ path }) => ({ seq: event.seq, path })),
);
console.log(pinValues.map((value) => `${String(value.seq)} ${value.path}`)); // ["10 /message/content", "11 /turn/content"]

const eraseOutcome = (erasing: Promise<void>) =>
  erasing.then(
    () => "erased",
    (error: Error) => error.message.replace(runId, "<id>"),
  );
console.log(await eraseOutcome(runtime.erase(runId, pinValues))); // "run <id> has not ended and its state holds seq 11 /turn/content: a turn is held until a turn.compacted covers it, an intent's input until its outcome, a gate's request until the gate clears, and the trigger and a workflow's or a module's values until the run ends"

const pinTurnSeq = ofKind(pinEvents, "turn.appended")[0]?.seq;
const redactSignal = {
  inputId: "r1",
  signalId: "r1",
  signalName: "redact",
  payload: [pinTurnSeq],
};
await runtime.push(runId, { kind: "input.signal", data: redactSignal });
await runtime.run(runId);
console.log(await eraseOutcome(runtime.erase(runId, pinValues))); // "erased"
console.log(eventsHoldingPin(await runtime.events(runId)).length); // 0

const stored = await runtime.events(runId, { stored: true });
const trusted = [integrity.key];
console.log((await verifyLog(stored, { schemes: [integrity], trusted })).ok); // true

await runtime.send(runId, "Are you still there?");
const { status, reply } = await runtime.run(runId);
console.log(status, reply); // "running Yes, still here."
