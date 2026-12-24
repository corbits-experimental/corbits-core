// The laws of durable-laws.ts that hold of what is undone, and the ways they
// look at a log.

import {
  refValue,
  textOf,
  type Event,
} from "@corbits-experimental/core-protocol";

type Of<K extends Event["kind"]> = Extract<Event, { kind: K }>;
export type Started = Of<"step.started">;
export type Json = Readonly<Record<string, unknown>>;

export const isKind =
  <K extends Event["kind"]>(kind: K) =>
  (event: Event): event is Of<K> =>
    event.kind === kind;

export const recordOf = (event: Started): Json =>
  refValue(event.data.input) as Json;

// The output a call's outcome holds for its step, in a list; none for a
// failure of any kind.
function outputIn({ kind, data }: Event): unknown[] {
  const { result } = data as { result: { ok: boolean; output: Json } };
  if (!result.ok) return [];
  if (kind === "outcome.inference.complete") {
    const turn = result.output["turn"] as { content: { type: string }[] };
    const isDeclined = turn.content.some((one) => one.type === "refusal");
    return isDeclined ? [] : [textOf(turn as never)];
  }
  if (kind !== "outcome.tools.run") return [result.output];
  const said = result.output["result"] as Json;
  const isGood = ["error", "isError", "pending"].every((key) => !said[key]);
  return isGood ? [said["content"]] : [];
}

export const CALLED = ["call", "op", "child", "prompt"];

// Everything the attempts of a step had given by this point of the log.
function gaveBy(log: readonly Event[], step: string): unknown[] {
  const starts = log
    .filter(isKind("step.started"))
    .filter(({ data }) => data.stepId === step);
  const calls = new Set(
    starts.map(({ data }) => `${step}-${String(data.attempt)}`),
  );
  const children = new Set(
    log
      .filter(isKind("child.spawned"))
      .filter(({ data }) => data.stepId === step)
      .map(({ data }) => data.childRunId as string),
  );
  const asked = starts.map((start) => recordOf(start));
  const isCalled = asked.some((one) => CALLED.some((key) => key in one));
  return log.flatMap((event) => {
    // What came to a step from outside has no outcome: its output says it.
    if (event.kind === "step.completed" && !isCalled) {
      const { stepId, output } = event.data;
      return stepId === step ? [refValue(output) ?? null] : [];
    }
    if (event.kind === "input.childEnded") {
      const { childRunId, end } = event.data;
      const isGiven = children.has(childRunId) && end.status === "completed";
      return isGiven ? [refValue(end.output) ?? null] : [];
    }
    const { intentId = "" } = event.data as { intentId?: string };
    const isAnswer = event.kind.startsWith("outcome.") && calls.has(intentId);
    return isAnswer ? outputIn(event) : [];
  });
}

const withOf = (asked: Json): unknown =>
  ((asked["call"] ?? asked["op"] ?? asked["child"]) as Json)["with"];

const depthOf = (value: unknown): number =>
  typeof value === "object" && value !== null
    ? 1 + Math.max(0, ...Object.values(value).map((one) => depthOf(one)))
    : 0;

// An undo is sent what its step gave where that is one value, and else no
// more than its author wrote.
export function isSentRight(log: readonly Event[], at: number): boolean {
  const start = log[at] as Started;
  const own = start.data.stepId.slice("undo-".length);
  const step = log
    .filter(isKind("step.started"))
    .find(({ data }) => data.stepId === own)!;
  const undo = recordOf(step)["undo"] as Json;
  const { outputAs } = undo as { outputAs?: string };
  const first = log
    .filter(isKind("step.started"))
    .find(({ data }) => data.stepId === start.data.stepId)!;
  const gave = gaveBy(log.slice(0, first.seq - 1), own);
  const isKnown =
    gave.length > 0 && gave.every((one) => Bun.deepEquals(one, gave[0]));
  const written = withOf(undo);
  const whole = { ...(written as Json), [outputAs ?? ""]: gave[0] };
  // One too deep to be recorded is too deep to be sent.
  const isSent = outputAs !== undefined && isKnown && depthOf(whole) <= 32;
  const wanted = isSent ? whole : written;
  const sent = recordOf(start);
  return Bun.deepEquals(withOf(sent), wanted) && !("outputAs" in sent);
}

const DOUBTFUL = new Set(["timeout", "interrupted", "aborted", "port-error"]);

// The steps an attempt of which ended with nobody knowing what it did.
export function inDoubt(log: readonly Event[]): string[] {
  const effects = new Set(
    log
      .filter(isKind("step.started"))
      .filter((start) => CALLED.some((key) => key in recordOf(start)))
      .map(({ data }) => data.stepId as string),
  );
  // A child that a running step hears of was not asked by it to end.
  const cutOff = new Set(
    log
      .filter(isKind("input.childEnded"))
      .filter(({ data: { end } }) => {
        const isLeft = end.error?.code === "not-undone";
        return end.status === "cancelled" || isLeft;
      })
      .map(({ id }) => id as string),
  );
  const failed = log
    .filter(isKind("step.failed"))
    .filter(
      ({ data, causationId }) =>
        DOUBTFUL.has(data.error.code ?? "") ||
        // An undo that hears of its child may let the next one begin, and
        // that fail at once: of the children's ends only its own counts.
        (cutOff.has(causationId ?? "") && data.error.code !== "not-carried"),
    )
    .map(({ data }) => data.stepId as string);
  return [...new Set(failed.filter((id) => effects.has(id)))].toSorted();
}

// Whether a call or a child of the step had not answered by this point.
export function isAtWork(log: readonly Event[], step: string): boolean {
  const calls = log.flatMap((e) => {
    if (e.kind === "child.spawned") {
      return e.data.stepId === step ? [e.data.childRunId as string] : [];
    }
    const { intentId = "" } = e.data as { intentId?: string };
    const isOwn = intentId.replace(/-\d+$/u, "") === step;
    return isOwn && e.kind.startsWith("intent.") ? [intentId] : [];
  });
  const answered = new Set(
    log.flatMap((e) => {
      if (e.kind === "input.childEnded") return [e.data.childRunId as string];
      const isAnswer = e.kind.startsWith("outcome.");
      return isAnswer ? [(e.data as { intentId: string }).intentId] : [];
    }),
  );
  return calls.some((id) => !answered.has(id));
}

const hasFired = (log: readonly Event[], timerId: string): boolean =>
  log.some((e) => e.kind === "input.timer" && e.data.timerId === timerId);

// An undo begins once its step is settled and none of its calls is at work,
// or the step's time has passed once more.
export function isBegunInTime(log: readonly Event[], at: number): boolean {
  const { data } = log[at] as Started;
  const own = data.stepId.slice("undo-".length);
  const before = log.slice(0, at);
  return !isAtWork(before, own) || hasFired(before, `quiet-${own}`);
}
