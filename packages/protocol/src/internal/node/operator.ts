import { type } from "arktype";
import { failure } from "../ports/abort.ts";
import { Trigger } from "../events/decisions.ts";
import { Name, RunId, type ExecutorId } from "../shapes/ids.ts";
import { Sigs } from "../shapes/proof.ts";
import type { RunState } from "../projections/run-state.ts";
import type { RunStatusView } from "../projections/run-status.ts";
import type { DirectorId } from "./registry.ts";
import type { WaitingOn } from "./report.ts";
import {
  PrincipalId,
  objectOnly,
  safeInteger,
  type Failure,
  type IsoTime,
  type Labels,
} from "../shapes/misc.ts";

// The bodies of a hub's operator routes: what a server
// checks and a client sends, so both read the same shapes.

// `POST /runs`: a run id the caller picks, so a retried request cannot start a
// second run, or none for the server to mint. `directorRef` is a name
//; the executor resolves it. `labels` say what the run is for,
// checked by `startRequested`; a server replaces `principal` with the caller it
// authenticated and keeps `sigs` as given. `directorHash`
// names the version to start under: a canary, or one side of
// a comparison. `pool` is where it runs.
// `scheduleToStartMs` bounds how long the run may wait for its first
// executor before the node fails it; none, no bound.
export const StartRequest = type({
  directorRef: Name,
  trigger: Trigger,
  "directorHash?": "string > 0",
  "pool?": Name,
  "scheduleToStartMs?": safeInteger(1),
  "runId?": RunId,
  "principal?": PrincipalId,
  "sigs?": Sigs,
  "labels?": objectOnly(type("Record<string, string>")),
});
export type StartRequest = typeof StartRequest.infer;

// `POST /runs`'s answer.
export interface Started {
  readonly runId: RunId;
}

// `POST /runs/:id/cancel`: why, in the operator's words. A server replaces
// `principal` with the caller it authenticated and keeps `sigs` as given; any
// other key is refused, so nothing sent is dropped unseen.
export const CancelRequest = type({
  "+": "reject",
  reason: "string > 0",
  "principal?": PrincipalId,
  "sigs?": Sigs,
});
export type CancelRequest = typeof CancelRequest.infer;

const DirectorIds = type({
  "+": "reject",
  ref: Name,
  hash: "string > 0",
}).array();

// `POST /work/claim`: the caller is named by its credential, not its body.
// `directors` and `previous`, when given, the directors
// the caller serves and the older versions it keeps, each by ref and hash;
// a run is offered to it only if `pickDirector` over them resolves the
// run's ref and the hash it is under. `max: 0` takes no
// run and never waits. `waitMs`, as on `inbox.pull`: with nothing to offer,
// the node holds the call up to that long (at most 30 s) and answers once a
// run is offerable to this caller, else empty at the deadline. `format` is
// the format the caller writes: a node refuses, 409
// `unfit`, a claim in a format it does not take. Closed, so a
// key a hub does not know is refused, never ignored.
export const ClaimRequest = type({
  "+": "reject",
  format: safeInteger(1),
  max: safeInteger(0),
  "waitMs?": safeInteger(0),
  "directors?": DirectorIds,
  "previous?": DirectorIds,
});
export type ClaimRequest = typeof ClaimRequest.infer;

// A claim's answer: the runs offered. Advice: the caller acquires each.
export interface Claimed {
  readonly runIds: readonly RunId[];
}

// `work.identity`'s answer: the caller's own credential as the
// node holds it, the id it acquires and appends as, the directors it
// serves, the refs its runs may spawn, the pools it stands in and the
// labels every run it reaches carries. A worker reads it before it claims.
export interface ExecutorIdentity {
  readonly executorId: ExecutorId;
  readonly serves: readonly string[];
  readonly spawns?: readonly string[];
  readonly pools?: readonly Name[];
  readonly scope?: Labels;
}

// `POST /work/directors`: what one hub process heard from the
// claims made to it, by credential. Advice, as a claim's answer is: another
// process heard other claims, and this one forgets on restart. `since` is
// when it began to listen.
export interface ServedDirectors {
  readonly since: IsoTime;
  readonly executors: readonly ServedExecutor[];
}

// One credential's claims: what it grants (`serves`, `pools`, `scope`, as
// the door holds it to them), what its last claim named (`directors` and
// `previous`, each `{ ref, hash }`; absent when it named none and so serves
// every ref `serves` covers), when that was, and its latest claims the hub
// refused, each with the reason the worker was told, oldest first.
export interface ServedExecutor {
  readonly executorId: ExecutorId;
  readonly serves: readonly string[];
  readonly pools?: readonly Name[];
  readonly scope?: Labels;
  readonly directors?: readonly DirectorId[];
  readonly previous?: readonly DirectorId[];
  readonly claimedAt?: IsoTime;
  readonly refusals: readonly ClaimRefusal[];
}

export interface ClaimRefusal {
  readonly at: IsoTime;
  readonly error: string;
  readonly detail: string;
}

// Every refusal's body: `error` names the kind, `detail` says what to fix
// in the words a local node throws for the same mistake.
export const Problem = type({ error: "string", "detail?": "string" });
export type Problem = typeof Problem.infer;

// A row of `GET /runs` and of the feed: the run's status, how far its log
// has gone, and what it waits on as its own report says. Its status's
// `erased` says when the run's content was erased whole.
export type RunRow = RunStatusView & {
  readonly head: number;
  readonly waitingOn?: WaitingOn;
};

// `GET /runs`, and each frame of `GET /feed`: `cursor` resumes after the
// last row, as `ListRunsResult.cursor` does.
export interface RunsPage {
  readonly runs: readonly RunRow[];
  readonly cursor?: string;
}

// A `RunState` as JSON, whose id sets arrive as records.
export type ServedState = Omit<RunState, "inputIds" | "intentIds"> & {
  readonly inputIds: Readonly<Record<string, true>>;
  readonly intentIds: Readonly<Record<string, true>>;
};

// What starts a run: `input` is the payload of a manual trigger, and
// `trigger` any other trigger.
export type RunInput =
  | { readonly input?: unknown; readonly trigger?: never }
  | { readonly trigger: Trigger; readonly input?: never };

// `principal` is who asks, as the node authenticated them, and `sigs` what they
// signed; `labels` what the run is for (§3.1); `hash` the version of the
// director to start under, when not the one current where it runs (§8.3);
// `pool` where it runs (§3.1); `scheduleToStartMs` how long it may wait
// for its first executor before the node fails it (§3.1).
export type StartOptions = RunInput & {
  readonly runId?: string;
  readonly hash?: string;
  readonly pool?: Name;
  readonly scheduleToStartMs?: number;
  readonly principal?: string;
  readonly sigs?: Sigs;
  readonly labels?: Readonly<Record<string, string>>;
};

// The `POST /runs` body for a director and the options a node or client was
// given to start it with.
export function startRequest(
  directorRef: Name,
  start: StartOptions,
): StartRequest {
  const { runId, principal, sigs, labels, hash, pool, scheduleToStartMs } =
    start;
  return {
    directorRef,
    trigger: triggerOf(start),
    ...(runId === undefined ? {} : { runId }),
    ...(hash === undefined ? {} : { directorHash: hash }),
    ...(pool === undefined ? {} : { pool }),
    ...(scheduleToStartMs === undefined ? {} : { scheduleToStartMs }),
    ...(principal === undefined ? {} : { principal }),
    ...(sigs === undefined ? {} : { sigs }),
    ...(labels === undefined ? {} : { labels }),
  };
}

// The trigger a `RunInput` names: `manual` with `input` (null when absent)
// unless it names a trigger.
export function triggerOf(run: RunInput): Trigger {
  if (run.trigger !== undefined && run.input !== undefined) {
    throw new Error("give input or trigger, not both");
  }
  return run.trigger ?? { type: "manual", payload: run.input ?? null };
}

const PROBLEMS: Readonly<Record<string, readonly [number, string]>> = {
  "invalid-request": [400, "bad request"],
  "no-such-run": [404, "no such run"],
  "not-found": [404, "not found"],
  denied: [403, "denied"],
  "run-ended": [409, "run ended"],
  "run-exists": [409, "run exists"],
  "run-deleted": [410, "run deleted"],
  "run-busy": [409, "run busy"],
  "unknown-module": [409, "unknown module"],
  "unsupported-format": [409, "unsupported format"],
  "too-large": [413, "too large"],
  "run-live": [409, "run live"],
  "value-in-use": [409, "value in use"],
  "values-inline": [409, "values inline"],
  "run-erased": [409, "run erased"],
  "blob-not-held": [409, "blob not held"],
  "run-closed": [409, "run closed"],
};

// The answer to a node procedure's refusal: its status and
// body, the Failure's message as `detail`. A code the table does not name
// is a server fault, answered without its message.
export function problemOf(error: Failure): { status: number; body: Problem } {
  const known = PROBLEMS[error.code ?? ""];
  if (known === undefined) {
    return { status: 500, body: { error: "internal error" } };
  }
  const [status, kind] = known;
  return { status, body: { error: kind, detail: error.message } };
}

// The Failure a refusal over HTTP answers for, read back through the table
// `problemOf` answers by, so a client's refusal carries the code the node's
// own does. A status and `error` the table does not pair, a 401 or a 500
// among them, carry no code.
export function failureOf(status: number, problem: Problem): Failure {
  const code = Object.entries(PROBLEMS).find(
    ([, [known, error]]) => known === status && error === problem.error,
  )?.[0];
  return failure({
    message: problem.detail ?? `${problem.error} (${String(status)})`,
    code,
  });
}
