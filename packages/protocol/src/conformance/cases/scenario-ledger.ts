import {
  isUnrecorded,
  runState,
  wentOnUnder,
  type AppendRequest,
  type Cause,
  type Event,
  type NewInput,
  type RunState,
} from "../../index.ts";

// What the log store of a scenario holds, kept beside it as each append is
// answered, and the orderings an executor must keep that only the world can
// see ("Executor scenarios"; the closed list of
// `panel-executor-order`): each is checked at the port it serves against
// the log as the store holds it at that instant, and a breach is a problem
// citing the runner's rule and the executor's.

const { reduce: fold } = runState;

export class Ledger {
  // The starting log is the world's own, appended before any executor is.
  starting = true;
  private state: RunState = runState.init();
  private readonly stored = new Set<string>();
  private readonly intents = new Map<string, number>();
  // The ids of the inputs the log records, as themselves or refused.
  private readonly inputs = new Set<string>();
  // The leases the log store has taken an append under, the fence included.
  private readonly fenced = new Set<number>();
  // The last lease each executor was handed.
  private readonly granted = new Map<string, number>();
  // Every input a step pushed, by id.
  private readonly pushed = new Map<string, NewInput>();

  constructor(private readonly problems: string[]) {}

  private problem(what: string, ...rules: string[]): void {
    this.problems.push(`${what} ${rules.map((r) => `[${r}]`).join("")}`);
  }

  // The seq of the intent the log holds under `intentId`.
  seqOf(intentId: string): number | undefined {
    return this.intents.get(intentId);
  }

  grant(executor: string, lease: number): void {
    this.granted.set(executor, lease);
  }

  push(input: NewInput): void {
    this.pushed.set(input.data.inputId, input);
  }

  // Before an append reaches the store: under a lease of its own an
  // executor fences before it writes.
  appending(req: AppendRequest): void {
    if (this.starting || req.events.length === 0) return;
    if (this.fenced.has(req.lease)) return;
    const what = `an append of ${String(req.events.length)} under lease ${String(req.lease)} before its fence was answered ok`;
    this.problem(what, "scenario.call.unfenced", "exec.order.fence-first");
  }

  // Once the store answers an append ok, ending at `head`.
  appended(req: AppendRequest, head: number): void {
    this.fenced.add(req.lease);
    const first = head - req.events.length + 1;
    req.events.forEach((event, i) => {
      const seq = first + i;
      const { data } = event as { data: Record<string, unknown> };
      const { intentId, inputId } = data;
      this.stored.add(event.id);
      const intent = event.kind.startsWith("intent.");
      if (intent && typeof intentId === "string") {
        this.intents.set(intentId, seq);
      }
      const input = event.kind.startsWith("input.");
      if (input && typeof inputId === "string") this.inputs.add(inputId);
      this.state = fold(this.state, { ...event, seq } as Event);
    });
  }

  // A driven call is started only for an intent whose append was answered
  // ok, under a lease the store has taken.
  calling(executor: string, intentId: string, made: string): void {
    if (!this.intents.has(intentId)) {
      const what = `${made} before its intent's append was answered ok`;
      this.problem(what, "scenario.call.unlogged", "intent.order");
    }
    const lease = this.granted.get(executor);
    if (lease === undefined || !this.fenced.has(lease)) {
      const what = `${made} before its fence was answered ok`;
      this.problem(what, "scenario.call.unfenced", "exec.order.fence-first");
    }
  }

  // A cause is decided once, in the batch that appends it: never one the
  // log already holds, but `started`, whose event a node appended alone.
  deciding(cause: Cause, which: string): void {
    if (cause.type === "started" || !this.stored.has(cause.event.id)) return;
    const what = `${which} on ${cause.event.id}, a cause the log already holds`;
    this.problem(
      what,
      "scenario.decision.stored-cause",
      "log.append.cause-batch",
    );
  }

  // An input is acked only once the log holds it, or it is one that leaves
  // no record (a redelivery, a firing the run no longer waits on).
  acking(inputIds: readonly string[]): void {
    for (const inputId of inputIds) {
      if (this.inputs.has(inputId)) continue;
      const input = this.pushed.get(inputId);
      if (input !== undefined && isUnrecorded(this.state, input)) continue;
      const what = `an ack of ${inputId} before the log held it`;
      this.problem(what, "scenario.ack.unstored", "exec.input.acked");
    }
  }

  // A run's director is resolved under the hash the run is under, as the
  // log holds it now: none when its start named none. A parked run's is
  // resolved under the hash it last went on under too.
  resolving(executor: string, hash: string | undefined): void {
    const { directorHash, startHash } = this.state.status;
    const held = directorHash ?? startHash;
    if (hash === held) return;
    if (hash !== undefined && hash === wentOnUnder(this.state)) return;
    const what = `${executor} resolved the director under ${hash ?? "no hash"}, not ${held ?? "none"}`;
    this.problem(what, "scenario.director.hash", "exec.resolve");
  }
}
