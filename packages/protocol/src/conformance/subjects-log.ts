import {
  appendVerdict,
  parseAppendRequest,
  timerInput,
  verifyLog,
  type Event,
  type NewEvent,
  type PushDuty,
} from "../index.ts";
import { childCancel, childEnded } from "../internal/node/child.ts";
import { instantMs } from "../internal/clock.ts";
import { pushPlan } from "../internal/node/duty.ts";
import type { ChildEnd } from "../internal/events/inputs.ts";
import { stubIntegrity } from "./cases/integrity-stub.ts";
import { door } from "./subjects-door.ts";

// The reference's answer to each pure subject over the log and the node's
// own inputs: a store's append verdict, a log's chain
// (§2.4) under the conformance scheme, when owed pushes are due (§3.2), and
// the inputs only a node pushes (§3.2, §3.3).

type Subject = (given: never) => unknown;

// `log.append-verdict`: what a store answers an append, a refusal by its
// error, or `write`, given what it read of the run: the seq of each of the
// request's ids it holds, its head and the greatest lease it has accepted.
// The request must pass `parseAppendRequest`, as the verdict is only asked
// of one that does.
interface AppendGiven {
  readonly placed?: Readonly<Record<string, number>>;
  readonly head: number;
  readonly current?: number;
  readonly request: unknown;
}

function append(given: AppendGiven): unknown {
  const parsed = parseAppendRequest(given.request);
  if (!parsed.ok) throw new Error(`a malformed request: ${parsed.issues[0]}`);
  const state = {
    placed: new Map(Object.entries(given.placed ?? {})),
    head: given.head,
    current: given.current,
  };
  const verdict = appendVerdict(state, parsed.value);
  if (verdict === "write" || verdict.ok) return verdict;
  return { refused: { code: verdict.error } };
}

// The schemes a row may name. `fnv1a64` is the conformance scheme: an
// unsigned FNV-1a 64 chain over sorted-key JSON of each event's chain
// content (cases/integrity-stub.ts), which any language can compute.
const SCHEMES = { fnv1a64: stubIntegrity } as const;
type SchemeId = keyof typeof SCHEMES;

const scheme = (id: SchemeId) => {
  const make = SCHEMES[id] as
    (() => ReturnType<typeof stubIntegrity>) | undefined;
  if (make === undefined) throw new Error(`no scheme ${String(id)}`);
  return make();
};

// `integrity.seal`: the events as a writer seals them after `head` (none:
// a run's first append).
interface SealGiven {
  readonly scheme: SchemeId;
  readonly head?: NewEvent;
  readonly events: readonly NewEvent[];
}

const seal = (given: SealGiven) =>
  scheme(given.scheme).seal(given.head, given.events);

// `integrity.verify-log`: a whole log judged by a reader that accepts
// `schemes` and, when given, only proofs by `trusted` keys. A refusal is
// answered by the seq it names; its words are the reference's.
interface VerifyGiven {
  readonly schemes: readonly SchemeId[];
  readonly trusted?: readonly string[];
  readonly events: readonly unknown[];
}

async function verify(given: VerifyGiven): Promise<unknown> {
  const verdict = await verifyLog(given.events as Event[], {
    schemes: given.schemes.map((id) => scheme(id)),
    ...(given.trusted === undefined ? {} : { trusted: given.trusted }),
  });
  if (!verdict.ok) return { ok: false, seq: verdict.seq };
  const signers = verdict.signers.map((key) => key ?? null);
  return { ok: true, scheme: verdict.scheme, signers };
}

// `node.input`: an input only a node pushes, by what it is for.
type NodeInputGiven =
  | { readonly of: "timer"; readonly timerId: string }
  | {
      readonly of: "child-end";
      readonly childRunId: string;
      readonly end: ChildEnd;
    }
  | { readonly of: "child-cancel"; readonly parentRunId: string };

function nodeInput(given: NodeInputGiven): unknown {
  if (given.of === "timer") return timerInput(given.timerId);
  if (given.of === "child-end") return childEnded(given.childRunId, given.end);
  return childCancel(given.parentRunId);
}

export const LOG_SUBJECTS: Readonly<Record<string, Subject>> = {
  "log.append-verdict": append,
  "integrity.seal": seal,
  "integrity.verify-log": verify,
  "integrity.door": door,
  "node.push-plan": (given: { owed: readonly PushDuty[]; now?: number }) =>
    pushPlan(given.owed, given.now),
  "clock.instant": (given: { iso: string }) => instantMs(given.iso),
  "node.input": nodeInput,
};
