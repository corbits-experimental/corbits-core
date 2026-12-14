import type { RunState } from "@corbits-experimental/core-protocol";
import { Batch, type Envelope } from "./batch.ts";

export interface LogDeps extends Envelope {
  // Fires when this executor must stop touching the run.
  readonly halt: AbortSignal;
}

// The folded view of one run. Everything the executor knows about the run is
// here: read from the store, then advanced by each batch the store accepted.
export class RunLog {
  // A batch was stored with the duties it made left owed.
  owed = false;

  constructor(
    private readonly deps: LogDeps,
    private current: RunState,
  ) {}

  get state(): RunState {
    return this.current;
  }

  begin(): Batch {
    return new Batch(this.current, this.deps);
  }

  // false: the run is not ours (halted, fenced, conflicting, refused). Its
  // events go bare: the node seals them at its door.
  async commit(batch: Batch): Promise<boolean> {
    if (batch.size === 0) return true;
    const { options, runId, lease, halt } = this.deps;
    if (halt.aborted) return false;
    const head = this.current.head;
    let result;
    try {
      // Values go inline, and an input as it was pulled: the node spills
      // what it keeps out of the log.
      result = await options.ports.logStore.append(
        { runId, expectedSeq: head, lease, events: batch.fresh },
        halt,
      );
    } catch (error) {
      // Aborted because the run halted mid-append: not a crash, just over.
      if (halt.aborted) return false;
      throw error;
    }
    if (!result.ok) return false;
    this.owed ||= result.owed === true;
    this.current = batch.state;
    return true;
  }
}

// The append with no events: it makes this lease the
// store's current one, so a previous holder's late append is refused
// before this executor has anything to write. false means a newer lease is
// already current.
export async function fence(deps: LogDeps): Promise<boolean> {
  const { options, runId, lease, halt } = deps;
  try {
    const result = await options.ports.logStore.append(
      { runId, expectedSeq: 0, lease, events: [] },
      halt,
    );
    return result.ok;
  } catch (error) {
    if (halt.aborted) return false;
    throw error;
  }
}
