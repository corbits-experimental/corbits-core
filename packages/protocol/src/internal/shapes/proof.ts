import { type } from "arktype";

// A writer's signature. `key` names its algorithm as a
// tag (`ed25519-<base64>`), so a verifier knows which check it needs before
// it runs one; `sig` is what that algorithm produced. The same shape serves
// anything else a key may vouch for, outside the log as well as in it.
export const Proof = type({
  "+": "reject",
  key: "string > 0",
  sig: "string > 0",
});
export type Proof = typeof Proof.infer;

// Parties' signatures beside a `principal`:
// each a Proof by one key over a statement the event's own short fields make.
// The kernel carries them and never reads them; no integrity scheme does.
export const Sigs = Proof.array().atLeastLength(1).atMostLength(8);
export type Sigs = typeof Sigs.infer;
