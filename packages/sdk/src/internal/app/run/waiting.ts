import type { RunReport } from "@corbits-experimental/core-protocol";
import { Failed } from "../failed.ts";
import { after } from "./answers.ts";
import type { Door } from "./door.ts";
import { nameOf } from "./gate.ts";
import type { One } from "./saying.ts";
import { notErased, sameKind, tellOther, waitsFor } from "./standing.ts";

// How soon a run that rests is looked at again: another process may have moved it, and says nothing here.
const FIRST_MS = 1000;
const MOST_MS = 15_000;
// How long a wait is before `onWarning` hears what for.
const TOLD_MS = 3000;
// A hub cannot tell a run that a worker is long at from one that nobody has: it is looked at so often before that is told.
const STILL = 5;

type Report = RunReport<unknown>;
export type { One };
/** What a wait is for: `read` gives it where it is there, and `code` and `hint` say what is wrong where it cannot come; without a hint, what would bring it. */
export interface Awaited<T> {
  readonly read: (r: Report) => T | undefined;
  readonly code: string;
  readonly hint?: string;
}

const closed = (id: string): Failed =>
  new Failed(
    {
      code: "closed",
      message:
        "the runtime was closed while the run was still under way: await its output before the runtime goes out of scope",
    },
    id,
  );
const refOf = (r: Report): string | undefined =>
  (r.state as { status: { directorRef?: string } }).status.directorRef;
const headOf = (r: Report): number => (r.state as { head: number }).head;

/** Where the run rests: what was answered is taken, and it has ended or waits on somebody. */
export async function rested(one: One): Promise<Report> {
  const { door, answers, id, d } = one;
  const report = await door.report(id, d);
  sameKind(id, refOf(report), d);
  notErased(id, report.state as Parameters<typeof notErased>[1]);
  tellOther(one, report.state as Parameters<typeof tellOther>[1]);
  if (report.status !== "running") return report;
  if (door.isClosed()) throw closed(id);
  const isAnswered = report.gates.some((g) => answers.has(g));
  if (report.waitingOn !== undefined && !isAnswered) return report;
  await (isAnswered ? answers.past(id) : after(20));
  return rested(one);
}

interface Reason {
  readonly what: string;
  /** What would bring it. */
  readonly hint: string;
  /** Nobody is there to go on with the run, whatever its caller waits for. */
  readonly isUnserved?: boolean;
}
const unservedBy = (what: string, refs: string): Reason => ({
  what,
  hint: `start a worker that serves ${refs}`,
  isUnserved: true,
});
const HINTS: Readonly<Record<string, string>> = {
  approval: "answer it, and the run goes on",
  answer: "answer it, and the run goes on",
  timer: "it goes on by itself",
};

// What the run waits for, where it waits; undefined while it is at work.
function reasonOf(report: Report): Reason | undefined {
  const { gates, waitingOn, unserved = [] } = report;
  if (waitingOn === "executor") {
    const refs = unserved
      .map(({ ref, pool }) => (pool ? `${ref} in ${pool}` : ref))
      .join(", ");
    return unservedBy(
      `a worker, and none that is connected serves ${refs}`,
      refs,
    );
  }
  if (waitingOn === undefined && headOf(report) === 1) {
    return unservedBy("a worker to take it up", refOf(report) ?? "it");
  }
  if (waitingOn === undefined || waitingOn === "child") return undefined;
  return {
    what: waitsFor(
      waitingOn,
      gates.map((g) => nameOf(g)),
    ),
    hint: HINTS[waitingOn] ?? "send it, and the run goes on",
  };
}

// Tells once what a wait is for, when it has lasted; gives what ends the telling.
function telling(
  { door, id }: One,
  reasonIn: (report: Report) => Reason | undefined,
  hint?: string,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = { head: 0, times: 0 };
  // The run is at work, as far as anybody knows.
  const stillOf = (report: Report): Reason | undefined => {
    const head = headOf(report);
    last = { head, times: head === last.head ? last.times + 1 : 1 };
    if (door.othersWork !== true || last.times < STILL) return undefined;
    const ref = refOf(report) ?? "it";
    return unservedBy(
      `its next step, and has not moved for ${String((STILL * TOLD_MS) / 1000)} s`,
      `${ref}, unless one is long at that step`,
    );
  };
  const look = async (): Promise<void> => {
    let reason: Reason | undefined;
    try {
      const report = await door.look(id);
      reason = reasonIn(report) ?? stillOf(report);
    } catch {
      return;
    }
    if (timer === undefined) return;
    if (reason === undefined) return arm();
    const how = reason.isUnserved ? reason.hint : (hint ?? reason.hint);
    door.warn(`run ${id} waits for ${reason.what}: ${how}`);
  };
  const arm = (): void => {
    timer = setTimeout(() => void look(), TOLD_MS);
  };
  arm();
  return () => {
    clearTimeout(timer);
    timer = undefined;
  };
}

const unserved = (report: Report): Reason | undefined => {
  const reason = reasonOf(report);
  return reason?.isUnserved ? reason : undefined;
};
/** Nobody has taken what the run was given, whatever else it waits for. */
export const untaken = (report: Report): Reason =>
  unserved(report) ??
  unservedBy(
    "a worker to take what it was given",
    `${refOf(report) ?? "it"}, unless one is long at a step`,
  );

/** Does what waits for a run that somebody else goes on with, and tells where nobody seems to. */
export async function told<T>(
  one: One,
  wait: () => Promise<T>,
  reasonIn = unserved,
): Promise<T> {
  const stop = one.door.othersWork ? telling(one, reasonIn) : undefined;
  try {
    return await wait();
  } finally {
    stop?.();
  }
}

async function firstEvent(
  door: Door,
  { runId, from }: { runId: string; from: number },
  signal: AbortSignal,
): Promise<void> {
  for await (const _ of door.watch(runId, from, signal)) return;
}

/** Until something happens in the run or where one of its gates is, or so long. */
export async function moved(
  one: One,
  report: Report,
  wait = FIRST_MS,
): Promise<void> {
  const { door, id } = one;
  const over = new AbortController();
  const places = new Map([[id, headOf(report) + 1]]);
  const others = [...new Set(report.gates.map((g) => g.runId))].filter(
    (runId) => runId !== id,
  );
  const states = await Promise.all(others.map((runId) => door.state(runId)));
  for (const [i, { head }] of states.entries()) {
    places.set(others[i] ?? id, head + 1);
  }
  const seen = [...places].map(([runId, from]) =>
    firstEvent(door, { runId, from }, over.signal),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, wait);
  });
  try {
    await Promise.race([...seen, late]);
  } finally {
    clearTimeout(timer);
    over.abort();
    await Promise.allSettled(seen);
  }
}

/** In a test: nobody is at work and nobody else can bring what the run waits for. */
export function waitsInVain(
  { id }: One,
  report: Report,
  { code, hint }: { readonly code: string; readonly hint?: string | undefined },
): Failed {
  const reason = reasonOf(report);
  const how = hint ?? reason?.hint ?? "nobody brings it";
  const message = `the run waits for ${reason?.what ?? "a child"}: ${how}`;
  return new Failed({ code, message }, id);
}

/** Waits until `read` finds what is wanted where the run rests. In a test nobody else can bring it, so what is not there then is an error. */
export async function wanted<T>(one: One, what: Awaited<T>): Promise<T> {
  const { door } = one;
  const { read, code, hint } = what;
  const stop = door.othersRest ? undefined : telling(one, reasonOf, hint);
  const look = async (wait: number, isLast = false): Promise<T> => {
    const report = await rested(one);
    const found = read(report);
    if (found !== undefined) return found;
    if (!door.othersRest) {
      await moved(one, report, wait);
      return look(Math.min(wait * 2, MOST_MS));
    }
    if (await door.othersRest()) return look(wait);
    // What was at work may have moved it since it was looked at.
    if (!isLast) return look(wait, true);
    throw waitsInVain(one, report, { code, hint });
  };
  try {
    return await look(FIRST_MS);
  } finally {
    stop?.();
  }
}
