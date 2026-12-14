import {
  hasLabels,
  openGates,
  runReport,
  type Labels,
  type ListRunsRequest,
  type RunRow,
  type RunsPage,
  type RunState,
} from "@corbits-experimental/core-protocol";
import { ANY } from "./appends.ts";
import type { HubContext } from "./context.ts";
import { badRequest, json, refused, type App, type Ctx } from "./http.ts";
import { queryCount, type Checked } from "./parse.ts";
import { queryLabels, visibleRun } from "./scope.ts";
import { frame, quiet, sse } from "./stream.ts";

const DEFAULT_PAGE = 50;
// How many runs a feed frame holds at most.
const FEED_PAGE = 100;

// A run as a list shows it: its status, how far its log has gone, and what
// it waits on as its own report says.
function row(ctx: HubContext, state: RunState): RunRow {
  const { waitingOn } = ctx.served.report(runReport(state), [state]);
  return {
    ...state.status,
    head: state.head,
    ...(waitingOn === undefined ? {} : { waitingOn }),
  };
}

// One page of runs, in the order the store lists them;
// with `erased`, only the runs whose content was erased whole, or only
// those whose was not. The store knows nothing of erasure, so a page so
// filtered may hold fewer rows than asked, or none, and still have a
// cursor to follow.
async function page(
  ctx: HubContext,
  req: ListRunsRequest,
  signal: AbortSignal,
  erased?: boolean,
): Promise<RunsPage> {
  const listed = await ctx.ports.logStore.listRuns(req, signal);
  const states = listed.runIds.map((runId) => ctx.states.state(runId, signal));
  const runs = (await Promise.all(states))
    .map((state) => row(ctx, state))
    .filter(
      (run) => erased === undefined || (run.erased !== undefined) === erased,
    );
  return { runs, ...(listed.cursor ? { cursor: listed.cursor } : {}) };
}

interface Listing {
  readonly newest: boolean;
  readonly live: boolean;
  readonly erased?: boolean;
}

// `?order=oldest|newest`, `?live=true|false`, `?erased=true|false`.
function listing(c: Ctx): Checked<Listing> {
  const { order = "oldest", live = "false", erased } = c.req.query();
  if (order !== "oldest" && order !== "newest") {
    return { ok: false, detail: "order must be oldest or newest" };
  }
  if (live !== "true" && live !== "false") {
    return { ok: false, detail: "live must be true or false" };
  }
  if (erased !== undefined && erased !== "true" && erased !== "false") {
    return { ok: false, detail: "erased must be true or false" };
  }
  return {
    ok: true,
    value: {
      newest: order === "newest",
      live: live === "true",
      ...(erased === undefined ? {} : { erased: erased === "true" }),
    },
  };
}

// Every page from `after` on, as the store lists them, then each page of
// runs that change, for as long as the client stays. One step
// at a time, so a feed followed for days holds no chain of promises.
function feed(ctx: HubContext, c: Ctx, labels: Labels | undefined): Response {
  let cursor = c.req.query("after") ?? c.req.header("last-event-id");
  return sse(ctx, c.req.raw.signal, (write, stop) => {
    const idle = quiet(write);
    const step = async (): Promise<boolean> => {
      const req = {
        limit: FEED_PAGE,
        ...(cursor ? { cursor } : {}),
        ...(labels ? { labels } : {}),
      };
      const next = await page(ctx, req, stop);
      if (next.runs.length > 0) {
        cursor = next.cursor;
        write(frame(cursor ?? "", "runs", next));
        idle.wrote();
      } else await idle.wait(() => ctx.appends.wait(ANY, stop));
      return !stop.aborted;
    };
    return new Promise<void>((resolve, reject) => {
      const next = (): void => {
        step().then((more) => (more ? next() : resolve()), reject);
      };
      next();
    });
  });
}

export function listRoutes(app: App, ctx: HubContext): void {
  app.get("/runs", async (c) => {
    const limit = queryCount("limit", c.req.query("limit"), 1);
    if (!limit.ok) return badRequest(limit.detail);
    const order = listing(c);
    if (!order.ok) return badRequest(order.detail);
    const labels = queryLabels(c);
    if (!labels.ok) return labels.response;
    const cursor = c.req.query("cursor");
    const req: ListRunsRequest = {
      limit: limit.value ?? DEFAULT_PAGE,
      ...(order.value.newest ? { newest: true } : {}),
      ...(order.value.live ? { live: true } : {}),
      ...(cursor ? { cursor } : {}),
      ...(labels.labels ? { labels: labels.labels } : {}),
    };
    return json(await page(ctx, req, c.req.raw.signal, order.value.erased));
  });
  app.get("/feed", (c) => {
    const labels = queryLabels(c);
    return labels.ok ? feed(ctx, c, labels.labels) : labels.response;
  });
  // Who waits on a person, across every live run or in one run's tree: a
  // child's gates too, which its parent's own `gates` view does not hold.
  app.get("/gates", async (c) => {
    const { signal } = c.req.raw;
    const labels = queryLabels(c);
    if (!labels.ok) return labels.response;
    const root = c.req.query("runId");
    if (root === undefined) {
      return json(openGates(await ctx.states.live(signal, labels.labels)));
    }
    const found = await visibleRun(ctx, c, root);
    if (!found.ok) return refused(found.error);
    const tree = await ctx.states.tree(found.state, signal);
    const asked = tree.filter(({ status }) =>
      hasLabels(status.labels, labels.labels),
    );
    return json(openGates(asked));
  });
}
