import type {
  BytesReader,
  Event,
  Failure,
  InboundMessage,
  Labels,
  NewInput,
  RunState,
  Sigs,
  Trigger,
  WaitingOn,
} from "@corbits-experimental/core-protocol";
import type { Failed } from "../failed.ts";
import type { Duration } from "../json.ts";
import type { Tool } from "../tool.ts";

/** Who asks, and what they signed. A hub writes down whose token it is, and takes no `principal`. */
export interface By {
  readonly principal?: string;
  readonly sigs?: Sigs;
}
export interface StartOptions extends By {
  readonly runId?: string;
  readonly labels?: Labels;
  /** Only the workers of this pool take it. */
  readonly pool?: string;
  /** The version to start under, where it is not the one that is current. */
  readonly hash?: string;
  /** Fails the run where no worker has taken it by then. A hub sees to that when a worker asks it for work: with none connected at all, the run waits on. */
  readonly startWithin?: Duration;
  /** What set it off, in place of an input: its `payload` is what the run is given, and its `type` is kept in the log. */
  readonly trigger?: Trigger;
}
/** An input, which may be left out where it may be `null`, or in its place `undefined` and a `trigger`. */
export type Given<In, O> =
  | (null extends In ? [input?: In, options?: O] : [input: In, options?: O])
  | [input: undefined, options: O & { readonly trigger: Trigger }];

interface Stands {
  /** What the agent last said, at a gate too. */
  readonly reply?: string;
  /** Open in the run and its children; none once it has ended. */
  readonly gates: readonly Gate[];
}
/** Where a run stands once nobody but its caller can move it on. What does not apply is `undefined`. */
export type Standing<Out> = Stands &
  (
    | {
        readonly status: "completed";
        readonly output: Out;
        readonly error?: undefined;
        readonly waitingOn?: undefined;
      }
    | {
        readonly status: "failed" | "cancelled";
        readonly error: Failed;
        readonly output?: undefined;
        readonly waitingOn?: undefined;
      }
    | {
        readonly status: "waiting";
        readonly waitingOn: WaitingOn;
        readonly output?: undefined;
        readonly error?: undefined;
      }
  );

/** A question to a person that a run waits at. */
export interface Gate {
  /** What `run.gate(name)` takes: the name a workflow gave it, or the tool whose call it holds. */
  readonly name: string;
  /** Its own in the run: two calls of one tool make two gates of one name. */
  readonly id: string;
  readonly runId: string;
  /** The agent or workflow that asks. */
  readonly from: string;
  /** `changed`: no question for staff. The workflow was changed under the run; `reason` says what to do before it is approved. */
  readonly type: "approval" | "answer" | "changed";
  readonly request: unknown;
  readonly reason?: string;
  /** The model's call it is about, where it is about one. */
  readonly call?: { readonly tool: string; readonly input: unknown };
  /** Each comes back once the answer is written down; the run goes on when somebody works on it. */
  approve(by?: By): Promise<void>;
  deny(reason: string, by?: By): Promise<void>;
  /** Any JSON; `content([..])` to show a model a picture. */
  answer(given: unknown, by?: By): Promise<void>;
}
export interface Called<In = unknown, Out = unknown> {
  readonly tool: string;
  readonly input: In;
  readonly output?: Out;
  readonly error?: Failure;
}
/** A message with more to it than its text. */
export type Message = Pick<
  InboundMessage,
  "content" | "payload" | "attachments" | "subject" | "from"
>;

/** One run, here or at a hub. */
export interface Run<Out = unknown> {
  readonly id: string;
  /** What it gives, once it has ended; throws `Failed` where it failed. It waits as long as somebody may still answer, and tells `onWarning` what it waits for; in a test, where nobody can, it throws `waits`. */
  output(): Promise<Out>;
  /** Where it stands, once only a caller can move it on or it has ended. */
  settled(): Promise<Standing<Out>>;
  /** The next open gate, or that of this name (or id), once the run waits at it; throws `ended` where the run ended without. A gate asked again under its name, `manager-2`, is found by `manager` too. */
  gate(name?: string): Promise<Gate>;
  /** The gates open now, in it and its children, without waiting for any. */
  gates(): Promise<Gate[]>;
  send(message: string | Message): Promise<void>;
  /** Gives a module's input to the run, waits until the run has taken it and gives the event it became: the first one, where its id was given before. Throws `Failed` where the run refused it. */
  push(input: NewInput): Promise<Event>;
  /** Comes back once the input is written down, whoever goes on with the run, and whether or not it was given before: for a webhook, which only has to be told that it was heard. What cannot be right throws at once; what the run refuses later is told to `onWarning`. */
  push(input: NewInput, options: { readonly wait: false }): Promise<void>;
  /** Ends a workflow written as a function and undoes what it did; throws `Failed` where the run is of another kind. It comes back once the run has taken it, or with `wait: false` once it is written down. */
  stop(reason: string, options?: { readonly wait?: boolean }): Promise<void>;
  /** Ends any run at once and undoes nothing. */
  cancel(reason: string, by?: Pick<By, "principal">): Promise<void>;
  /** What has happened in it so far; `stored`: as the log holds it, large values left out. */
  log(options?: LogOptions): Promise<readonly Event[]>;
  /** What happens in it, from its start or `from` and as it happens, until it ends: that of a conversation goes on. */
  events(
    options?: Pick<LogOptions, "from"> & { readonly signal?: AbortSignal },
  ): AsyncIterable<Event>;
  state(): Promise<RunState>;
  /** The calls of a tool so far, or of every tool, in the order they were asked for. */
  calls<In, O>(tool: Tool<string, In, O>): Promise<Called<In, O>[]>;
  calls(name?: string): Promise<Called[]>;
  /** The bytes of a picture or a file, whole or a range of them: `what` is the `source` that a block in `state()` or `log()` has. */
  bytes(
    ...what: Parameters<BytesReader["open"]>
  ): ReturnType<BytesReader["open"]>;
  /** Removes a run that has ended, with all it held; throws `run-live` before that. The runs it started are runs of their own, and stay. */
  delete(): Promise<void>;
}
export interface LogOptions {
  /** The number of the first event wanted. */
  readonly from?: number;
  readonly stored?: boolean;
}
