import type { NewEvent, NewInput } from "../events/schema.ts";
import { matchName, NODE_IDS, type Name, type RunId } from "../shapes/ids.ts";
import { classOf } from "../events/kinds.ts";
import type {
  AcquireRequest,
  Holder,
  ReleaseRequest,
  RenewRequest,
} from "../ports/lease.ts";
import type { AppendRequest } from "../ports/log-store.ts";
import { hasLabels, type Labels } from "../shapes/misc.ts";
import { inputRefusal } from "./door-inputs.ts";
import { UNSERVED_CODES } from "../shapes/failure-codes.ts";

// An executor's credential as a node's door judges it: who it
// is, the directors whose runs it serves, the refs its runs may spawn, the
// pools it stands in and the labels every run it reaches carries. The
// secret it is presented with is the node's, never the door's.
export interface ExecutorCredential {
  readonly id: Name;
  readonly serves: readonly string[];
  readonly spawns?: readonly string[];
  readonly pools?: readonly Name[];
  readonly scope?: Labels;
}

// A run as its `run.started` names it, with its log's head.
export interface DoorRun {
  readonly directorRef: string;
  readonly pool?: Name;
  readonly labels?: Labels;
  readonly head: number;
}

// Whether a credential reaches a run: it serves the run's director, it
// lists the run's pool when the run names one, and the run carries its
// scope. What a claim offers it and what it may touch. The pool is listed
// by name, never by pattern, and `serves: ["*"]` covers no pool: where a
// run runs is a separate grant from what it runs.
export function reaches(
  credential: ExecutorCredential,
  run: Omit<DoorRun, "head">,
): boolean {
  const { serves, pools, scope } = credential;
  const served = serves.some((pattern) => matchName(pattern, run.directorRef));
  const placed = run.pool === undefined || pools?.includes(run.pool) === true;
  return served && placed && hasLabels(run.labels, scope);
}

// A credential trusted with every run: it serves `*` and has no scope.
// Only such a credential lists across runs or touches a run with no log.
export function reachesEvery(credential: ExecutorCredential): boolean {
  return credential.serves.includes("*") && credential.scope === undefined;
}

// The refs a credential's runs may spawn: what it lists, else anything for
// a credential that serves `*` and nothing for one that does not.
export function spawnsOf(credential: ExecutorCredential): readonly string[] {
  return credential.spawns ?? (credential.serves.includes("*") ? ["*"] : []);
}

// A call an executor makes, by its operation, its body as
// the operation's parser read it. Only the executor's operations are
// carried: a node's own are no remote operation.
export type ExecutorCall =
  | { readonly operation: "log-store.append"; readonly body: AppendRequest }
  | { readonly operation: "lease.acquire"; readonly body: AcquireRequest }
  | { readonly operation: "lease.renew"; readonly body: RenewRequest }
  | { readonly operation: "lease.release"; readonly body: ReleaseRequest }
  | {
      readonly operation: RunOperation;
      readonly body: { readonly runId: RunId };
    }
  | { readonly operation: WorkOperation; readonly body: unknown };

const READS = [
  "log-store.read",
  "log-store.head",
  "blobs.get",
  "blobs.stat",
] as const;
const HOLDER_WRITES = ["inbox.pull", "inbox.ack", "blobs.put"] as const;
type RunOperation = (typeof READS)[number] | (typeof HOLDER_WRITES)[number];
type WorkOperation = "work.identity" | "work.claim";

// What the node knows when it judges a call on a run: the run, none for a
// run with no log; the live lease, none when nobody holds it; and, for an
// append that writes inputs, the inbox's copies of the run's inputs.
export interface DoorFacts {
  readonly run?: DoorRun;
  readonly holder?: Holder;
  readonly inbox?: readonly NewInput[];
}

// `error` names the kind of refusal and `detail` what to change, never a
// secret. A node answers `lease lost` and `sequence conflict` on an append,
// a renew and a release as those ports answer them.
export interface DoorRefusal {
  readonly status: number;
  readonly error: string;
  readonly detail: string;
}

const refuse = (
  status: number,
  error: string,
  detail: string,
): DoorRefusal => ({
  status,
  error,
  detail,
});
const forbidden = (detail: string): DoorRefusal =>
  refuse(403, "forbidden", detail);

const NO_START =
  "an executor starts no run: an operator starts it with POST /runs";
const NO_RETIRE =
  "an executor retires no lease: an operator erases or deletes an ended run with POST /runs/:id/erase or DELETE /runs/:id";
const NO_ERASE =
  "an executor erases nothing: the node records an erasure, which an operator orders with POST /runs/:id/erase";

const NO_UNSERVED =
  "an executor fails no run schedule-to-start-exceeded or unserved-after-start: the node gives those codes to a run whose work no executor took in time";

// The node's failure of a run whose work no executor took: its verdict, which no executor may forge.
const unservedFailure = (event: NewEvent): boolean =>
  event.kind === "run.failed" &&
  UNSERVED_CODES.has(
    (event.data as { readonly error?: { readonly code?: string } }).error
      ?.code ?? "",
  );

// An executor calls as the id its credential names, and no other.
const notThisExecutor = (detail: string): DoorRefusal =>
  refuse(403, "not-this-executor", detail);

// Why an executor holding `credential` may not make `call`, or undefined
//: the reach rules first, then who it is, then the lease, then
// what an append writes. `work`'s operations name no run: a claim offers
// only what the credential reaches.
export function executorRefusal(
  credential: ExecutorCredential,
  call: ExecutorCall,
  facts: DoorFacts,
): DoorRefusal | undefined {
  if (call.operation === "work.identity" || call.operation === "work.claim") {
    return undefined;
  }
  const { runId } = call.body as { readonly runId: RunId };
  const { run } = facts;
  const reached =
    run === undefined ? reachesEvery(credential) : reaches(credential, run);
  if (!reached) return refuse(404, "no such run", `no such run ${runId}`);
  return onRun(credential, call, facts);
}

function onRun(
  credential: ExecutorCredential,
  call: ExecutorCall,
  facts: DoorFacts,
): DoorRefusal | undefined {
  const { id } = credential;
  switch (call.operation) {
    case "lease.acquire": {
      const { executorId } = call.body;
      return executorId === id
        ? undefined
        : notThisExecutor(
            `executor ${id} acquires as ${executorId}: a credential acquires as its own id, ${id}`,
          );
    }
    case "lease.renew":
      return held(id, call.body.runId, facts.holder, call.body.lease);
    case "lease.release":
      if (call.body.retire === true) return forbidden(NO_RETIRE);
      return held(id, call.body.runId, facts.holder, call.body.lease);
    case "log-store.append":
      return appendRefusal(credential, call.body, facts);
    default:
      return (HOLDER_WRITES as readonly string[]).includes(call.operation)
        ? held(id, (call.body as { runId: RunId }).runId, facts.holder)
        : undefined;
  }
}

// The live lease must be this credential's, and the one the call names.
function held(
  id: Name,
  runId: RunId,
  holder: Holder | undefined,
  lease?: number,
): DoorRefusal | undefined {
  const ours = holder?.executorId === id;
  if (ours && (lease === undefined || holder?.lease === lease))
    return undefined;
  const which = lease === undefined ? "" : ` with lease ${String(lease)}`;
  return refuse(
    409,
    "lease lost",
    `run ${runId} is not held by executor ${id}${which}: acquire its lease first`,
  );
}

// What of the node's seal an event an executor sends carries. Only the
// node links and proves: a proof it kept from an
// executor would vouch for an event its door never admitted, such as one
// replayed from another run whose chain matches up to it.
function sealedFields(event: NewEvent): string | undefined {
  const fields = [
    event.prev === undefined ? undefined : "prev",
    event.proof === undefined ? undefined : "proof",
  ].filter((field) => field !== undefined);
  return fields.length === 0 ? undefined : fields.join(" and ");
}

function appendRefusal(
  credential: ExecutorCredential,
  req: AppendRequest,
  facts: DoorFacts,
): DoorRefusal | undefined {
  const { id } = credential;
  const { events, expectedSeq = 0, lease } = req;
  if (expectedSeq === 0 && events.length > 0) return forbidden(NO_START);
  for (const [i, event] of events.entries()) {
    const { kind, actor } = event;
    const at = `events[${String(i)}] (${kind})`;
    if (kind === "values.erased") return forbidden(`${at}: ${NO_ERASE}`);
    if (unservedFailure(event)) return forbidden(`${at}: ${NO_UNSERVED}`);
    const sealed = sealedFields(event);
    if (sealed !== undefined) {
      return forbidden(
        `${at} carries ${sealed}: the node seals its logs, so send events without prev or proof`,
      );
    }
    if (actor.executorId !== id) {
      return notThisExecutor(
        `${at} names executor ${actor.executorId}: executor ${id} appends as ${id}`,
      );
    }
    if (event.id.startsWith(NODE_IDS)) {
      return refuse(
        400,
        "bad request",
        `${at} has id ${event.id}: an id beginning ${NODE_IDS} is the node's to mint`,
      );
    }
    if (actor.lease !== lease) {
      return forbidden(
        `${at} names lease ${String(actor.lease)}, and the append lease ${String(lease)}: an event names the lease it is appended under`,
      );
    }
  }
  const lost = held(id, req.runId, facts.holder, lease);
  if (lost !== undefined) return lost;
  const head = facts.run?.head ?? 0;
  if (events.length === 0 || expectedSeq < head) return undefined;
  if (expectedSeq > head) {
    return refuse(
      409,
      "sequence conflict",
      `run ${req.runId} is at seq ${String(head)}, and the append expects ${String(expectedSeq)}: read the log and append at its head`,
    );
  }
  return writes(credential, req, facts);
}

// What an append that writes may hold: each input as the inbox holds it,
// and children of refs the credential may spawn.
function writes(
  credential: ExecutorCredential,
  req: AppendRequest,
  facts: DoorFacts,
): DoorRefusal | undefined {
  for (const [i, event] of req.events.entries()) {
    const at = `events[${String(i)}] (${event.kind})`;
    if (event.kind === "child.spawned") {
      const ref = event.data.directorRef;
      const allowed = spawnsOf(credential).some((p) => matchName(p, ref));
      if (!allowed) {
        return forbidden(
          `${at} starts ${ref}, which executor ${credential.id} may not spawn: give its credential spawns that cover ${ref}`,
        );
      }
    } else if (classOf(event.kind) === "input") {
      const problem = inputRefusal(event, facts.inbox ?? []);
      if (problem !== undefined) return forbidden(`${at} ${problem}`);
    }
  }
  return undefined;
}
