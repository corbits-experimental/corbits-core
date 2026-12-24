// What must hold of a durable run whatever its function is, told from its
// log and by none of the engine's own code but its reader and its module.

import {
  refValue,
  type Event,
  type RunState,
} from "@corbits-experimental/core-protocol";
import { reading } from "../internal/durable/reading.ts";
import type { Run } from "../internal/conformance/subjects-durable.ts";
import {
  CALLED,
  inDoubt,
  isAtWork,
  isBegunInTime,
  isKind,
  isSentRight,
  recordOf,
  type Json,
} from "./durable-laws-undo.ts";

const isGentle = (e: Event): boolean =>
  e.kind === "child.cancelRequested" && e.data.input !== undefined;

// The children asked to stop that had neither ended nor been cancelled.
function stoppingAt(log: readonly Event[], at: number): string[] {
  const asked = log.slice(0, at).filter((e) => isGentle(e));
  return asked
    .map((e) => (e.data as { childRunId: string }).childRunId)
    .filter(
      (id) =>
        !log
          .slice(0, at)
          .some(
            (e) =>
              (e.kind === "input.childEnded" && e.data.childRunId === id) ||
              (e.kind === "child.cancelRequested" &&
                e.data.childRunId === id &&
                e.data.input === undefined),
          ),
    );
}

// A child is stopped where the function is over and at no other time, and
// nothing is undone, nor the run failed, before it has.
function isStoppedRight(log: readonly Event[]): boolean {
  const over = log.findIndex((e) => (e.kind as string) === "durable:ended");
  const cause = log[over]?.causationId;
  return log.every((event, at) => {
    if (isGentle(event)) return over >= 0 && event.causationId === cause;
    // One at work already is tried again meanwhile.
    const isUndo =
      event.kind === "step.started" &&
      event.data.attempt === 1 &&
      event.data.stepId.startsWith("undo-");
    const isNext = event.kind === "run.failed" || (isUndo && at > over);
    const isAfter = over >= 0 && isNext && event.data !== undefined;
    return !isAfter || stoppingAt(log, at).length === 0;
  });
}

// The error a function ends with is none only a node may write, and a child
// it stops is told that code, or the reason someone gave.
function isEndToldRight(log: readonly Event[]): boolean {
  const ended = log.find((e) => (e.kind as string) === "durable:ended");
  if (ended === undefined) return true;
  const { error } = (ended.data as unknown as { data: { error: Json } }).data;
  const code = error["code"] as string;
  const cause = log.find((e) => e.id === ended.causationId)?.data as Json;
  const said = (cause["data"] ?? cause["answer"] ?? {}) as Json;
  const isAsked = code === "stopped" || code === "durable-changed";
  const reason = (isAsked ? said["reason"] : undefined) ?? code;
  const isRight = log.filter(isKind("child.cancelRequested")).every((e) => {
    const input = e.data.input as { data: Json } | undefined;
    return input === undefined || input.data["reason"] === reason;
  });
  return isRight && !NODES_OWN.has(code);
}
const NODES_OWN = new Set([
  "unserved-after-start",
  "schedule-to-start-exceeded",
]);

// An attempt that is not carried sets nothing to work.
function isLeftAlone(log: readonly Event[]): boolean {
  return log.every((event, at) => {
    if (event.kind !== "step.failed") return true;
    const { stepId, error } = event.data;
    const before = log[at - 1]!;
    const isOther = error.code !== "not-carried" || !isEffectOf(log, stepId);
    return (
      isOther ||
      (before.kind === "step.started" && before.data.stepId === stepId)
    );
  });
}
// A step that awaits an undo fails as that does, and was at work.
const isEffectOf = (log: readonly Event[], step: string): boolean =>
  log
    .filter(isKind("step.started"))
    .filter(({ data }) => data.stepId === step)
    .some((e) => ["input", ...CALLED].some((key) => key in recordOf(e)));

// A run parks at a gate of its own each time.
function isGatedRight(log: readonly Event[]): boolean {
  const parks = log.filter((e) => (e.kind as string) === "durable:parked");
  const gates = log
    .filter(isKind("gate.opened"))
    .map(({ data }) => data.gateId as string)
    .filter((id) => id.startsWith("durable-changed"));
  const own = parks.map((_, i) => `durable-changed-${String(i + 1)}`);
  return Bun.deepEquals(gates, own);
}

interface Parked {
  readonly directorHash: string;
  readonly was?: string;
}

const isPark = (e: Event): boolean => (e.kind as string) === "durable:parked";
const said = (e: Event): Parked => (e.data as unknown as { data: Parked }).data;

// A park names the version the run last went on under, however many parked it
// since, and never the one that parks it.
function isParkedFrom(log: readonly Event[]): boolean {
  const parks = log.filter((e) => isPark(e));
  return parks.every((park, i) => {
    const { directorHash, was } = said(park);
    const isOfPark = (e: Event): boolean => e.causationId === park.causationId;
    const before = log.slice(0, log.indexOf(park));
    const under = before.filter(isKind("director.resolved"));
    const last = parks[i - 1];
    const isAgain = before
      .filter(isKind("gate.cleared"))
      .some((e) => isOfPark(e) && e.data.gateId === `durable-changed-${i}`);
    let from: string | undefined;
    if (isAgain && last) from = said(last).was ?? said(last).directorHash;
    else if (isOfPark(under.at(-1)!)) from = under.at(-2)?.data.directorHash;
    return was === (from === directorHash ? undefined : from);
  });
}

interface Waiting {
  readonly state: RunState;
  readonly record: Json;
  readonly step: string;
  readonly log: readonly Event[];
}

// A step at work whose input nobody awaits, or whose undo is not on its way:
// nothing would ever settle it but its time limit.
function isForgotten({ state, record, step, log }: Waiting): boolean {
  if ("signal" in record || "input" in record || "message" in record) {
    return !state.signals.awaited.some((wait) => wait.stepId === step);
  }
  const { undo } = record as { undo?: { step?: string } };
  if (undo?.step === undefined) return false;
  const { phase } = state.steps[`undo-${undo.step}`] ?? {};
  if (phase !== undefined) return phase === "completed" || phase === "failed";
  return !isAtWork(log, undo.step);
}

type Law = readonly [holds: boolean, otherwise: string];

const broken = (laws: readonly Law[]): string[] =>
  laws.filter(([holds]) => !holds).map(([, otherwise]) => otherwise);

// What must hold of a run after every cause.
export function wrongNow(run: Run): string[] {
  const state = run.state();
  const { log } = run;
  const read = reading(state, log);
  if (!("phase" in read)) return ["its reader refuses it"];
  const { phase, waiting, unanswered } = read;
  const isIdle = waiting.length === 0;
  const isStuck = phase === "undoing" && isIdle && unanswered.length === 0;
  return broken([
    [phase !== "running" || !isIdle, "waits for nothing"],
    [!isStuck, "undoes nothing though it owes"],
    ...waiting.map((step): Law => {
      const { phase: at, input } = state.steps[step]!;
      const record = refValue(input) as Json;
      const isLost =
        at === "running" && isForgotten({ state, record, step, log });
      return [!isLost, `${step} waits for what will not come`];
    }),
  ]);
}

// What must hold of a run's whole log.
export function wrongInAll(run: Run, isChanged: boolean): string[] {
  const { log } = run;
  const { steps } = run.state();
  const read = reading(run.state(), log);
  const parked = log.some((e) => (e.kind as string) === "durable:parked");
  const begun = log
    .filter(isKind("step.started"))
    .filter(({ data }) => data.attempt === 1)
    .map(({ data }) => data.stepId);
  const undos = log.flatMap((event, at) =>
    event.kind === "step.started" && event.data.stepId.startsWith("undo-")
      ? [at]
      : [],
  );
  const last = log.at(-1)!;
  // One whose call answered after its undo is owed though that completed.
  const isSilent =
    last.kind === "run.failed" &&
    last.data.error.code !== "not-undone" &&
    "owed" in read &&
    read.owed.some((id) => steps[`undo-${id}`]?.phase !== "completed");
  return broken([
    [isChanged || !parked, "parked under the code it began with"],
    [new Set(begun).size === begun.length, "a step begun twice"],
    [!isSilent, "failed without naming what it owes"],
    [isStoppedRight(log), "a child not stopped as it is to be"],
    [isGatedRight(log), "a park with no gate of its own"],
    [isParkedFrom(log), "a park that says wrong where the run came from"],
    [isEndToldRight(log), "an end not told as it is to be"],
    [isLeftAlone(log), "an attempt not carried set to work"],
    [
      "doubted" in read &&
        Bun.deepEquals(read.doubted.toSorted(), inDoubt(log)),
      "doubts it does not say",
    ],
    ...undos.flatMap((at): Law[] => [
      [isSentRight(log, at), `undo at ${String(at)} sent wrong`],
      [isBegunInTime(log, at), `undo at ${String(at)} begun too soon`],
    ]),
  ]);
}

// What must hold of a run some records of which cannot be read: each is
// named, the function is not run, and all else is booked as ever.
export function wrongUnread(
  run: Run,
  from: number,
  unread: readonly string[],
): string[] {
  const read = reading(run.state(), run.log);
  if (!("phase" in read)) return ["its reader refuses it"];
  const begun = run.log
    .slice(from)
    .filter(isKind("step.started"))
    .filter(({ data }) => data.attempt === 1)
    .map(({ data }) => data.stepId as string)
    .filter((id) => id !== "durable-stop" && !id.startsWith("undo-"));
  const isLost = unread.length > 0;
  const named = [...read.waiting, ...read.owed, ...read.unanswered];
  const isDecided = run.log.length > from;
  return broken([
    [Bun.deepEquals(read.unread, unread), "a record not named as it is"],
    [!isLost || begun.length === 0, "a function run that cannot be"],
    [!isLost || !isDecided || read.phase !== "running", "not parked"],
    [!named.some((id) => unread.includes(id)), "said of a step not read"],
    [isGatedRight(run.log), "a park with no gate of its own"],
    [isEndToldRight(run.log), "an end not told as it is to be"],
  ]);
}
