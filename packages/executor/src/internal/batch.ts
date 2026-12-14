import {
  FORMAT,
  listingBytes,
  parseEvent,
  tooLarge,
  validateTransition,
  type AnyIntentEvent,
  type BlobEntry,
  type Clock,
  type Event,
  type EventId,
  type ExecutorOptions,
  type NewEvent,
  type NewInput,
  type RunId,
  type RunState,
} from "@corbits-experimental/core-protocol";

// What the executor wants appended, before it has an envelope.
export interface Draft {
  readonly kind: string;
  readonly data: unknown;
  readonly causationId?: EventId;
  // The values of `data` already in the run's blobs, and `data` as the log
  // holds it, each of them empty: an input its node spilled, recorded as it
  // was pulled and decided on filled.
  readonly blobs?: BlobEntry[];
  readonly stored?: unknown;
}

// An input as the inbox held it, which the log takes as it is: the node's
// value, in the form its node stored it; and `filled`,
// each value its node spilled put back, which the director decides on.
export interface Pulled {
  readonly input: NewInput;
  readonly filled: NewInput;
}

export interface Rejection {
  // `malformed`: the event fails the protocol schema, or with `too-large`
  // would be over the size an event may be. `illegal`: validateTransition
  // refused it.
  readonly reason: "malformed" | "illegal";
  readonly code?: "too-large";
  // With `illegal`: the transition rule broken.
  readonly rule?: string;
  readonly message: string;
}

export interface Envelope {
  readonly options: ExecutorOptions;
  // How the run's state folds: the kernel's views, and the states of the
  // modules its director carries beside them.
  readonly fold: (state: RunState, event: Event) => RunState;
  readonly runId: RunId;
  readonly lease: number;
  readonly clock: Clock;
  readonly ids: () => string;
}

interface Staged {
  readonly fresh: NewEvent;
  readonly event: Event;
  readonly state: RunState;
}

export function isRejection(value: object): value is Rejection {
  return "reason" in value;
}

// One atomic append in the making. Each event is validated against the state
// the events before it produce, so a cause and the decisions it led to can be
// checked and appended together.
export class Batch {
  private readonly staged: Staged[] = [];

  constructor(
    private readonly base: RunState,
    private readonly envelope: Envelope,
  ) {}

  get state(): RunState {
    return this.staged.at(-1)?.state ?? this.base;
  }

  get size(): number {
    return this.staged.length;
  }

  get fresh(): NewEvent[] {
    return this.staged.map((s) => s.fresh);
  }

  // Each intent staged, with the state as of it.
  intents(): { intent: AnyIntentEvent; state: RunState }[] {
    return this.staged.flatMap(({ event, state }) =>
      event.kind.startsWith("intent.")
        ? [{ intent: event as AnyIntentEvent, state }]
        : [],
    );
  }

  add(draft: Draft): Event | Rejection {
    const { options, runId, lease, clock, ids } = this.envelope;
    const { executorId } = options;
    // Every bytes value is listed in `blobs`, as the node would list it, so
    // what is sealed names every blob the event does.
    const fresh = listingBytes({
      v: FORMAT,
      runId,
      id: ids(),
      actor: { executorId, lease },
      at: clock().toISOString(),
      kind: draft.kind,
      data: draft.stored ?? draft.data,
      ...(draft.causationId === undefined
        ? {}
        : { causationId: draft.causationId }),
      ...(draft.blobs === undefined ? {} : { blobs: draft.blobs }),
    } as NewEvent);
    const state = this.state;
    // The store assigns `seq`; the batch is atomic and appended at the head
    // this state was folded to, so the prediction holds or the append fails.
    const event = { ...fresh, data: draft.data, seq: state.head + 1 } as Event;
    const parsed = parseEvent(event);
    if (!parsed.ok) {
      return { reason: "malformed", message: parsed.issues.join("; ") };
    }
    // The node measures and spills; this is a lower
    // bound it cannot pass: an event too large even with every payload in
    // the node's blobs, or with no blobs, as it stands, which the run can
    // still record as a failure rather than be refused whole.
    const large = tooLarge(event, options.ports.blobs && 0);
    if (large)
      return { reason: "malformed", code: "too-large", message: large };
    const legal = validateTransition(state, event);
    if (!legal.ok) {
      const { rule, message } = legal.error;
      return { reason: "illegal", rule, message };
    }
    this.staged.push({ fresh, event, state: this.envelope.fold(state, event) });
    return event;
  }

  // A draft the executor writes itself is legal by construction; a rejection
  // here is a bug in the executor or the protocol.
  must(draft: Draft): Event {
    const added = this.add(draft);
    if (isRejection(added)) {
      throw new Error(`${draft.kind} rejected: ${added.message}`);
    }
    return added;
  }

  truncate(size: number): void {
    this.staged.length = size;
  }
}
