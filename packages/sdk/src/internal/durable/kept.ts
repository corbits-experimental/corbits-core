import type { RunState } from "@corbits-experimental/core-protocol";
import type { Book } from "./book.ts";
import type { Replay } from "./replay.ts";

// How many runs a director keeps the function of.
const MOST = 64;

interface Held {
  readonly replay: Replay;
  // Which run it is of, and the seq its cause is to have.
  readonly startedId: string | undefined;
  readonly next: number;
}

// The functions of the runs a director decided last, each where it stood
// once its decision was made. One is run on in the next decision when
// nothing has come between, and the log is as that decision left it; the
// same events are written either way, so what is kept saves time and
// nothing else.
export class KeptFunctions {
  private readonly held = new Map<string, Held>();

  // The function to run on for `state`. It is held no longer: a decision
  // that fails leaves nothing half run behind.
  take(state: RunState): Replay | undefined {
    const { runId = "", startedId } = state.status;
    const held = this.held.get(runId);
    this.held.delete(runId);
    if (held?.startedId !== startedId || held?.next !== state.head) return;
    return held.replay.fits(state) ? held.replay : undefined;
  }

  put(before: RunState, { commands }: Book, replay: Replay): void {
    const { runId = "", startedId } = before.status;
    const next = before.head + commands.length + 1;
    this.held.set(runId, { replay, startedId, next });
    const [oldest] = this.held.keys();
    if (this.held.size > MOST && oldest !== undefined) this.held.delete(oldest);
  }
}
