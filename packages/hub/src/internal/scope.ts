import {
  findRun,
  hasLabels,
  Labels,
  RunId,
  type Failure,
  type Found,
  type RunState,
} from "@corbits-experimental/core-protocol";
import type { Authenticated } from "./auth.ts";
import type { HubContext } from "./context.ts";
import { badRequest, problem, refused, type Ctx } from "./http.ts";
import { checker } from "./parse.ts";

// A caller with a scope sees only the runs carrying it and starts only runs
// that do. Tenancy is a scope a product's `authenticate` gives:
// the hub has no word for it.

const asLabels = checker(Labels);

export type Scoped =
  { ok: true; labels?: Labels } | { ok: false; response: Response };

// Whether the caller may see the run: it carries every label of the scope.
export function sees(caller: Authenticated, state: RunState): boolean {
  return hasLabels(state.status.labels, caller.scope);
}

// A run outside the caller's scope is one it is told does not exist.
export function hidden(state: RunState): Failure {
  const runId = state.status.runId ?? "";
  return { code: "no-such-run", message: `no such run ${runId}` };
}

// The run `value` names and its state, when it exists in the caller's
// scope; one outside it is refused as one that does not exist.
export async function visibleRun(
  ctx: HubContext,
  c: Ctx,
  value: string,
): Promise<Found> {
  const found = await findRun(ctx, value, c.req.raw.signal);
  if (found.ok && !sees(c.get("caller"), found.state)) {
    return { ok: false, error: hidden(found.state) };
  }
  return found;
}

// The run an operator's bytes go to, or whose content a delete removes
//: a run in its scope, or an id not yet started, whose start
// must then name the same id. Bytes put for a run never started are kept
// until the run id is deleted.
export async function runOrUnstarted(
  ctx: HubContext,
  c: Ctx,
): Promise<{ runId: string } | Response> {
  const value = c.req.param("id") ?? "";
  const found = await findRun(ctx, value, c.req.raw.signal);
  if (found.ok) {
    if (sees(c.get("caller"), found.state)) return { runId: found.runId };
    return problem(404, "no such run", `no such run ${found.runId}`);
  }
  // findRun refused any value that is no run id.
  if (found.error.code !== "no-such-run" || !RunId.allows(value)) {
    return refused(found.error);
  }
  return { runId: value };
}

// The labels a request names with the caller's scope over them, or the 403
// for a label the scope fixes to another value.
export function withScope(
  caller: Authenticated,
  labels: Readonly<Record<string, string>> | undefined,
): Scoped {
  const scope = caller.scope ?? {};
  for (const [name, value] of Object.entries(scope)) {
    const given = labels?.[name];
    if (given !== undefined && given !== value) {
      const detail = `label ${name} is ${value} for this caller`;
      return { ok: false, response: problem(403, "forbidden", detail) };
    }
  }
  const all = { ...labels, ...scope };
  return Object.keys(all).length === 0
    ? { ok: true }
    : { ok: true, labels: all };
}

// The `label.<name>=<value>` query parameters, as labels a listing must
// carry, with the caller's scope over them; 400 for labels no run can have.
export function queryLabels(c: Ctx): Scoped {
  const named = Object.entries(c.req.queries()).flatMap(([key, values]) =>
    key.startsWith("label.") ? [[key.slice("label.".length), values[0]]] : [],
  );
  const given = asLabels(Object.fromEntries(named));
  if (!given.ok)
    return { ok: false, response: badRequest(`labels: ${given.detail}`) };
  return withScope(c.get("caller"), given.value);
}
