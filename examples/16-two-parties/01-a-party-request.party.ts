// The companion of 01-a-party-request.ts: the party convention,
// with no package API. A party is a card of keys, one key
// or a hybrid of two. Its party id is the SHA-256 of the card, so
// `principal` stays 77 characters however large the keys are. A party signs
// statements made of short fields, never a payload or a run id, and the
// signatures travel in `sigs`, which Core carries and never reads.
import * as nodeCrypto from "node:crypto";
import { proofHolds } from "@corbits-experimental/core-adapter-integrity-sha256";
import { signProof } from "@corbits-experimental/core-adapter-integrity-sha256";
import { canonicalJson } from "@corbits-experimental/core-adapter-kit";
import type * as hub from "@corbits-experimental/core-hub";
import {
  GateAnswer,
  parse,
  StartRequest,
  type Crypto,
  type KeyPair,
  type Sigs,
  type StartOptions,
} from "@corbits-experimental/core-protocol";

const sha256 = (text: string): string =>
  nodeCrypto.createHash("sha256").update(text).digest("hex");
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

// The labels a request is made of: whom it is for, its input's hash, and
// the time it expires.
export const TO = "id.to";
export const INPUT = "id.input";
export const UNTIL = "id.until";

export interface Signer {
  readonly key: string;
  sign(content: Uint8Array): Promise<string>;
}
export interface Party {
  readonly id: string;
  readonly signers: readonly Signer[];
}

// A key's tag is its algorithm, `-`, and the standard padded base64 of the
// raw public key: one spelling, so one card has one party id.
export const ed25519 = (keys: Crypto, pair: KeyPair): Signer => ({
  key: `ed25519-${pair.publicKey}`,
  sign: async (content) => (await signProof(keys, pair, content)).sig,
});

// Pure ML-DSA-65 with an empty context, through node:crypto.
export function mldsa65(): Signer {
  const pair = nodeCrypto.generateKeyPairSync("ml-dsa-65" as "ed25519");
  const { pub } = pair.publicKey.export({ format: "jwk" }) as { pub: string };
  const raw = Buffer.from(pub, "base64url").toString("base64");
  return {
    key: `mldsa65-${raw}`,
    sign: (content) =>
      Promise.resolve(
        nodeCrypto.sign(null, content, pair.privateKey).toString("base64"),
      ),
  };
}

export const idOf = (keys: readonly string[]): string =>
  `party-sha256-${sha256(canonicalJson({ keys: keys.toSorted() }))}`;

export const party = (signers: readonly Signer[]): Party => ({
  id: idOf(signers.map((signer) => signer.key)),
  signers,
});

const signAll = async (from: Party, content: Uint8Array): Promise<Sigs> =>
  (await Promise.all(
    from.signers.map(async ({ key, sign }) => ({
      key,
      sig: await sign(content),
    })),
  )) as Sigs;

const idLabels = (labels: Readonly<Record<string, string>> = {}) =>
  Object.fromEntries(
    Object.entries(labels).filter(([label]) => label.startsWith("id.")),
  );

// What a request is made of, as a start carries it: `directorHash`, when
// the party names one, pins the director's version.
interface Asked {
  readonly principal?: string | undefined;
  readonly directorRef: string;
  readonly directorHash?: string | undefined;
  readonly labels?: Readonly<Record<string, string>> | undefined;
  readonly sigs?: Sigs | undefined;
}

const requestBytes = (start: Asked): string => {
  const { principal = "", directorRef, directorHash, labels } = start;
  const pinned = directorHash === undefined ? {} : { directorHash };
  const statement = { principal, directorRef, ...pinned };
  return `intx-party-request-1:${canonicalJson({ ...statement, labels: idLabels(labels) })}`;
};

// The run id a door requires: one request is one run.
export const requestId = (start: Asked): string =>
  `req-${sha256(requestBytes(start)).slice(0, 40)}`;

// The hash of a payload that `id.input` holds. The payload has a random
// salt, so once it is erased the hash reveals nothing of a short input.
export const inputHash = (payload: unknown): string =>
  `sha256-${sha256(canonicalJson(payload))}`;

export async function request(
  from: Party,
  ask: {
    to: string;
    directorRef: string;
    hash?: string;
    input: unknown;
    until: string;
  },
): Promise<StartOptions & { runId: string; principal: string; sigs: Sigs }> {
  const salt = nodeCrypto.randomBytes(16).toString("base64");
  const input = { salt, input: ask.input };
  const labels = {
    [TO]: ask.to,
    [INPUT]: inputHash(input),
    [UNTIL]: ask.until,
  };
  const { directorRef, hash } = ask;
  const asked = { principal: from.id, directorRef, directorHash: hash, labels };
  const sigs = await signAll(from, utf8(requestBytes(asked)));
  const pinned = hash === undefined ? {} : { hash };
  const runId = requestId(asked);
  return { runId, principal: from.id, input, labels, sigs, ...pinned };
}

type Decision = Pick<GateAnswer, "decision" | "reason">;
type AnswerStatement = Decision & {
  principal: string;
  to: string;
  gate: string;
};
const answerBytes = (statement: AnswerStatement) =>
  utf8(`intx-party-answer-1:${canonicalJson(statement)}`);

// An answer to the gate whose `gate.opened` event is `gate`, signed.
export async function answer(
  from: Party,
  to: string,
  gate: string,
  decision: Decision,
): Promise<GateAnswer> {
  const statement = { principal: from.id, to, gate, ...decision };
  const sigs = await signAll(from, answerBytes(statement));
  return { ...decision, principal: from.id, sigs };
}

// The signature check of each algorithm a reader knows, by its tag.
type Verify = (key: string, sig: string, data: Uint8Array) => Promise<boolean>;
export type Verifiers = Readonly<Record<string, Verify>>;
export const verifiersFor = (keys: Crypto): Verifiers => ({
  ed25519: (key, sig, content) => proofHolds(keys, { key, sig }, content),
  mldsa65: (key, sig, content) => {
    const pub = Buffer.from(key.slice("mldsa65-".length), "base64").toString(
      "base64url",
    );
    const jwk = { kty: "AKP", alg: "ML-DSA-65", pub };
    const publicKey = nodeCrypto.createPublicKey({ key: jwk, format: "jwk" });
    return Promise.resolve(
      nodeCrypto.verify(null, content, publicKey, Buffer.from(sig, "base64")),
    );
  },
});

const algOf = (key: string): string => key.slice(0, key.indexOf("-"));

// Why `sigs` are not `principal`'s signatures over `content`, or undefined
// when they are. Every key on the card must sign, and an algorithm the
// reader does not know fails the check by name.
async function signedBy(
  verifiers: Verifiers,
  principal: string | undefined,
  sigs: Sigs | undefined,
  content: Uint8Array,
): Promise<string | undefined> {
  if (principal === undefined || sigs === undefined)
    return "it carries no signatures";
  const tags = sigs.map(({ key }) => algOf(key));
  const unknown = tags.find((tag) => !verifiers[tag]);
  if (unknown !== undefined)
    return `${unknown} is an algorithm this reader does not know`;
  if (idOf(sigs.map(({ key }) => key)) !== principal)
    return "principal is not the party whose keys signed";
  const held = await Promise.all(
    sigs.map(({ key, sig }) => verifiers[algOf(key)]?.(key, sig, content)),
  );
  const failed = sigs.find((_, index) => held[index] !== true);
  return failed && `its ${algOf(failed.key)} signature does not hold`;
}

// Why a start is not a valid request from its `principal` to `me` at `at`.
export async function requestProblem(
  verifiers: Verifiers,
  start: Asked,
  me: string,
  at: string,
): Promise<string | undefined> {
  const { principal, labels = {}, sigs } = start;
  if (labels[TO] !== me) return "it is for another party";
  const until = labels[UNTIL] ?? "";
  if (Number.isNaN(Date.parse(until))) return "id.until is not a time";
  if (Date.parse(until) < Date.parse(at)) return "it had expired";
  return signedBy(verifiers, principal, sigs, utf8(requestBytes(start)));
}

// Why an answer is not its `principal`'s, to the gate that event `gate` opened.
export const answerProblem = (
  verifiers: Verifiers,
  signedAnswer: GateAnswer,
  gate: string,
  me: string,
): Promise<string | undefined> => {
  const { decision, reason, principal, sigs } = signedAnswer;
  const answered = { ...(decision && { decision }), ...(reason && { reason }) };
  return signedBy(
    verifiers,
    principal,
    sigs,
    answerBytes({ principal: principal ?? "", to: me, gate, ...answered }),
  );
};

// What the door needs from its node: the event that opened a gate, the
// hash a director ref starts under here, and the node's table of party ids.
export interface DoorNode {
  gateEvent(runId: string, gateId: string): Promise<string | undefined>;
  hashOf(directorRef: string): string | undefined;
  knows(id: string): boolean | Promise<boolean>;
}

const stranger = async (node: DoorNode, id: string) =>
  (await node.knows(id))
    ? undefined
    : "it is from a party this node does not deal with";

// The door, as a hub's `authenticate`. It lets in a party's signed request
// to `me` for exactly its input, under its request id and a version this
// node runs, and a party's answer signed for its gate, if the party is in
// the node's table. Tokens handle every other call.
export function door(
  verifiers: Verifiers,
  me: string,
  node: DoorNode,
): hub.Authenticate {
  return async ({ request: httpRequest }) => {
    if (httpRequest?.method !== "POST") return;
    const path = new URL(httpRequest.url).pathname.split("/");
    const [, runs, runId, gates, gateId, verb, more] = path;
    if (runs !== "runs") return;
    const body: unknown = await httpRequest
      .clone()
      .json()
      .catch(() => null);
    if (runId === undefined) return startDoor(verifiers, me, node, body);
    if (gates !== "gates" || verb !== "answer" || more) return;
    const gate = await node.gateEvent(runId, gateId ?? "");
    if (gate === undefined) return { refused: "no such gate" };
    const parsed = parse(GateAnswer, body);
    if (!parsed.ok) return { refused: parsed.issues.join("; ") };
    const id = parsed.value.principal ?? "";
    const problem =
      (await answerProblem(verifiers, parsed.value, gate, me)) ??
      (await stranger(node, id));
    return problem === undefined ? { id } : { refused: problem };
  };
}

async function startDoor(
  verifiers: Verifiers,
  me: string,
  node: DoorNode,
  body: unknown,
): Promise<hub.Caller | hub.Refused> {
  const parsed = parse(StartRequest, body);
  if (!parsed.ok) return { refused: parsed.issues.join("; ") };
  const start = parsed.value;
  const problem =
    (await requestProblem(verifiers, start, me, new Date().toISOString())) ??
    (await stranger(node, start.principal ?? ""));
  if (problem !== undefined) return { refused: problem };
  const { principal = "", directorRef, directorHash, labels } = start;
  if (start.runId !== requestId(start))
    return { refused: "its run id is not its request's" };
  if (directorHash !== undefined && directorHash !== node.hashOf(directorRef)) {
    return {
      refused: `it names a version of ${directorRef} this node does not run`,
    };
  }
  if (inputHash(start.trigger.payload) !== labels?.[INPUT])
    return { refused: "its input is not the one it signed" };
  return { id: principal, scope: idLabels(labels) };
}
