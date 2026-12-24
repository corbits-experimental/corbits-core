import {
  type BytesReader,
  type CancelRequest,
  type Event,
  type GateAnswer,
  type GateRef,
  type NewInput,
  type OpenGate,
  type Director,
  type RunReport,
  type RunState,
  type StartOptions,
  type Labels,
  type ValueRef,
} from "@corbits-experimental/core-protocol";

export interface ForkOptions {
  // The seq of the last event the copy keeps.
  readonly through: number;
}

// Disposing it stops the executor mid-cycle, as a crash would; the log
// stays as it is.
export interface Operator extends AsyncDisposable {
  // Appends the run's `run.started` and returns its id, for a run another
  // call drives, or one not driven yet.
  start(director: Director, options?: StartOptions): Promise<string>;
  // Drives the run, and every child it spawns, until it has ended or waits
  // on something only a caller can send (an answer, a module's input, a
  // message, a signal).
  // Rejects with an error from work nobody awaited (a timer's wakeup, a
  // child's drive), which also stops the runtime.
  run(runId: string): Promise<RunReport>;
  // Starts a run as `start` does and drives it as above; the report
  // carries its `runId`.
  run(director: Director, options?: StartOptions): Promise<RunReport>;
  // Answers an open gate; refused when there is none.
  answer(gate: GateRef | undefined, answer: GateAnswer): Promise<void>;
  // A chat message to the run's conversation.
  send(runId: string, content: string): Promise<void>;
  cancel(runId: string, cancel: CancelRequest): Promise<void>;
  // Any input: a signal, or one of the above built by hand.
  push(runId: string, input: NewInput): Promise<void>;
  // A new run whose log is the run's first `through` events; `run` drives
  // it on from there.
  fork(runId: string, options: ForkOptions): Promise<string>;
  state(runId: string): Promise<RunState>;
  // Whole, each value the run's blobs hold put back; `stored`, as the log
  // holds them, which is what a chain covers.
  events(
    runId: string,
    read?: { readonly stored?: boolean },
  ): Promise<readonly Event[]>;
  // The bytes a value of the run names, or a range of them.
  bytes(runId: string): BytesReader;
  // Erases an ended run's content and keeps its log, so its chain still
  // verifies: first the `values.erased` that makes
  // every value read absent, then its blobs and its undelivered inputs.
  // Given `values`, only theirs, each by its position or bytes by their
  // blob, of a run that need not have ended but whose state no longer
  // holds them. Given `{ unnamed: true }`, every blob nothing names.
  erase(
    runId: string,
    values?: readonly ValueRef[] | { readonly unnamed: true },
  ): Promise<void>;
  // Removes an ended run: its blobs and undelivered inputs, then its log;
  // of an id with no log, what was put or queued under it (`no-such-run`).
  delete(runId: string): Promise<void>;
  // The run's events as they are appended, from the first; ends after its
  // terminal event or once the runtime is disposed.
  // From `from` (default 1), as the hub client's `stream`, until `signal`.
  watch(
    runId: string,
    follow?: { from?: number; signal?: AbortSignal },
  ): AsyncIterable<Event>;
  // The gates open in `runId`'s tree, or on every live run of its stores,
  // of the runs carrying `labels`: the rows of the hub's `GET /gates`.
  gates(query?: { runId?: string; labels?: Labels }): Promise<OpenGate[]>;
}
