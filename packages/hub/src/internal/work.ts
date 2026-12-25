import {
  ClaimRequest,
  FORMAT,
  pickDirector,
  reaches,
  reachesEvery,
  wentOnUnder,
  type Claimed,
  type ExecutorCredential,
  type ExecutorIdentity,
  type RunId,
} from "@corbits-experimental/core-protocol";
import { pause } from "./ambient.ts";
import type { Authenticated } from "./auth.ts";
import { addressOf } from "./claims.ts";
import type { HubContext } from "./context.ts";
import { candidates, serve, settle, type Candidate } from "./duties.ts";
import { json, MAX_WAIT_MS, type Again, type App, type Call } from "./http.ts";
import { checker, type Check } from "./parse.ts";
import type { Operations } from "./port-operations.ts";
import { Refusal, refusal } from "./refusal.ts";

const asClaim = checker(ClaimRequest);
// `work.identity` asks nothing: no body, or `{}`.
const asNothing: Check<undefined> = (body) =>
  body === undefined || JSON.stringify(body) === "{}"
    ? { ok: true, value: undefined }
    : { ok: false, detail: "this operation takes no body, or {}" };

// The credential a caller claims under. An operator claims as one that
// serves every director in no pool: a pooled run goes only to an executor
// whose credential lists its pool.
function credentialOf(caller: Authenticated): ExecutorCredential {
  if (caller.role === "executor") {
    const { role: _role, ...credential } = caller;
    return credential;
  }
  return { id: caller.id, serves: ["*"] };
}

// How many runs a claim first asks the stores for.
const PAGE = 16;

interface Claimant {
  readonly req: ClaimRequest;
  readonly credential: ExecutorCredential;
}

// What one claim's looks came to: the runs it offers, and the earliest time
// a run it passed over will have waited out its bound, when the node
// settles it.
interface Looked {
  readonly offered: RunId[];
  dueInMs?: number;
}

// Whether the caller may take the run: one its credential reaches and it
// can resolve, and, for a run left unfinished, one whose owed duties the
// hub could redo first. The run's wait is settled first, and its duties
// redone, before the reach is asked: both are the node's whoever looks, so
// a run nobody serves still ends by its bound and a child's end still
// reaches its parent when every worker of the child's pool has left. A run
// the node just ended, or another claim just offered, is not offered.
async function offerable(
  ctx: HubContext,
  { req, credential }: Claimant,
  run: Candidate,
  looked: Looked,
  signal: AbortSignal,
): Promise<boolean> {
  const { runId, abandoned } = run;
  if (ctx.offers.held(runId)) return false;
  const state = await ctx.states.state(runId, signal);
  if (state.head === 0) return false;
  try {
    const wait = await settle(ctx, state, run, signal);
    if (wait.ended) return false;
    if (wait.dueInMs !== undefined) {
      looked.dueInMs = Math.min(looked.dueInMs ?? Infinity, wait.dueInMs);
    }
    if (abandoned !== undefined) await serve(ctx, state, signal);
  } catch (error) {
    ctx.onError(error, runId);
    return false;
  }
  const { directors, previous = [] } = req;
  const address = addressOf(state);
  if (!reaches(credential, address)) return false;
  if (directors === undefined) return true;
  const { directorRef: ref } = address;
  const hash = state.status.directorHash ?? state.status.startHash;
  const wentOn = wentOnUnder(state);
  return pickDirector(directors, previous, ref, hash, wentOn) !== undefined;
}

// What a claim offers: asked of the inbox and the lease, so it costs the
// same however many runs are live. Each page asked for twice as many runs
// as the last, until the claim is full or the stores run out. The answer is
// advice: the lease is the truth, and a run held elsewhere comes back
// `busy` from the executor's own acquire.
async function claim(
  ctx: HubContext,
  claimant: Claimant,
  signal: AbortSignal,
): Promise<Looked> {
  const { req, credential } = claimant;
  ctx.served.claimed(credential, req);
  const looked: Looked = { offered: [] };
  const { offered } = looked;
  const judged = new Set<RunId>();
  const judge = async (run: Candidate): Promise<void> => {
    if (offered.length >= req.max || judged.has(run.runId)) return;
    judged.add(run.runId);
    if (await offerable(ctx, claimant, run, looked, signal)) {
      offered.push(run.runId);
    }
  };
  const page = async (limit: number): Promise<void> => {
    const { runs, more } = await candidates(ctx, limit, signal);
    await runs.reduce((p, run) => p.then(() => judge(run)), Promise.resolve());
    if (more && offered.length < req.max) await page(limit * 2);
  };
  if (req.max > 0) await page(PAGE);
  ctx.offers.offer(offered);
  return looked;
}

// A held claim: with nothing to offer, it waits for the hub's
// listen loop to say the stores may have changed, for a run another claim
// was offered to come off its hold, or for a run it passed over to wait
// out its bound, which no store says, and looks again, until a run is
// offerable to this caller or `waitMs` (at most MAX_WAIT_MS) has passed. It
// subscribes before each look, so no change slips between them.
function held(
  ctx: HubContext,
  claimant: Claimant,
  signal: AbortSignal,
): Promise<RunId[]> {
  const waitMs = Math.min(claimant.req.waitMs ?? 0, MAX_WAIT_MS);
  const until = AbortSignal.any([
    signal,
    ctx.closing,
    AbortSignal.timeout(waitMs),
  ]);
  return lookUntil(ctx, claimant, signal, until);
}

async function lookUntil(
  ctx: HubContext,
  claimant: Claimant,
  signal: AbortSignal,
  until: AbortSignal,
): Promise<RunId[]> {
  const looked = new AbortController();
  const waiting = AbortSignal.any([until, looked.signal]);
  const woken = ctx.changes.next(waiting);
  const { offered, dueInMs } = await claim(ctx, claimant, signal);
  if (offered.length > 0 || until.aborted) {
    looked.abort();
    return offered;
  }
  // No claim is held past MAX_WAIT_MS, and a timer takes no delay past
  // 2^31-1 ms.
  const due =
    dueInMs === undefined
      ? []
      : [pause(Math.min(Math.max(dueInMs, 0), MAX_WAIT_MS), waiting)];
  await Promise.race([woken, ctx.offers.ends(waiting), ...due]);
  looked.abort();
  if (until.aborted) return [];
  return lookUntil(ctx, claimant, signal, until);
}

// The held claim's answer, judged again as it is given: a
// caller refused now is answered that refusal, and only the runs its
// credential still reaches are offered. What it is not given is offered
// again at once.
async function judgedAgain(
  ctx: HubContext,
  again: Again,
  runIds: readonly RunId[],
  signal: AbortSignal,
): Promise<Claimed | Refusal> {
  const now = await again();
  if (now instanceof Refusal) {
    for (const runId of runIds) ctx.offers.release(runId);
    return now;
  }
  const credential = credentialOf(now);
  const states = await Promise.all(
    runIds.map((runId) => ctx.states.state(runId, signal)),
  );
  const kept = runIds.filter((runId, i) => {
    const state = states[i];
    const reached =
      state !== undefined && reaches(credential, addressOf(state));
    if (!reached) ctx.offers.release(runId);
    return reached;
  });
  return { runIds: kept };
}

// Why every append of this caller would be refused, or undefined: it writes a format the hub does not read. Said at the claim, so a
// worker wired wrongly learns it before it holds a run.
function unfit(req: ClaimRequest): string | undefined {
  if (req.format <= FORMAT) return undefined;
  return `this hub reads format ${String(FORMAT)}, and this worker writes format ${String(req.format)}: upgrade the hub before its workers`;
}

// The caller's own credential, as `work.identity` answers it:
// only an executor has one.
function identityOf(caller: Authenticated): ExecutorIdentity | Refusal {
  if (caller.role !== "executor") {
    return refusal(
      403,
      "forbidden",
      "work.identity answers an executor's credential: call it with an executor token",
    );
  }
  const { id, serves, spawns, pools, scope } = caller;
  return {
    executorId: id,
    serves,
    ...(spawns === undefined ? {} : { spawns }),
    ...(pools === undefined ? {} : { pools }),
    ...(scope === undefined ? {} : { scope }),
  };
}

// Who may read what the hub heard of every credential: an operator, or an
// executor trusted with every run; another executor would learn of runs
// and executors its own credential keeps from it.
const SEES_ALL =
  "an executor that reaches only the runs it serves may not list who serves what: call it as an operator, or with a credential that serves * and has no scope";

// `work.claim` and `work.identity`, the binding's.
export function workOperations(ctx: HubContext, served: Operations): void {
  const claimed: Call<ClaimRequest> = async (req, signal, caller, again) => {
    const credential = credentialOf(caller);
    const why = unfit(req);
    if (why !== undefined) {
      ctx.served.refused(credential, "unfit", why);
      return refusal(409, "unfit", why);
    }
    const claimant = { req, credential };
    if (req.max === 0 || (req.waitMs ?? 0) === 0) {
      const { offered: runIds } = await claim(ctx, claimant, signal);
      return { runIds } satisfies Claimed;
    }
    const runIds = await held(ctx, claimant, signal);
    return judgedAgain(ctx, again, runIds, signal);
  };
  served.set("work.claim", {
    check: asClaim as Check<unknown>,
    call: claimed as Call<unknown>,
  });
  served.set("work.identity", {
    check: asNothing,
    call: (_req, _signal, caller) => Promise.resolve(identityOf(caller)),
  });
}

// `/work/directors`, an operator's reading of what the hub heard: no
// operation of the binding.
export function workRoutes(app: App, ctx: HubContext): void {
  app.post("/work/directors", (c) => {
    const caller = c.get("caller");
    const trusted = caller.role !== "executor" || reachesEvery(caller);
    if (!trusted) throw refusal(403, "forbidden", SEES_ALL);
    return json(ctx.served.directors());
  });
}
