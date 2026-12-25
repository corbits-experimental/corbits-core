import { SPILL_OVER_BYTES } from "../internal/blobs/spill.ts";
import { eraseValuesVerdict } from "../internal/node/erase-values-verdict.ts";
import {
  deleteRunVerdict,
  eraseRunVerdict,
  eraseUnnamedVerdict,
  type RemoveFacts,
  type Removed,
} from "../internal/node/erase-verdicts.ts";
import type { NewInput } from "../internal/events/schema.ts";
import type { LeaseAnswer, Verdict } from "../internal/node/node-task.ts";
import { isPosition, type ValueRef } from "../internal/shapes/value-ref.ts";
import { firstVerdict, type StartResult } from "../internal/node/start.ts";
import { eventsOf, type TransitionGiven } from "./fixtures.ts";
import { FORK_SUBJECTS } from "./subjects-fork.ts";

// The node's verdicts, each a pure function of the
// facts its driver read, so each row is an input and an answer. The answer
// shows what the verdict refuses, by its code, what it appends, at what
// head and what it answers when that append is refused, and the store calls
// it makes before the append and reconciles with after it, in order.

type Subject = (given: never) => unknown;

// What a row gives: the run (`run`, a golden prefix and events; none for an
// id with no log), the lease's answer, and per verdict the rest.
interface Given {
  readonly runId: string;
  readonly lease: LeaseAnswer;
  readonly run?: TransitionGiven;
  readonly head?: number;
  readonly principal?: string;
  readonly values?: readonly ValueRef[];
  readonly queued?: readonly NewInput[];
}

const removeFacts = (given: Given): RemoveFacts => ({
  runId: given.runId as RemoveFacts["runId"],
  lease: given.lease,
  events: given.run === undefined ? [] : eventsOf(given.runId, given.run),
  ...(given.head === undefined ? {} : { head: given.head }),
});

const by = (given: Given): { principal?: string } =>
  given.principal === undefined ? {} : { principal: given.principal };

const codeOf = (removed: Removed): unknown =>
  removed.ok ? undefined : { code: removed.error.code };

function shown(verdict: Verdict<Removed>): unknown {
  const { append, before = [], reconcile = [] } = verdict;
  return {
    refused: codeOf(verdict.answer),
    before: before.length === 0 ? undefined : before,
    append:
      append === undefined
        ? undefined
        : {
            expectedSeq: append.expectedSeq,
            events: append.events,
            refused: codeOf(append.refused),
          },
    reconcile: reconcile.length === 0 ? undefined : reconcile,
  };
}

function eraseValues(given: Given): unknown {
  const values = given.values ?? [];
  return shown(
    eraseValuesVerdict({
      ...removeFacts(given),
      positions: values.filter((ref) => isPosition(ref)),
      named: values.flatMap((ref) => (isPosition(ref) ? [] : [ref.blob])),
      over: SPILL_OVER_BYTES,
      ...by(given),
      ...(given.queued === undefined ? {} : { queued: given.queued }),
    }),
  );
}

function eraseUnnamed(given: Given): unknown {
  const { runId, lease, events } = removeFacts(given);
  return shown(
    eraseUnnamedVerdict({
      runId,
      lease,
      head: events.length,
      events,
      ...(given.queued === undefined ? {} : { queued: given.queued }),
    }),
  );
}

// A first append's row gives its events as a golden prefix, or why none
// were made; its answer names each event by its id.
interface FirstGiven {
  readonly lease: LeaseAnswer;
  readonly fresh: boolean;
  readonly first?: TransitionGiven | "too-large" | "blob-not-held";
  readonly fork?: true;
}

function first(given: FirstGiven): unknown {
  const made =
    given.first === undefined || typeof given.first === "string"
      ? given.first
      : eventsOf("first", given.first);
  const facts = {
    lease: given.lease,
    fresh: given.fresh,
    ...(made === undefined ? {} : { first: made }),
  };
  const verdict: Verdict<StartResult> = firstVerdict(facts, !given.fork);
  const { append } = verdict;
  return {
    answer: verdict.answer,
    append: append && {
      ...append,
      events: append.events.map((event) => ("id" in event ? event.id : "")),
    },
    release: verdict.release,
  };
}

export const VERDICT_SUBJECTS: Readonly<Record<string, Subject>> = {
  "node.erase-run": (given: Given) =>
    shown(
      eraseRunVerdict({
        ...removeFacts(given),
        over: SPILL_OVER_BYTES,
        ...by(given),
      }),
    ),
  "node.delete-run": (given: Given) =>
    shown(deleteRunVerdict(removeFacts(given))),
  "node.erase-values": eraseValues,
  "node.erase-unnamed": eraseUnnamed,
  "node.first-append": first,
  ...FORK_SUBJECTS,
};
