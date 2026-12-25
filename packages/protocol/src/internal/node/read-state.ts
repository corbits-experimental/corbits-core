import type { RunId } from "../shapes/ids.ts";
import type { LogReader } from "../blobs/filled-log.ts";
import { moduleFold } from "../modules/fold.ts";
import type { Module } from "../modules/module.ts";
import { runState, type RunState } from "../projections/run-state.ts";

// A run's state from its store. Given `cached`, a state of
// the same run folded to some head, it reads only the events past that head
// and folds them onto it; with nothing new it returns `cached` itself, so a
// node keeps one state per run and calls this on every look.
// Given `modules`, their states are folded beside the kernel's (§3.8), and
// `cached` must have been folded with the same modules. A log shorter than
// `cached` was deleted since (§2.2), and one with an erasure record past it
// was erased since (§3.7): each is folded again from the start.
export async function readState(
  logStore: Pick<LogReader, "read" | "head">,
  req: {
    runId: RunId;
    cached?: RunState | undefined;
    modules?: readonly Module[] | undefined;
  },
  signal?: AbortSignal,
): Promise<RunState> {
  const { runId, modules } = req;
  const fold = modules === undefined ? runState : moduleFold(modules);
  const head = await logStore.head({ runId }, signal);
  const { cached } = req;
  const from = cached && cached.head <= head ? cached : fold.init();
  if (head === from.head) return from;
  const events = await logStore.read({ runId, fromSeq: from.head + 1 }, signal);
  // A state kept from before an erasure holds the values it covers, which
  // the log now reads absent (§3.7): it is folded again from the start.
  if (from.head > 0 && events.some((e) => e.kind === "values.erased")) {
    return fold.fold(await logStore.read({ runId }, signal), fold.init());
  }
  return fold.fold(events, from);
}
