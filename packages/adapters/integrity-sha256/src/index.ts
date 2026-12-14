import { canonicalJson } from "@corbits-experimental/core-adapter-kit";
import {
  chainContent,
  type Crypto,
  type IntegrityReport,
  type IntegrityScheme,
  type KeyPair,
  type NewEvent,
  type Proof,
} from "@corbits-experimental/core-protocol";

// The default integrity scheme: a SHA-256 chain over each
// event's canonical JSON, and, given a signing key, an Ed25519 proof on
// every event over its chain hash, through the crypto port.

const TAG = "sha256";
const GENESIS = `${TAG}-${"0".repeat(64)}`;
const KEY_TAG = "ed25519-";
const encoder = new TextEncoder();

export interface IntegritySha256Options {
  // Checks proofs, and signs with `signingKey`. Without one, a signed event
  // cannot be checked and fails verification.
  readonly crypto?: Crypto;
  // An Ed25519 pair from `crypto.generateSigningKeyPair`.
  readonly signingKey?: KeyPair;
}

// What an event is hashed as: the canonical JSON of what a chain covers.
export function eventBytes(event: NewEvent): Uint8Array<ArrayBuffer> {
  return encoder.encode(canonicalJson(chainContent(event)));
}

// The `prev` the event after this one carries.
export async function eventLink(event: NewEvent): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", eventBytes(event));
  return `${TAG}-${new Uint8Array(digest).toHex()}`;
}

// A domain prefix, so a signature over an event can never be passed off as
// a signature over anything else a key signs.
const statement = (link: string): Uint8Array =>
  encoder.encode(`intx-event:${link}`);

// A proof of `content` by `key`: the protocol's `Proof`, for anything a key
// vouches for, the log's events or an input of one's own.
export async function signProof(
  crypto: Crypto,
  key: KeyPair,
  content: Uint8Array,
  signal?: AbortSignal,
): Promise<Proof> {
  const privateKey = key.privateKey;
  const sig = await crypto.sign({ privateKey, content }, signal);
  return { key: `${KEY_TAG}${key.publicKey}`, sig: sig.toBase64() };
}

// Whether `proof` is an Ed25519 signature of `content` by the key it names.
// A proof is what a writer sent, so a malformed one does not hold rather
// than throw.
export async function proofHolds(
  crypto: Crypto,
  proof: Proof,
  content: Uint8Array,
  signal?: AbortSignal,
): Promise<boolean> {
  if (!proof.key.startsWith(KEY_TAG)) return false;
  try {
    const publicKey = proof.key.slice(KEY_TAG.length);
    const signature = Uint8Array.fromBase64(proof.sig);
    const req = { publicKey, content, signature };
    return await crypto.verify(req, signal);
  } catch {
    return false;
  }
}

// Why `event` fails, given the link it should carry and its own; or
// undefined when it holds.
async function refusal(
  crypto: Crypto | undefined,
  event: NewEvent,
  expected: string,
  link: string,
  signal: AbortSignal | undefined,
): Promise<string | undefined> {
  const { prev, proof } = event;
  if (prev === undefined) return "it carries no prev";
  if (!prev.startsWith(`${TAG}-`)) return `its prev is not a ${TAG} link`;
  if (prev !== expected) {
    return "its prev is not the hash of the event before it";
  }
  if (proof === undefined) return undefined;
  if (crypto === undefined) {
    return "its proof cannot be checked without a crypto port";
  }
  return (await proofHolds(crypto, proof, statement(link), signal))
    ? undefined
    : "its proof does not hold";
}

// Each event's own link depends only on its own bytes, `prev` among them,
// so every hash and every proof is checked at once.
async function verify(
  crypto: Crypto | undefined,
  start: string,
  events: readonly NewEvent[],
  signal: AbortSignal | undefined,
): Promise<IntegrityReport> {
  const links = await Promise.all(events.map((event) => eventLink(event)));
  const refusals = await Promise.all(
    events.map((event, i) =>
      refusal(
        crypto,
        event,
        i === 0 ? start : (links[i - 1] ?? ""),
        links[i] ?? "",
        signal,
      ),
    ),
  );
  const index = refusals.findIndex((reason) => reason !== undefined);
  const reason = refusals[index];
  if (reason !== undefined) return { ok: false, index, reason };
  return { ok: true, signers: events.map((event) => event.proof?.key) };
}

// Sealing is one event at a time, unlike checking: each `prev` is the hash
// of the event before it once that event has its own. A writer seals each
// batch after the last event of the one before, which it just sealed, so
// that event's link is remembered rather than hashed again.
function sealer(
  crypto: Crypto | undefined,
  signingKey: KeyPair | undefined,
): IntegrityScheme["seal"] {
  const links = new WeakMap<NewEvent, string>();
  const sign = async (event: NewEvent, link: string, signal?: AbortSignal) =>
    crypto === undefined || signingKey === undefined
      ? event
      : {
          ...event,
          proof: await signProof(crypto, signingKey, statement(link), signal),
        };
  return async (head, events, signal) => {
    const sealed: NewEvent[] = [];
    const first =
      head === undefined
        ? GENESIS
        : (links.get(head) ?? (await eventLink(head)));
    await events.reduce(async (before, { proof: _proof, ...event }) => {
      const linked = { ...event, prev: await before } as NewEvent;
      const link = await eventLink(linked);
      const signed = await sign(linked, link, signal);
      links.set(signed, link);
      sealed.push(signed);
      return link;
    }, Promise.resolve(first));
    return sealed;
  };
}

// Given a signing key, the scheme's `key` is always there, so a caller
// trusts it without checking.
export function createIntegritySha256(
  options: IntegritySha256Options & {
    readonly crypto: Crypto;
    readonly signingKey: KeyPair;
  },
): IntegrityScheme & { readonly key: string };
export function createIntegritySha256(
  options?: IntegritySha256Options,
): IntegrityScheme;
export function createIntegritySha256(
  options: IntegritySha256Options = {},
): IntegrityScheme {
  const { crypto, signingKey } = options;
  if (signingKey !== undefined && crypto === undefined) {
    throw new Error("signing needs a crypto port");
  }
  return {
    id: TAG,
    ...(signingKey === undefined
      ? {}
      : { key: `${KEY_TAG}${signingKey.publicKey}` }),
    seal: sealer(crypto, signingKey),
    verify: async (head, events, signal) =>
      verify(
        crypto,
        head === undefined ? GENESIS : await eventLink(head),
        events,
        signal,
      ),
  };
}
