import { canonicalBytes } from "./bind.ts";
import { isObject } from "./bytes.ts";
import type { Play } from "./play.ts";
import type { CallStep, Json, JsonObject, Outcome } from "./row.ts";

// The runner's pager, for an operation whose description
// names `pages` (`log-store.list-runs`): it asks again with each page's
// cursor and answers `{ runIds, cursor }` for every page read. `all`
// stops at a page with no cursor, as a reader listing everything does;
// `follow` stops at an empty page and answers the cursor to ask with next,
// as a reader that keeps asking does. Either fails when a page holds more
// than its limit, and `follow` when a page that is not empty has no cursor.

const LIMIT = 100;

type Page = { runIds: Json[]; cursor?: string };

async function page(play: Play, step: CallStep, request: JsonObject) {
  const started = play.testee.call(
    step.on ?? "main",
    step.call,
    request,
    undefined,
    {},
  );
  const outcome: Outcome = await started.outcome;
  if (!("answer" in outcome)) return outcome;
  const answer = outcome.answer as Page;
  const limit = Number(request["limit"]);
  if (answer.runIds.length > limit) {
    throw new Error(
      `a page of ${String(answer.runIds.length)} runs, over its limit ${String(limit)}`,
    );
  }
  return answer;
}

export async function pages(play: Play, step: CallStep): Promise<Outcome> {
  const asked = canonicalBytes(await play.m.scope.resolve(step.with ?? {}));
  const base: JsonObject = { limit: LIMIT, ...(isObject(asked) ? asked : {}) };
  const cursor =
    typeof base["cursor"] === "string" ? base["cursor"] : undefined;
  return from(play, step, base, cursor, []);
}

// The pages from `cursor` on, one ask after another, the runs listed so
// far in `runIds`.
async function from(
  play: Play,
  step: CallStep,
  base: JsonObject,
  cursor: string | undefined,
  runIds: readonly Json[],
): Promise<Outcome> {
  const request = cursor === undefined ? base : { ...base, cursor };
  const got = await page(play, step, request);
  if (!("runIds" in got)) return got;
  const listed = [...runIds, ...got.runIds];
  const done = {
    answer:
      cursor === undefined ? { runIds: listed } : { runIds: listed, cursor },
  };
  if (step.pages === "follow" && got.runIds.length === 0) return done;
  if (step.pages === "follow" && got.cursor === undefined) {
    throw new Error("a page of list-runs that is not empty carries no cursor");
  }
  if (got.cursor === undefined) return done;
  return from(play, step, base, got.cursor, listed);
}
