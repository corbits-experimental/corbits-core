// The party convention as a stdio testee: what the corpus's party rows
// (packages/protocol/src/conformance/party) ask, one JSON line each way, as
// tests/adapters/src/testee.ts answers the adapters'. An implementation in
// any language answers the same subjects.
//
// Usage: bun examples/16-two-parties/01-a-party-request.testee.ts

import { createCryptoWebcrypto } from "@corbits-experimental/core-adapter-crypto-webcrypto";
import type { GateAnswer, KeyPair } from "@corbits-experimental/core-protocol";
import type { SubjectJudge } from "@corbits-experimental/core-protocol/conformance";
import * as parties from "./01-a-party-request.party.ts";

const crypto = createCryptoWebcrypto();
const verifiers = parties.verifiersFor(crypto);
type Asked = Parameters<typeof parties.requestId>[0];

const said = (problem: string | undefined): object =>
  problem === undefined ? { ok: true } : { ok: false, why: problem };

// A party of Ed25519 keys the row owns.
const partyOf = (pairs: readonly KeyPair[]): parties.Party =>
  parties.party(pairs.map((pair) => parties.ed25519(crypto, pair)));

interface MakeGiven {
  readonly keys: readonly KeyPair[];
  readonly asks: readonly Parameters<typeof parties.request>[1][];
}

interface AnswerGiven {
  readonly keys: readonly KeyPair[];
  readonly to: string;
  readonly gate: string;
  readonly decision: Parameters<typeof parties.answer>[3];
}

// The node behind a door: its table of party ids, the hash each director
// ref starts under, and the event that opened each gate.
interface DoorGiven {
  readonly me: string;
  readonly table: readonly string[];
  readonly versions?: Readonly<Record<string, string>>;
  readonly gates?: Readonly<Record<string, string>>;
  readonly path: string;
  readonly body: unknown;
}

async function atDoor(given: DoorGiven): Promise<object> {
  const { me, table, versions = {}, gates = {}, path, body } = given;
  const authenticate = parties.door(verifiers, me, {
    gateEvent: (runId, gateId) => Promise.resolve(gates[`${runId}/${gateId}`]),
    hashOf: (ref) => versions[ref],
    knows: (id) => table.includes(id),
  });
  const request = new Request(`http://node${path}`, {
    method: "POST",
    body: JSON.stringify(body),
  });
  const caller = await authenticate({ request });
  if (caller === undefined) return said("it is not the door's to judge");
  if ("refused" in caller) return said(caller.refused);
  return { ok: true, ...caller };
}

export const PARTY_SUBJECTS: Readonly<Record<string, SubjectJudge>> = {
  "party.id": (given: { keys: readonly string[] }) => parties.idOf(given.keys),
  "party.request-id": (given: Asked) => parties.requestId(given),
  "party.request": async ({ keys, asks }: MakeGiven) =>
    Promise.all(asks.map((ask) => parties.request(partyOf(keys), ask))),
  "party.answer": ({ keys, to, gate, decision }: AnswerGiven) =>
    parties.answer(partyOf(keys), to, gate, decision),
  "party.check-request": async (given: {
    start: Asked;
    me: string;
    at: string;
  }) =>
    said(
      await parties.requestProblem(verifiers, given.start, given.me, given.at),
    ),
  "party.check-answer": async (given: {
    answer: GateAnswer;
    gate: string;
    me: string;
  }) =>
    said(
      await parties.answerProblem(
        verifiers,
        given.answer,
        given.gate,
        given.me,
      ),
    ),
  "party.door": atDoor,
};

interface Asking {
  readonly id: number;
  readonly op: string;
  readonly subject?: string;
  readonly given?: unknown;
}

async function reply(asked: Asking): Promise<object> {
  const { id, op, subject = "", given } = asked;
  if (op === "hello") {
    const subjects = Object.keys(PARTY_SUBJECTS);
    return {
      id,
      ok: { format: 1, implementation: "typescript-party", subjects },
    };
  }
  const judge = op === "call" ? PARTY_SUBJECTS[subject] : undefined;
  if (judge === undefined) return { id, unsupported: `no ${op} ${subject}` };
  try {
    return { id, answer: await judge(given as never) };
  } catch (error) {
    return { id, answer: { thrown: String(error) } };
  }
}

if (import.meta.main) {
  for await (const line of console) {
    if (line.trim() === "") continue;
    const answered = await reply(JSON.parse(line) as Asking);
    process.stdout.write(`${JSON.stringify(answered)}\n`);
  }
}
