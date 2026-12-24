// Erasing one message from a conversation that goes on. With
// `erasable: true` every value is in a blob, and `operator.erase(id, values)`
// deletes the blobs of only the values named, keeping the log. But a run
// that has not ended still holds its turns in its state, so erasing a
// turn's values is refused until a `turn.compacted` event replaces that
// turn. Here a layer made with `extend`
// (14-opening-up-the-agent/03-a-handoff-with-extend) appends one when it
// gets a `redact` input. Then the values can go, the signed log still
// verifies, and the run answers on.

import { createCryptoWebcrypto } from "@corbits-experimental/core-adapter-crypto-webcrypto";
import { createIntegritySha256 } from "@corbits-experimental/core-adapter-integrity-sha256";
import {
  agent,
  defineModule,
  extend,
  ofKind,
  type,
  type Event,
} from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";
import { verifyLog } from "@corbits-experimental/core-protocol";

const webcrypto = createCryptoWebcrypto();
const integrity = createIntegritySha256({
  crypto: webcrypto,
  signingKey: await webcrypto.generateSigningKeyPair(),
});

const clerk = agent({
  name: "clerk",
  instructions: "Note.",
  conversation: true,
});
// What an operator pushes into the run: the turns to replace, by seq.
const erasure = defineModule({
  name: "erasure",
  inputs: { redact: type({ turns: "number[]" }) },
});
const { redact } = erasure.inputs;
// On a `redact` input, each turn it names is replaced by an "[erased]" turn
// of the same role.
const redactingClerk = extend(clerk, {
  id: "redact",
  modules: [erasure],
  decide: ({ state, cause, inner }) => {
    const asked = redact.read(cause);
    if (!asked) return inner();
    return state.conversation
      .filter(({ seq }) => asked.data.turns.includes(seq))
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

await using app = testRuntime({
  integrity,
  erasable: true,
  replies: ["Hello.", "Noted.", "Yes, still here."],
});
const chat = app.chat(redactingClerk);
await chat.send("Hi.");
await chat.send("My PIN is 4921.");
const { run } = chat;

// Every value holding the PIN, by seq and path.
const eventsHoldingPin = (events: readonly Event[]) =>
  events.filter((event) => JSON.stringify(event.data).includes("PIN is 4921"));
const pinEvents = eventsHoldingPin(await run.log());
const pinValues = pinEvents.flatMap((event) =>
  (event.blobs ?? []).map(({ path }) => ({ seq: event.seq, path })),
);
console.log(pinValues.map((value) => `${String(value.seq)} ${value.path}`)); // ["8 /message/content", "9 /turn/content"]

const eraseOutcome = () =>
  app.operator.erase(run.id, pinValues).then(
    () => "erased",
    (error: Error) => error.message.replace(run.id, "<id>"),
  );
console.log(await eraseOutcome()); // "run <id> has not ended and its state holds seq 9 /turn/content: a turn is held until a turn.compacted covers it, an intent's input until its outcome, a gate's request until the gate clears, and the trigger and a workflow's or a module's values until the run ends"

// `push` comes back once the run has taken the input, so the turn is
// replaced by then.
const turns = ofKind(pinEvents, "turn.appended").map(({ seq }) => seq);
await run.push(redact({ turns }, { id: "r1" }));
console.log(await eraseOutcome()); // "erased"
console.log(eventsHoldingPin(await run.log()).length); // 0

const stored = await run.log({ stored: true });
const trusted = [integrity.key];
console.log((await verifyLog(stored, { schemes: [integrity], trusted })).ok); // true

const reply = await chat.send("Are you still there?");
console.log((await run.state()).status.status, reply); // "running Yes, still here."
