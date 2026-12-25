import {
  classifyKind,
  executorRefusal,
  fillEvents,
  runState,
  unheldBytes,
  validateTransition,
  type AppendRequest,
  type DoorFacts,
  type DoorRefusal,
  type Event,
  type ExecutorCall,
  type ExecutorOperation,
  type NewEvent,
  type NewInput,
  type RunId,
  type RunState,
} from "@corbits-experimental/core-protocol";
import type { Authenticated } from "./auth.ts";
import { addressOf } from "./claims.ts";
import type { HubContext } from "./context.ts";
import type { Call } from "./http.ts";
import { Refusal, refusal } from "./refusal.ts";

// The most inputs of one run the door reads to judge an append that writes
// inputs. An input past them is refused as one the inbox does not hold, so
// a run this far behind is held up, not opened.
const INBOX_READ = 1024;

const WRITES: ReadonlySet<ExecutorOperation> = new Set<ExecutorOperation>([
  "log-store.append",
  "lease.renew",
  "lease.release",
  "inbox.pull",
  "inbox.ack",
  "blobs.put",
]);

const runIdOf = (body: unknown): RunId | undefined =>
  (body as { readonly runId?: RunId }).runId;

// Whether the append writes at the head, where what it writes is judged.
const writesAt = (req: AppendRequest, state: RunState): boolean =>
  req.events.length > 0 && (req.expectedSeq ?? 0) === state.head;

async function appendFacts(
  ctx: HubContext,
  req: AppendRequest,
  signal: AbortSignal,
): Promise<{ inbox: readonly NewInput[]; filled?: readonly NewEvent[] }> {
  const { inbox, blobs } = ctx.ports;
  const inputs = req.events.some(({ kind }) => {
    const of = classifyKind(kind);
    return of.type !== "unknown" && of.class === "input";
  });
  const spilled = req.events.some((e) => (e.blobs ?? []).length > 0);
  const [copies, filled] = await Promise.all([
    inputs ? inbox.pull({ runId: req.runId, max: INBOX_READ }, signal) : [],
    spilled ? fillEvents(blobs, req.runId, req.events, signal) : undefined,
  ]);
  return {
    inbox: copies,
    ...(filled === undefined ? {} : { filled: filled.events }),
  };
}

// What the door judges a call on by, gathered in one place: the
// run as its `run.started` names it, the live lease, and for an append that
// writes, the inbox's copies of its inputs and its events with their values
// out of the blobs, which its transition rules are judged over.
async function factsOf(
  ctx: HubContext,
  call: ExecutorCall,
  signal: AbortSignal,
): Promise<{
  facts: DoorFacts;
  state?: RunState;
  filled?: readonly NewEvent[];
}> {
  if (call.operation === "work.identity" || call.operation === "work.claim") {
    return { facts: {} };
  }
  const runId = runIdOf(call.body);
  if (runId === undefined) return { facts: {} };
  const state = await ctx.states.state(runId, signal);
  if (state.head === 0) return { facts: {} };
  const run = { ...addressOf(state), head: state.head };
  const holder = WRITES.has(call.operation)
    ? await ctx.ports.lease.holder({ runId }, signal)
    : undefined;
  const { filled, ...append } =
    call.operation === "log-store.append" && writesAt(call.body, state)
      ? await appendFacts(ctx, call.body, signal)
      : {};
  const facts = {
    run,
    ...(holder === undefined ? {} : { holder }),
    ...append,
  };
  return { facts, state, ...(filled === undefined ? {} : { filled }) };
}

// Why the events break the run's transition rules, each
// judged over the state the ones before it leave, with its values put back
// as the executor judged it.
function illegal(
  state: RunState,
  events: readonly NewEvent[],
): string | undefined {
  let at = state;
  for (const [i, fresh] of events.entries()) {
    const event = { ...fresh, seq: at.head + 1 } as Event;
    const legal = validateTransition(at, event);
    if (!legal.ok) {
      return `events[${String(i)}] (${event.kind}): ${legal.error.message}`;
    }
    at = runState.fold([event], at);
  }
  return undefined;
}

// The operations whose port answers `LeaseLost` itself.
const ANSWERS_LOST: ReadonlySet<ExecutorOperation> = new Set<ExecutorOperation>(
  ["log-store.append", "lease.renew", "lease.release"],
);

// A refusal as the route answers it: an append and a renew whose lease the
// door finds lost answer as their ports do, so an honest executor takes the
// path it takes when a store fences it; a release by one that does not
// hold the lease changes nothing, and answers `LeaseLost` as its port does.
function answer(operation: ExecutorOperation, denied: DoorRefusal): unknown {
  const { status, error, detail } = denied;
  if (error === "lease lost" && ANSWERS_LOST.has(operation)) {
    return { ok: false, error: "LeaseLost" };
  }
  if (error === "sequence conflict" && operation === "log-store.append") {
    return { ok: false, error: "SequenceConflict" };
  }
  return refusal(status, error, detail);
}

// An operator's raw append of events on a node that signs: the door would prove them as the node's word, such as a
// `run.started` naming any principal, so it is refused. On a node that
// signs nothing, the conformance suites' raw appends are linked as any
// writer's are.
function unprovable(
  ctx: HubContext,
  operation: ExecutorOperation,
  req: unknown,
): Refusal | undefined {
  if (!ctx.signing || operation !== "log-store.append") return undefined;
  if ((req as AppendRequest).events.length === 0) return undefined;
  return refusal(
    403,
    "forbidden",
    "an operator appends no events to a node that signs: its door would prove them as the node's",
  );
}

// Whether the call waits: a pull with `waitMs`, which the door judges
// again before it answers.
const waits = (operation: ExecutorOperation, req: unknown): boolean =>
  operation === "inbox.pull" &&
  ((req as { readonly waitMs?: number }).waitMs ?? 0) > 0;

// Why the run's log cannot take an append its credential and lease allow, or
// undefined. A run erased whole takes no event after its record, a late
// outcome included.
async function appendRefusal(
  ctx: HubContext,
  req: AppendRequest,
  state: RunState,
  filled: readonly NewEvent[] | undefined,
  signal: AbortSignal,
): Promise<Refusal | undefined> {
  const { runId, events } = req;
  const { erased } = state.status;
  if (erased !== undefined && events.length > 0) {
    return refusal(
      409,
      "run erased",
      `run ${runId} was erased whole at ${erased}: its log takes no event after the record`,
    );
  }
  const why = writesAt(req, state)
    ? illegal(state, filled ?? events)
    : undefined;
  if (why !== undefined) return refusal(409, "invalid transition", why);
  const unheld = await unheldBytes(ctx.ports.blobs, runId, events, signal);
  return unheld === undefined
    ? undefined
    : refusal(409, "blob not held", unheld);
}

// The door's refusal of the call, as the route answers it, or undefined to
// let it through.
async function judged(
  ctx: HubContext,
  operation: ExecutorOperation,
  req: unknown,
  caller: Authenticated,
  signal: AbortSignal,
): Promise<unknown> {
  if (caller.role !== "executor") return unprovable(ctx, operation, req);
  const asked = { operation, body: req } as ExecutorCall;
  const { facts, state, filled } = await factsOf(ctx, asked, signal);
  const denied = executorRefusal(caller, asked, facts);
  if (denied !== undefined) return answer(operation, denied);
  return asked.operation === "log-store.append" && state !== undefined
    ? appendRefusal(ctx, asked.body, state, filled, signal)
    : undefined;
}

// The door in front of a port operation: an operator passes but
// for a raw append the node would prove, an executor makes the call only
// as its credential lets it. A call that waits passes twice: when asked,
// and again, authenticated anew, before it answers, so a credential
// withdrawn or a lease lost while it waited is answered that refusal.
export function door<Req>(
  ctx: HubContext,
  operation: ExecutorOperation,
  call: Call<Req>,
): Call<Req> {
  return async (req, signal, caller, again) => {
    const refused = await judged(ctx, operation, req, caller, signal);
    if (refused !== undefined) return refused;
    const result = await call(req, signal, caller, again);
    if (!waits(operation, req)) return result;
    const now = await again();
    if (now instanceof Refusal) return now;
    const late = await judged(ctx, operation, req, now, signal);
    return late === undefined ? result : late;
  };
}
