import {
  createIntegritySha256,
  eventBytes,
  eventLink,
} from "@corbits-experimental/core-adapter-integrity-sha256";
import { createCryptoWebcrypto } from "@corbits-experimental/core-adapter-crypto-webcrypto";
import {
  verifyLog,
  type Event,
  type KeyPair,
  type NewEvent,
} from "@corbits-experimental/core-protocol";
import type { SubjectJudge } from "@corbits-experimental/core-protocol/conformance";

// The sha256 integrity scheme's subject (integrity/sha256.jsonl)
// as values an implementation in any language matches. One of:
// `bytes` (an event's bytes, as UTF-8 text), `link` (an event's link),
// `seal` (a log's first events sealed: each one's `prev` and own link) or
// `verify` (whether stored events continue from no head, and where not;
// the reason is words, never compared) or `verifyLog` (a whole log judged by
// a reader of this scheme, and of the `trusted` keys alone when given).
// `signingKey` seals with a proof on every event, and `crypto` is whether
// the scheme has a crypto port to check proofs with.
type Given =
  | { readonly bytes: NewEvent }
  | { readonly link: NewEvent }
  | { readonly seal: NewEvent[]; readonly signingKey?: KeyPair }
  | { readonly verify: NewEvent[]; readonly crypto?: true }
  | { readonly verifyLog: Event[]; readonly trusted?: string[] };

async function sealed(
  events: NewEvent[],
  signingKey?: KeyPair,
): Promise<unknown> {
  const scheme =
    signingKey === undefined
      ? createIntegritySha256()
      : createIntegritySha256({ crypto: createCryptoWebcrypto(), signingKey });
  const out = await scheme.seal(undefined, events);
  return Promise.all(
    out.map(async (event) => {
      const { prev, proof } = event;
      const link = await eventLink(event);
      return proof === undefined ? { prev, link } : { prev, link, proof };
    }),
  );
}

const checking = () =>
  createIntegritySha256({ crypto: createCryptoWebcrypto() });

async function judged(events: Event[], trusted?: string[]): Promise<unknown> {
  const verdict = await verifyLog(events, {
    schemes: [checking()],
    ...(trusted === undefined ? {} : { trusted }),
  });
  if (!verdict.ok) return { ok: false, seq: verdict.seq };
  return { ok: true, signers: verdict.signers.map((key) => key ?? null) };
}

async function verified(events: NewEvent[], crypto?: true): Promise<unknown> {
  const scheme = crypto === true ? checking() : createIntegritySha256();
  const verdict = await scheme.verify(undefined, events);
  const { reason: _reason, ...seen } = verdict as { reason?: string };
  // As JSON, as any testee answers: a signer it does not know is null.
  return JSON.parse(JSON.stringify(seen)) as unknown;
}

function sha256(given: Given): unknown {
  if ("bytes" in given) {
    return { utf8: new TextDecoder().decode(eventBytes(given.bytes)) };
  }
  if ("link" in given) return eventLink(given.link);
  if ("seal" in given) return sealed(given.seal, given.signingKey);
  if ("verifyLog" in given) return judged(given.verifyLog, given.trusted);
  return verified(given.verify, given.crypto);
}

export const INTEGRITY_SUBJECTS: Readonly<Record<string, SubjectJudge>> = {
  "integrity.sha256": sha256,
};
