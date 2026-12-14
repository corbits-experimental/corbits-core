import {
  deleteRun,
  EraseRequest,
  eraseRun,
  eraseUnnamed,
  eraseValues,
  type Removed,
} from "@corbits-experimental/core-protocol";
import type { HubContext } from "./context.ts";
import { settled } from "./duties.ts";
import {
  badRequest,
  bodyOf,
  noContent,
  problem,
  refused,
  type App,
  type Ctx,
} from "./http.ts";
import { checker } from "./parse.ts";
import { runOrUnstarted, visibleRun } from "./scope.ts";

const asErase = checker(EraseRequest);

const removed = (done: Removed): Response =>
  done.ok ? noContent() : refused(done.error);

const NO_ERASE =
  "erasing and deleting a run needs an operator credential with erase: true";

// Removing content is for an operator whose credential grants it, of a run in its scope, as a read is.
const mayRemove = (c: Ctx): boolean => {
  const caller = c.get("caller");
  return caller.role === "operator" && caller.erase === true;
};

// `POST /runs/:id/erase`: all of an ended run's content, the values named,
// or the blobs nothing names.
async function erase(ctx: HubContext, c: Ctx): Promise<Response> {
  const found = await visibleRun(ctx, c, c.req.param("id") ?? "");
  if (!found.ok) return refused(found.error);
  const { runId } = found;
  const body = await bodyOf(c);
  const req = body === undefined ? undefined : asErase(body);
  if (req?.ok === false) return badRequest(req.detail);
  const { signal } = c.req.raw;
  const options = { principal: c.get("caller").id, signal };
  await settled(ctx, runId, signal);
  const asked = req?.value;
  const done =
    asked === undefined
      ? await eraseRun(ctx, runId, options)
      : "unnamed" in asked
        ? await eraseUnnamed(ctx, runId, signal)
        : await eraseValues(ctx, runId, asked.values, options);
  ctx.appends.notify(runId);
  return removed(done);
}

// Erasing a run's content and deleting the run,
// after which nothing the hub kept of it is read again: each forgets the
// run in `ctx.states`. Each settles the run's wait first, so a cancelled
// run nobody serves ends and is then removed rather than refused
// `run-live` for ever. An erasure of values is recorded in the run's log,
// naming who ordered it. A delete takes an id with no log too: what was
// put or queued under it.
export function removeRoutes(app: App, ctx: HubContext): void {
  app.post("/runs/:id/erase", (c) =>
    mayRemove(c) ? erase(ctx, c) : problem(403, "forbidden", NO_ERASE),
  );
  app.delete("/runs/:id", async (c) => {
    if (!mayRemove(c)) return problem(403, "forbidden", NO_ERASE);
    const target = await runOrUnstarted(ctx, c);
    if (target instanceof Response) return target;
    const { signal } = c.req.raw;
    await settled(ctx, target.runId, signal);
    return removed(await deleteRun(ctx, target.runId, signal));
  });
}
