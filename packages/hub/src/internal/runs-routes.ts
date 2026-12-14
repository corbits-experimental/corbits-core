import {
  acceptInput,
  answerInput,
  CancelRequest,
  cancelInput,
  pushInput,
  runReport,
  StartRequest,
  startRequested,
  VIEW_NAMES,
  type Accepted,
  type Failure,
  type RunId,
  type RunState,
  type Started,
  type ViewName,
} from "@corbits-experimental/core-protocol";
import type { HubContext } from "./context.ts";
import { serve, settled } from "./duties.ts";
import {
  badRequest,
  bodyOf,
  json,
  noContent,
  problem,
  refused,
  type App,
  type Ctx,
} from "./http.ts";
import type { Authenticated } from "./auth.ts";
import { listRoutes } from "./lists.ts";
import { checker, queryCount, inputIdGiven, type Checked } from "./parse.ts";
import { removeRoutes } from "./remove-routes.ts";
import { hidden, sees, visibleRun, withScope } from "./scope.ts";
import { eventStream } from "./stream.ts";

const VIEWS: ReadonlySet<string> = new Set(VIEW_NAMES);
const isView = (name: string): name is ViewName => VIEWS.has(name);

const asStart = checker(StartRequest);
const asCancel = checker(CancelRequest);

const invalid = (message: string): Accepted => ({
  ok: false,
  error: { code: "invalid-request", message },
});

type RunHandler = (
  runId: RunId,
  state: RunState,
  c: Ctx,
) => Response | Promise<Response>;

// Resolves `:id` to a run that exists, in the caller's scope, and its
// state, or answers why not.
function withRun(ctx: HubContext, handler: RunHandler) {
  return async (c: Ctx): Promise<Response> => {
    const found = await visibleRun(ctx, c, c.req.param("id") ?? "");
    if (!found.ok) return refused(found.error);
    return handler(found.runId, found.state, c);
  };
}

// A route that pushes what `accept` makes of the request, stamped with the
// caller the hub authenticated, to a run
// in the caller's scope; with `settles`, the run's wait is settled after.
function inputRoute(
  ctx: HubContext,
  accept: (state: RunState, body: unknown, c: Ctx) => Accepted,
  settles = false,
) {
  return async (c: Ctx): Promise<Response> => {
    const body = await bodyOf(c);
    const caller = c.get("caller");
    const runId = c.req.param("id") ?? "";
    const { signal } = c.req.raw;
    const pushed = await pushInput(
      ctx,
      runId,
      (state) =>
        sees(caller, state)
          ? accept(state, body, c)
          : { ok: false, error: hidden(state) },
      { principal: caller.id, signal },
    );
    if (!pushed.ok) return refused(pushed.error);
    if (settles) await settled(ctx, runId, signal);
    return noContent(202);
  };
}

// A scoped caller that names a run id another scope holds learns only that
// the id is taken.
async function startRefused(
  ctx: HubContext,
  caller: Authenticated,
  req: StartRequest,
  error: Failure,
): Promise<Response> {
  if (error.code !== "run-exists" || req.runId === undefined) {
    return refused(error);
  }
  const state = await ctx.states.state(req.runId);
  return sees(caller, state) ? refused(error) : problem(409, "run exists");
}

// The run is started by the caller the hub authenticated, whatever
// `principal` the body names, as an input is sent by it, and carries its scope.
function startRoute(ctx: HubContext) {
  return async (c: Ctx): Promise<Response> => {
    const req = asStart(await bodyOf(c));
    if (!req.ok) return badRequest(req.detail);
    const caller = c.get("caller");
    const scoped = withScope(caller, req.value.labels);
    if (!scoped.ok) return scoped.response;
    const { labels: _given, ...rest } = req.value;
    const { labels } = scoped;
    const start = {
      ...rest,
      principal: caller.id,
      ...(labels ? { labels } : {}),
    };
    const { signal } = c.req.raw;
    const started = await startRequested(ctx, start, signal);
    if (!started.ok) return startRefused(ctx, caller, req.value, started.error);
    const { runId } = started;
    // The run stands whatever its duties do; a claim that finds it left
    // unfinished serves them again.
    try {
      await serve(ctx, await ctx.states.state(runId, signal), signal);
    } catch (error) {
      ctx.onError(error, runId);
    }
    const answer: Started = { runId };
    return json(answer, 201);
  };
}

function writeRoutes(app: App, ctx: HubContext): void {
  app.post("/runs", startRoute(ctx));
  app.post(
    "/runs/:id/inputs",
    inputRoute(ctx, (state, body) => {
      const given = inputIdGiven(body);
      if (!given.ok) return invalid(given.detail);
      return acceptInput(state, given.value);
    }),
  );
  app.post(
    "/runs/:id/cancel",
    inputRoute(
      ctx,
      (state, body) => {
        const req = asCancel(body);
        if (!req.ok) return invalid(req.detail);
        return cancelInput(state, { ...req.value, inputId: ctx.ids() });
      },
      true,
    ),
  );
  app.post(
    "/runs/:id/gates/:gateId/answer",
    inputRoute(ctx, (state, answer, c) =>
      answerInput(state, {
        gateId: c.req.param("gateId") ?? "",
        answer,
        inputId: ctx.ids(),
      }),
    ),
  );
}

function readRoutes(app: App, ctx: HubContext): void {
  app.get(
    "/runs/:id",
    withRun(ctx, async (_, state, c) => {
      const { signal } = c.req.raw;
      const tree = await ctx.states.tree(state, signal);
      // A pull removes nothing.
      const pulled = tree.map(({ status }) =>
        ctx.ports.inbox.pull({ runId: status.runId ?? "", max: 1 }, signal),
      );
      const queued = (await Promise.all(pulled)).some((q) => q.length > 0);
      return json(ctx.served.report(runReport(state, tree, queued), tree));
    }),
  );
  app.get(
    "/runs/:id/events",
    withRun(ctx, async (runId, _, c) => {
      const fromSeq = queryCount("from", c.req.query("from"), 1);
      if (!fromSeq.ok) return badRequest(fromSeq.detail);
      const limit = queryCount("limit", c.req.query("limit"), 1);
      if (!limit.ok) return badRequest(limit.detail);
      const req = {
        runId,
        fromSeq: fromSeq.value ?? 1,
        ...(limit.value ? { limit: limit.value } : {}),
      };
      // `?stored`: as the log holds them, what a chain covers.
      const log =
        c.req.query("stored") === undefined ? ctx.reader : ctx.ports.logStore;
      return json(await log.read(req, c.req.raw.signal));
    }),
  );
  app.get(
    "/runs/:id/stream",
    withRun(ctx, (runId, state, c) => {
      const from = streamFrom(c);
      if (!from.ok) return badRequest(from.detail);
      const run = { runId, state, from: from.value };
      return eventStream(ctx, run, c.req.raw.signal);
    }),
  );
  app.get(
    "/runs/:id/:view",
    withRun(ctx, (_, state, c) => {
      const view = c.req.param("view") ?? "";
      return isView(view) ? json(state[view]) : problem(404, "no such view");
    }),
  );
}

// Where a stream starts: `?from`, else after the `Last-Event-ID` a
// reconnecting client sends, else the first event.
function streamFrom(c: Ctx): Checked<number> {
  const from = queryCount("from", c.req.query("from"), 1);
  if (!from.ok || from.value !== undefined) return from as Checked<number>;
  const last = queryCount("Last-Event-ID", c.req.header("last-event-id"), 0);
  return last.ok ? { ok: true, value: (last.value ?? 0) + 1 } : last;
}

export function runRoutes(app: App, ctx: HubContext): void {
  listRoutes(app, ctx);
  writeRoutes(app, ctx);
  readRoutes(app, ctx);
  removeRoutes(app, ctx);
}
