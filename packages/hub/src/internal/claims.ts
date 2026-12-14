import {
  isSettled,
  type ClaimRefusal,
  type ClaimRequest,
  type Clock,
  type DirectorAddress,
  type ExecutorCredential,
  type Labels,
  type Name,
  type RunId,
  type RunReport,
  type RunState,
  type ServedDirectors,
  type ServedExecutor,
  type WaitingOn,
} from "@corbits-experimental/core-protocol";
import { pause } from "./ambient.ts";
import { holdEndsInMs, isHeld, offered, servesRun } from "./holds.ts";

// The runs claims lately offered, held back `HOLD_MS`.
export interface Offers {
  held(runId: RunId): boolean;
  offer(runIds: readonly RunId[]): void;
  release(runId: RunId): void;
  // Resolves when the earliest hold now standing runs out, or at `signal`:
  // a held claim that passed a held run over looks again then, as no store
  // changes when a hold ends.
  ends(signal: AbortSignal): Promise<void>;
}

export function offers(clock: Clock): Offers {
  let at = new Map<RunId, number>();
  const now = (): number => clock().getTime();
  return {
    held: (runId) => isHeld(at.get(runId), now()),
    offer: (runIds) => {
      at = offered(at, runIds, now());
    },
    release: (runId) => {
      at.delete(runId);
    },
    ends: async (signal) => {
      const ms = holdEndsInMs(at.values(), now());
      if (signal.aborted) return;
      if (ms === undefined) {
        await new Promise((resolve) => {
          signal.addEventListener("abort", resolve, { once: true });
        });
        return;
      }
      await pause(ms, signal);
    },
  };
}

// The latest refusals of one credential's claims a hub keeps.
const REFUSALS_KEPT = 5;

// A run as a credential's reach reads it: its director, its
// pool and its labels, as `run.started` names them.
export function addressOf(state: RunState): {
  readonly directorRef: string;
  readonly pool?: Name;
  readonly labels?: Labels;
} {
  const { directorRef = "", pool, labels } = state.status;
  return {
    directorRef,
    ...(pool === undefined ? {} : { pool }),
    ...(labels === undefined ? {} : { labels }),
  };
}

// What one credential's claims told this hub: the claim names the refs it
// serves (none named: every ref its credential serves), the credential the
// pools and labels it stands in.
interface Heard {
  readonly credential: ExecutorCredential;
  readonly claim?: Pick<ClaimRequest, "directors" | "previous">;
  readonly claimedAt?: number;
  readonly refusals: readonly ClaimRefusal[];
}

const iso = (ms: number): string => new Date(ms).toISOString();

// The claims this hub process heard lately, by credential. A run
// whose address no executor serves is reported waiting on an executor, not
// refused: another hub's workers, or workers yet to start, may serve it. A
// hub that has heard no claim since it started cannot tell, and says
// nothing until it has listened that long.
export class Served {
  private readonly heard = new Map<string, Heard>();
  private readonly since: number;

  constructor(private readonly clock: Clock) {
    this.since = clock().getTime();
  }

  claimed(credential: ExecutorCredential, req: ClaimRequest): void {
    const { directors, previous } = req;
    this.heard.set(credential.id, {
      credential,
      claim: {
        ...(directors === undefined ? {} : { directors }),
        ...(previous === undefined ? {} : { previous }),
      },
      claimedAt: this.clock().getTime(),
      refusals: this.heard.get(credential.id)?.refusals ?? [],
    });
  }

  refused(credential: ExecutorCredential, error: string, detail: string): void {
    const known = this.heard.get(credential.id);
    const refusal = { at: iso(this.clock().getTime()), error, detail };
    const refusals = [...(known?.refusals ?? []), refusal];
    this.heard.set(credential.id, {
      ...known,
      credential,
      refusals: refusals.slice(-REFUSALS_KEPT),
    });
  }

  // The addresses of the running runs given that no executor serves.
  unserved(runs: readonly RunState[]): DirectorAddress[] {
    const now = this.clock().getTime();
    const heard = [...this.heard.values()];
    const found = new Map<string, DirectorAddress>();
    for (const state of runs) {
      if (state.status.status !== "running") continue;
      const run = addressOf(state);
      if (run.directorRef === "") continue;
      if (servesRun(heard, this.since, now, run)) continue;
      const { directorRef: ref, pool } = run;
      found.set(`${ref}@${pool ?? ""}`, {
        ref,
        ...(pool === undefined ? {} : { pool }),
      });
    }
    return [...found.values()];
  }

  // A report that would wait on the run's own work, when a run of its tree
  // has no executor: waiting on an executor, which settles it.
  report<S>(report: RunReport<S>, tree: readonly RunState[]): RunReport<S> {
    if (isSettled(report)) return report;
    const unserved = this.unserved(tree);
    if (unserved.length === 0) return report;
    const waitingOn: WaitingOn = "executor";
    return { ...report, waitingOn, unserved };
  }

  // What `POST /work/directors` answers: everything this process heard.
  directors(): ServedDirectors {
    const executors: ServedExecutor[] = [];
    for (const {
      credential,
      claim,
      claimedAt,
      refusals,
    } of this.heard.values()) {
      const { id, serves, pools, scope } = credential;
      executors.push({
        executorId: id,
        serves,
        ...(pools === undefined ? {} : { pools }),
        ...(scope === undefined ? {} : { scope }),
        ...claim,
        ...(claimedAt === undefined ? {} : { claimedAt: iso(claimedAt) }),
        refusals,
      });
    }
    return { since: iso(this.since), executors };
  }
}
