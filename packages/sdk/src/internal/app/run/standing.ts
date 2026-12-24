import type {
  Failure,
  OpenGate,
  RunReport,
  WaitingOn,
} from "@corbits-experimental/core-protocol";
import { isStuck, problemOf } from "../changed.ts";
import { Failed, isFailed } from "../failed.ts";
import { versionsOf, type AnyDirector } from "../typed.ts";
import type { Gate, Standing } from "./types.ts";
import type { One } from "./saying.ts";

/** Refuses a run that is of another definition than its caller says. */
export function sameKind(
  id: string,
  ref: string | undefined,
  d: AnyDirector | undefined,
): void {
  if (d === undefined || ref === undefined || d.ref === ref) return;
  throw new Failed(
    {
      code: "another-definition",
      message: `run ${id} is of ${ref} and not of ${d.ref}: open it with ${ref}`,
    },
    id,
  );
}

/** Tells where a run goes on in another version than its caller holds: what it gives is read as that one's all the same. */
export function tellOther(
  { door, d, isBegun }: One,
  { status }: { readonly status: { readonly directorHash?: string } },
): void {
  const { directorHash: hash } = status;
  // Here a run is of the very definition it was begun with; and an agent goes on whatever it now says.
  if (!door.othersWork || hash === undefined) return;
  if (d === undefined || !("version" in d)) return;
  const held = isBegun ? [d] : versionsOf(d);
  if (held.some((one) => one.hash === hash)) return;
  door.say(
    `other:${d.ref}:${hash}`,
    `a worker has runs of ${d.ref} go on in another version than the one here, ${String(d.version)}, and what they give is that version's: bring a new version to the workers first, and then to whoever starts its runs`,
  );
}

/** Why a run failed, where what its undo came to stands in front of that: the first reason is the `cause`. */
export async function withCause(
  { door, id }: One,
  error: Failed,
): Promise<Failed> {
  if (!isFailed(error, "not-undone") || error.cause) return error;
  const ended = (await door.events(id)).find(
    (e) => (e.kind as string) === "durable:ended",
  );
  const { data } = (ended?.data ?? {}) as { data?: { error: Failure } };
  const first = data?.error;
  return first ? Object.assign(error, { cause: new Failed(first, id) }) : error;
}

/** Refuses to read what a run held where that was erased. */
export function notErased(
  id: string,
  { status }: { readonly status: { readonly erased?: string } },
): void {
  if (status.erased === undefined) return;
  const message = `what run ${id} was given and what it gave was erased at ${status.erased}: only its log is left, and that without the values`;
  throw new Failed({ code: "erased", message }, id);
}

// A run of an earlier version is read as that version reads it.
function outputOf(r: RunReport<unknown>, d: AnyDirector | undefined): unknown {
  const { status } = r.state as {
    status: { directorHash?: string };
  };
  const by =
    d && (versionsOf(d).find((one) => one.hash === status.directorHash) ?? d);
  return by?.read ? by.read(r.output) : r.output;
}

// Begun here, under this very code, and it does not do the same again: the fault is the code's.
function notReplayed(r: RunReport<unknown>): Failed | undefined {
  const { status } = r.state as { status: { directorHash?: string } };
  // A gate of the run opened under another version is left from before (rule director-version.parked).
  const isNow = ({ runId, parked }: OpenGate): boolean =>
    runId !== r.runId || parked?.directorHash === status.directorHash;
  const stuck = r.gates.find((g) => isStuck(g) && isNow(g));
  if (!stuck) return undefined;
  const { step = "?", why = "?" } = problemOf(stuck);
  return new Failed(
    {
      code: "does-not-replay",
      message: `the workflow did not do the same when run again (step ${step}: ${why}): what it reads besides its input and its steps, a clock or a random number say, must come from a step`,
    },
    r.runId,
  );
}

export function standingOf<Out>(
  r: RunReport<unknown>,
  gates: readonly Gate[],
  { d, isOurs }: { d: AnyDirector | undefined; isOurs: boolean },
): Standing<Out> {
  const said = { gates: [], ...(r.reply ? { reply: r.reply } : {}) };
  if (r.status === "completed") {
    return { status: "completed", output: outputOf(r, d) as Out, ...said };
  }
  if (r.status !== "running") {
    const message = `the run was ${r.status}`;
    const error = new Failed(r.error ?? { code: r.status, message }, r.runId);
    return { status: r.status as "failed", error, ...said };
  }
  const broken = isOurs ? notReplayed(r) : undefined;
  if (broken) return { status: "failed", error: broken, ...said };
  const waitingOn = r.waitingOn as WaitingOn;
  return { status: "waiting", waitingOn, ...said, gates };
}

/** What a run waits for, in words; `gates` by their names. */
export function waitsFor(
  waitingOn: WaitingOn,
  gates: readonly string[],
): string {
  if (gates.length > 0) return `a person at ${gates.join(", ")}`;
  return /^[aeiou]/u.test(waitingOn) ? `an ${waitingOn}` : `a ${waitingOn}`;
}
