import { MAX_DEPTH, nestsTooDeep, parse } from "../shapes/parse.ts";
import { PARENT_TRIGGER } from "../shapes/child-link.ts";
import { randomId } from "../ambient.ts";
import { MAX_EVENT_BYTES, SIGS_FIX, signedOver } from "../blobs/spill.ts";
import { nameRefusal, RunId } from "../shapes/ids.ts";
import type { StartRequest } from "./operator.ts";
import type { RunState } from "../projections/run-state.ts";
import type { RunStates } from "./run-states.ts";
import {
  MAX_LABELS,
  NODE_LABELS,
  refuse,
  ROOT_LABEL,
  type Failure,
} from "../shapes/misc.ts";
import {
  startRun,
  type StartDuty,
  type StartNode,
  type StartResult,
} from "./start.ts";

// What an operator's call does to a node, procedures every node runs alike
//, so a local runtime and the hub refuse the same
// mistake in the same words. A refusal is a Failure whose code `problemOf`
// answers over HTTP.

// A run created by `startRequested` or `forkRun`, or why not.
export type NewRun = { ok: true; runId: RunId } | { ok: false; error: Failure };

// A run a caller named, or why not.
export type Found =
  { ok: true; runId: RunId; state: RunState } | { ok: false; error: Failure };

// A run id from a caller, or `invalid-request` naming the issues.
export function runIdOf(value: string): NewRun {
  const parsed = parse(RunId, value);
  if (parsed.ok) return { ok: true, runId: parsed.value };
  return refuse("invalid-request", `run id: ${parsed.issues.join("; ")}`);
}

// Refusals more than one procedure gives, in the same words.
export const noSuchRun = (runId: string): { ok: false; error: Failure } =>
  refuse("no-such-run", `no such run ${runId}`);
export const runDeleted = (runId: RunId): { ok: false; error: Failure } =>
  refuse("run-deleted", `run ${runId} was deleted: a run id is used once`);
export const runBusy = (runId: RunId): { ok: false; error: Failure } =>
  refuse("run-busy", `run ${runId} is held by another executor`);

// The id a caller gave a new run, or one `node.ids` mints, checked.
export function newRunId(node: StartNode, given: string | undefined): NewRun {
  return runIdOf(given ?? (node.ids ?? randomId)());
}

// The run `value` names and its state: `invalid-request` for a malformed
// id, `no-such-run` for one with no log.
export async function findRun(
  node: { readonly states: Pick<RunStates, "state"> },
  value: string,
  signal?: AbortSignal,
): Promise<Found> {
  const id = runIdOf(value);
  if (!id.ok) return id;
  const state = await node.states.state(id.runId, signal);
  if (state.head === 0) return noSuchRun(id.runId);
  return { ok: true, runId: id.runId, state };
}

// A label name (§3.1).
const LABEL_NAME = /^[A-Za-z0-9._-]{1,64}$/u;

// Why `labels` cannot be a run's, in words that say the rule, or undefined.
function labelsProblem(
  labels: Readonly<Record<string, string>>,
): string | undefined {
  const names = Object.keys(labels);
  if (names.length > MAX_LABELS) {
    return `a run takes at most ${String(MAX_LABELS)} labels, not ${String(names.length)}`;
  }
  const name = names.find((key) => !LABEL_NAME.test(key));
  if (name !== undefined) {
    return `label name ${JSON.stringify(name)} must be 1 to 64 letters, digits, ".", "_" or "-"`;
  }
  const reserved = names.find((key) => key.startsWith(NODE_LABELS));
  if (reserved !== undefined) {
    return `label ${reserved}: a label beginning ${NODE_LABELS} is the node's to write`;
  }
  const long = names.find((key) => {
    const length = [...(labels[key] ?? "")].length;
    return length < 1 || length > 256;
  });
  return long === undefined
    ? undefined
    : `label ${long} must have a value of 1 to 256 characters`;
}

// What a start too large for an event is told to do (§3.7).
const NO_BLOBS_FIX =
  ": give the node a blob store (ports.blobs) and its trigger's payload leaves the log";
const SPILLED_FIX = ", even with its payloads in the node's blob store";

const positive = (ms: number): boolean => Number.isSafeInteger(ms) && ms >= 1;

// Why a start an operator asked for cannot be a run's, in words that say
// the rule, or undefined.
function startProblem(req: Omit<StartRequest, "runId">): string | undefined {
  const { directorRef, trigger, labels, pool, scheduleToStartMs } = req;
  const ref = nameRefusal(directorRef);
  if (ref) return `directorRef: ${ref.message}`;
  const where = pool === undefined ? undefined : nameRefusal(pool);
  if (where) return `pool: ${where.message}`;
  if (scheduleToStartMs !== undefined && !positive(scheduleToStartMs)) {
    return `scheduleToStartMs: ${String(scheduleToStartMs)} is not a whole number of milliseconds of at least 1`;
  }
  const wrong = labels && labelsProblem(labels);
  if (wrong) return wrong;
  // A run's parent is read from its trigger (`PortContext.parentRunId`, the
  // bytes a child is handed), so only the node names one, for the children
  // it starts.
  return trigger.type === PARENT_TRIGGER
    ? `trigger type ${PARENT_TRIGGER} is the node's, for the children it starts`
    : undefined;
}

// Starts the run an operator asked for (§3.1) under the id it names, or
// one `node.ids` mints, with the director's hash, `principal` and `labels` when
// given and the node's `run.root` label naming the run itself:
// `invalid-request` for a ref that is no name, labels a run cannot have or
// a `parent` trigger.
export async function startRequested(
  node: StartNode,
  req: Omit<StartRequest, "runId"> & { readonly runId?: string },
  signal?: AbortSignal,
): Promise<NewRun> {
  const id = newRunId(node, req.runId);
  if (!id.ok) return id;
  const { runId } = id;
  const problem = startProblem(req);
  if (problem) return refuse("invalid-request", problem);
  const { directorRef, trigger, principal, sigs, labels, directorHash, pool } =
    req;
  const { scheduleToStartMs } = req;
  const duty = {
    runId,
    directorRef,
    trigger,
    ...(directorHash === undefined ? {} : { directorHash }),
    ...(pool === undefined ? {} : { pool }),
    ...(scheduleToStartMs === undefined ? {} : { scheduleToStartMs }),
    ...(principal === undefined ? {} : { principal }),
    ...(sigs === undefined ? {} : { sigs }),
    labels: { ...labels, [ROOT_LABEL]: runId },
  };
  const { runId: _id, ...data } = duty;
  // Measured as the event it becomes, whose envelope nests the trigger
  // further than the request did.
  if (nestsTooDeep({ data })) {
    const message = `the run.started this start writes nests deeper than ${String(MAX_DEPTH)} arrays and objects, which no event may`;
    return refuse("invalid-request", message);
  }
  const started = await startRun(node, duty, signal);
  return newRun(
    started,
    runId,
    started === "too-large" ? fixOf(node, duty) : "",
  );
}

// Room left for the envelope the executor puts around an input: four ids
// of at most 128 characters, a time, a link and a signature.
export const ENVELOPE_BYTES = 1_024;

// What would make a start too large for an event fit.
function fixOf(node: StartNode, duty: StartDuty): string {
  const { runId: _runId, ...data } = duty;
  if (signedOver({ kind: "run.started", data }, ENVELOPE_BYTES)) {
    return SIGS_FIX;
  }
  return node.ports.blobs === undefined ? NO_BLOBS_FIX : SPILLED_FIX;
}

// A run's first append as a `NewRun`: `run-exists` when the id has a log,
// `run-deleted` when it had one that was deleted (a run id is used once),
// `run-busy` when another node holds its lease, `too-large`
// with `fix` saying what would make it fit: a blob store for a node with none,
// a smaller start for one whose payloads already left the event, fewer
// signatures when they alone are over.
export function newRun(
  started: StartResult,
  runId: RunId,
  fix = NO_BLOBS_FIX,
): NewRun {
  if (started === "started") return { ok: true, runId };
  if (started === "too-large") {
    const message = `run ${runId}'s run.started is over the ${String(MAX_EVENT_BYTES)} bytes an event may be${fix}`;
    return refuse("too-large", message);
  }
  if (started === "deleted") return runDeleted(runId);
  if (started === "blob-not-held") {
    const message = `run ${runId}'s start names bytes the run does not hold at the size it states: put them into the run first`;
    return refuse("blob-not-held", message);
  }
  return started === "exists"
    ? refuse("run-exists", `run ${runId} already exists`)
    : runBusy(runId);
}
