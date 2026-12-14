import type { Answer, Refusal } from "./describe-types.ts";

// The crypto port as data, as `describe.ts` gives the
// storage ports. Its requests are no exported shapes, so each is a JSON
// Schema of its own; bytes travel as `{ "base64": ... }`, as every byte
// value of a conversation does, and keys and envelopes as the base64
// strings the port already takes.

export interface CryptoDescribed {
  readonly method: string;
  readonly request?: Readonly<Record<string, unknown>>;
  readonly answer: Answer;
  readonly idempotent: boolean;
  readonly refusals: readonly Refusal[];
  readonly rules: readonly string[];
}

const text = { type: "string" };
const bytes = {
  type: "object",
  additionalProperties: false,
  required: ["base64"],
  properties: { base64: text },
};
const KEY_PAIR = {
  type: "object",
  additionalProperties: false,
  required: ["publicKey", "privateKey"],
  properties: { publicKey: text, privateKey: text },
};

function closed(
  properties: Record<string, unknown>,
): Readonly<Record<string, unknown>> {
  const required = Object.keys(properties);
  return { type: "object", additionalProperties: false, required, properties };
}

const ABORTED: readonly Refusal[] = ["aborted"];
const KEYS = ["port.crypto.keys", "port.crypto.keys.distinct"];

export const CRYPTO_DESCRIBED = {
  "generate-signing-key-pair": {
    method: "generateSigningKeyPair",
    answer: { json: KEY_PAIR },
    idempotent: false,
    refusals: ABORTED,
    rules: KEYS,
  },
  "generate-sealing-key-pair": {
    method: "generateSealingKeyPair",
    answer: { json: KEY_PAIR },
    idempotent: false,
    refusals: ABORTED,
    rules: KEYS,
  },
  sign: {
    method: "sign",
    request: closed({ privateKey: text, content: bytes }),
    answer: { json: bytes },
    idempotent: true,
    refusals: ["invalid-request", "aborted"],
    rules: ["port.crypto.verify"],
  },
  verify: {
    method: "verify",
    request: closed({ publicKey: text, content: bytes, signature: bytes }),
    answer: { json: { type: "boolean" } },
    idempotent: true,
    refusals: ["invalid-request", "aborted"],
    rules: ["port.crypto.verify"],
  },
  seal: {
    method: "seal",
    request: closed({ recipientPublicKey: text, plaintext: bytes, aad: text }),
    answer: { json: text },
    idempotent: false,
    refusals: ["invalid-request", "aborted"],
    rules: ["port.crypto.envelope", "port.crypto.open"],
  },
  open: {
    method: "open",
    request: closed({ privateKey: text, envelope: text, aad: text }),
    answer: { json: bytes },
    idempotent: true,
    refusals: ["invalid-request", "aborted"],
    rules: ["port.crypto.open", "port.crypto.open.rejects"],
  },
} as const satisfies Record<string, CryptoDescribed>;
