import type { InferenceDelta } from "@corbits-experimental/core-adapter-kit";
import type {
  BytesReader,
  Event,
  GateAnswer,
  Labels,
  NewInput,
  OpenGate,
  RunReport,
  RunState,
} from "@corbits-experimental/core-protocol";
import type { AnyDirector } from "../typed.ts";
import type { By, LogOptions, StartOptions } from "./types.ts";

/** What a runtime and a hub's client each do in their own way. */
export interface Door {
  start(d: AnyDirector, input: unknown, o: StartOptions): Promise<string>;
  /** Where the run stands once it rests; here, it is driven there. `d`: what its caller says it is a run of. */
  report(id: string, d?: AnyDirector): Promise<RunReport<unknown>>;
  /** Where the run stands now, whether it rests or not; nobody is had to go on with it. */
  look(id: string): Promise<RunReport<unknown>>;
  /** Has somebody go on with the run, and does not wait for it. */
  drive(id: string, d?: AnyDirector): void;
  /** `d`: what its caller says it is a run of, whose modules are read beside it. */
  state(id: string, d?: AnyDirector): Promise<RunState>;
  watch(id: string, from?: number, signal?: AbortSignal): AsyncIterable<Event>;
  events(id: string, o?: LogOptions): Promise<readonly Event[]>;
  answer(g: OpenGate, a: GateAnswer): Promise<void>;
  push(id: string, i: NewInput): Promise<void>;
  send(id: string, m: string): Promise<void>;
  cancel(id: string, reason: string, by: Pick<By, "principal">): Promise<void>;
  /** The runs that no other started; `live`: only those not yet ended. */
  list(q: { live?: true; labels?: Labels }): Promise<string[]>;
  delete(id: string): Promise<void>;
  bytes(
    id: string,
    ...what: Parameters<BytesReader["open"]>
  ): Promise<ReadableStream<Uint8Array>>;
  gates(q: { runId?: string; labels?: Labels }): Promise<OpenGate[]>;
  hear?(id: string, on: (d: InferenceDelta) => void): () => void;
  /** The definition the run goes on in, where it goes on here. */
  holds?(id: string): Promise<AnyDirector | undefined>;
  /** Whether this process began the run, and so holds the very code it began under. */
  began(id: string): boolean;
  /** The id of a run or an input that is given none. */
  newId(): string;
  isClosed(): boolean;
  /** In a test: waits until no run is at work, and says whether one was. Undefined where another process may move a run. */
  othersRest?: () => Promise<boolean>;
  /** Others go on with its runs, and it cannot tell whether one is there. */
  readonly othersWork?: boolean;
  /** Told what looks wrong and stops nothing. */
  readonly warn: (message: string) => void;
}

/** A run that no other started is the root of its own tree. */
export const rootOf = (state: RunState): string | undefined =>
  state.status.labels?.["run.root"] ?? state.status.runId;
