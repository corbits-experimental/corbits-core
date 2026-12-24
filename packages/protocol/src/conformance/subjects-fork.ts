import { goneValue, prefixOf } from "../internal/node/fork.ts";
import type { RunId } from "../internal/shapes/ids.ts";
import { eventsOf, type TransitionGiven } from "./fixtures.ts";

// A fork's cut: whether the first `through`
// events of a run are a log a fork may copy, decided on the run's log and
// the sizes the node's blob store holds of the prefix's values (`held`:
// none when absent, as for a node with no blob store). It answers the
// refusal's code, or how many events the fork copies.
interface CutGiven {
  readonly run: TransitionGiven;
  readonly through: number;
  readonly held?: readonly (number | null)[];
}

function cut(given: CutGiven): unknown {
  const events = eventsOf("fork", given.run);
  if (events.length === 0) return { refused: { code: "no-such-run" } };
  const from = (events[0]?.runId ?? "") as RunId;
  const prefix = prefixOf(events, from, given.through);
  if (!Array.isArray(prefix)) return { refused: { code: prefix.error.code } };
  const sizes = (given.held ?? []).map((size) => size ?? undefined);
  if (goneValue(events, prefix, sizes) !== undefined) {
    return { refused: { code: "not-found" } };
  }
  return { copied: prefix.length };
}

export const FORK_SUBJECTS: Readonly<
  Record<string, (given: never) => unknown>
> = { "node.fork-cut": cut };
