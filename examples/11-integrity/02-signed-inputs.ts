// A message can be signed too, with nothing new in the protocol. The
// sender signs the message and puts the proof in its `payload`. A
// decorator in front of the inbox, built as in
// 08-swapping-adapters/03-decorate-a-port, takes a message only when the
// proof holds and is by the key of the person that `from` names. It
// refuses any other message as `denied`. It pushes the message it takes without the proof in the
// payload: the input records the person as its `principal` and the proof
// in its `sigs` instead. So the log keeps the proof beside the bytes it
// signs, and anyone can check the message again later.

import { createCryptoWebcrypto } from "@corbits-experimental/core-adapter-crypto-webcrypto";
import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import {
  proofHolds,
  signProof,
} from "@corbits-experimental/core-adapter-integrity-sha256";
import { canonicalJson } from "@corbits-experimental/core-adapter-kit";
import { createLocalRuntime } from "@corbits-experimental/core-local";
import {
  ofKind,
  parse,
  Proof,
  type InboundMessage,
  type Inbox,
  type KeyPair,
} from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";

const webcrypto = createCryptoWebcrypto();
const adaKeys = await webcrypto.generateSigningKeyPair();
const bobKeys = await webcrypto.generateSigningKeyPair();
const personByKey = new Map([[`ed25519-${adaKeys.publicKey}`, "ada"]]);

// The signature covers the whole message except its payload, where the
// proof goes.
const signedBytes = (message: InboundMessage): Uint8Array<ArrayBuffer> => {
  const { payload: _payload, ...signedPart } = message;
  return new TextEncoder().encode(canonicalJson(signedPart));
};
const signMessage = async (
  keys: KeyPair,
  message: InboundMessage,
): Promise<InboundMessage> => ({
  ...message,
  payload: { proof: await signProof(webcrypto, keys, signedBytes(message)) },
});

const verifyingInbox = (inbox: Inbox): Inbox => ({
  ...inbox,
  push: async (request, signal) => {
    const { input } = request;
    if (input.kind !== "input.message") return inbox.push(request, signal);
    const { message } = input.data;
    const proof = parse(Proof, message.payload?.["proof"]);
    const principal = proof.ok ? personByKey.get(proof.value.key) : undefined;
    const signedBySender =
      proof.ok &&
      principal !== undefined &&
      principal === message.from &&
      (await proofHolds(webcrypto, proof.value, signedBytes(message), signal));
    if (!signedBySender) {
      const reason = "the message is not signed by its sender";
      return { ok: false, error: { code: "denied", message: reason } };
    }
    const { payload: _proof, ...messageWithoutProof } = message;
    const data = {
      ...input.data,
      message: messageWithoutProof,
      principal,
      sigs: [proof.value],
    };
    return inbox.push({ ...request, input: { ...input, data } }, signal);
  },
});

const agent = defineAgent({
  id: "clerk",
  systemPrompt: "Note what Ada asks.",
  conversation: "open",
});
const inbox = verifyingInbox(createInboxMemory());
await using runtime = createLocalRuntime({
  ports: { inbox },
  script: ["Ready.", "Noted."],
});
const { runId } = await runtime.run(agent, { input: "Start." });

// This push is what a messaging adapter does with a message it receives. A hub
// that gets a refusal from the inbox answers the sender with 403.
const pushMessage = (message: InboundMessage) =>
  inbox.push({
    runId,
    input: {
      kind: "input.message",
      data: { inputId: crypto.randomUUID(), message },
    },
  });
const message = { from: "ada", content: "Book the room." };
console.log(await pushMessage(await signMessage(adaKeys, message))); // {"ok":true}
console.log((await runtime.run(runId)).reply); // "Noted."

// Bob signing as Ada, and a message with no proof, never reach the run.
console.log(await pushMessage(await signMessage(bobKeys, message))); // {"ok":false,"error":{"code":"denied","message":"the message is not signed by its sender"}}
console.log(await pushMessage(message)); // {"ok":false,"error":{"code":"denied","message":"the message is not signed by its sender"}}

// The log holds the one message taken, and its signature still holds over
// what the log keeps of it.
const events = await runtime.events(runId);
const [takenMessage] = ofKind(events, "input.message").map(
  (event) => event.data,
);
const [signature] = takenMessage?.sigs ?? [];
console.log(takenMessage?.principal); // "ada"
console.log(
  takenMessage !== undefined &&
    signature !== undefined &&
    (await proofHolds(webcrypto, signature, signedBytes(takenMessage.message))),
); // true
