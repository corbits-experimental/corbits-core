import type {
  InputHandle,
  OpHandle,
  parse,
} from "@corbits-experimental/core-protocol";
import type { RetryPolicy } from "../decision/draft.ts";
import type { Child, Placed } from "./address.ts";
import { refusal } from "./refusal.ts";
import type { Selector } from "./selectors.ts";

// A shape a value must fit, as a module's op declares its input.
export type Shape = Parameters<typeof parse>[0];

// A function a definition holds: pure code that `decide` runs, given a
// value and answering JSON. An arrow's source text is hashed, so it must
// read nothing but its argument; a wasm function (`wasm`) is hashed by its
// library's bytes and can read nothing else.
export type PureFunction<I = never, O = unknown> = (input: I) => O;

// What every workflow step takes, and what a step that may retry adds.
interface Base {
  // Steps that must settle first. Every step its selectors read is in it
  // without being written; of those it only comes after, none may be lost
  // to a failure and one must complete, or this step is skipped.
  readonly after?: readonly string[];
  // Default: the run's input for a step after no other, the output of the
  // one step it comes after otherwise (a send: nothing).
  readonly input?: Selector;
  // The step to route to once this one has failed for good; it stands in,
  // and the run goes on and may complete.
  readonly onFailure?: string;
  // The step to route to once this one has failed for good, when the
  // failure still fails the run: it runs, and the run ends failed with this
  // step's own error. A step takes this or `onFailure`, never both.
  readonly compensate?: string;
  // Fail the attempt with code `timeout` when it has not settled by then.
  readonly timeoutMs?: number;
  // Read once the step is ready; it must read true or false. False skips
  // the step, and with it every step that reads it, and every step that
  // comes after it and after nothing else that completed.
  readonly when?: Selector;
}

interface Retryable extends Base {
  readonly retry?: RetryPolicy;
}

// A step is named by the one key that says what it calls. Each kind's
// fields, its own key among them: those that name what a registry holds say
// what they name, as a stored workflow names it (`loadWorkflow`).
export const FIELDS = {
  run: {
    run: "director",
    pool: "",
    pools: "",
    scheduleToStartMs: "",
    retry: "",
  },
  tool: { tool: "", retry: "" },
  call: { call: "op", retry: "" },
  send: { send: "", subject: "", retry: "" },
  receive: { receive: "input", where: "function" },
  compute: { compute: "function" },
  map: { map: "step", concurrency: "", tolerate: "" },
  loop: {
    loop: "director",
    pool: "",
    pools: "",
    scheduleToStartMs: "",
    while: "function",
    carry: "function",
    maxIterations: "",
  },
  wait: { wait: "" },
  race: { race: "racers" },
} satisfies Record<string, Readonly<Record<string, string>>>;
export type Kind = keyof typeof FIELDS;
const KINDS = Object.keys(FIELDS) as Kind[];

// A child run: a director the workflow holds, or one named by its address,
// in `pool` when given. `returns`: the shape the step's output must fit. A
// reply that is text (an agent's) is parsed as JSON first; one that does
// not parse or fit fails the step with code `invalid-output`.
export interface RunStep extends Retryable, Placed {
  readonly run: Child;
  readonly returns?: Shape;
}

// The tool the tools port runs, called with the input as its arguments.
export interface ToolStep extends Retryable {
  readonly tool: string;
  readonly returns?: Shape;
}

// A call of a module's op: its input, read by `input`, must fit the op's
// shape. Its idempotency key is the step's, the same on every attempt.
export interface CallStep extends Retryable {
  readonly call: OpHandle<unknown, unknown>;
}

export interface SendStep extends Retryable {
  readonly send: string;
  readonly subject?: string;
}

// Waits for a module's input, the first that `where` takes and no other step
// took, however early it arrived. `where` is asked with the step's own
// input too (say, the charge it waits on), so it can tell its input from
// another's.
export interface ReceiveStep extends Base {
  readonly receive: InputHandle<unknown>;
  readonly where?: (data: unknown, input: unknown) => boolean;
}

// A function of the step's input, run inside `decide`: the step starts and
// settles in one decision, and what it returns is its output. One that
// throws fails it for good with code `compute-function`. With `returns`, what it
// returns is fitted to that shape, as a run's output is.
export interface ComputeStep extends Base {
  readonly compute: PureFunction;
  readonly returns?: Shape;
}

// One step per item of the list its input reads, `<map>-<index>`, at most
// `concurrency` running at once. Its output is their outputs in the list's
// order; up to `tolerate` items may fail, each reading null there.
export interface MapStep extends Base {
  readonly map: ItemStep;
  readonly concurrency?: number;
  readonly tolerate?: number;
}

// Repeated runs of a director, every iteration at the address the first
// went to. Run after each iteration, inside `decide`, so both must be pure:
// `while` says whether to run another, `carry` makes its input (default:
// the iteration's output).
export interface LoopStep extends Base, Placed {
  readonly loop: Child;
  readonly while: (context: LoopContext) => boolean;
  readonly carry?: (context: LoopContext) => unknown;
  readonly maxIterations: number;
}

// Completes `forMs` after it starts, or at the time `until` resolves to, with
// its input as its output.
type Due =
  | { readonly forMs: number; readonly until?: never }
  | { readonly until: Selector; readonly forMs?: never };
export interface WaitStep extends Base {
  readonly wait: Due;
}

// A step that waits for something outside the run, and so may race: a
// director, a tool (which may wait for a person), a module's input, a loop,
// or time. It takes `retry` and `timeoutMs`, and reads the race's input.
export type Racer = RunStep | ToolStep | ReceiveStep | LoopStep | WaitStep;

// Racers `<race>-<name>`, started on the race's input; the first to settle
// for good decides the race, and every other is stopped. Its output is
// `{ winner, output }`, the racer's name and its output.
export interface RaceStep extends Omit<Base, "timeoutMs"> {
  readonly race: Readonly<Record<string, Racer>>;
}

// The steps a map runs for each item: any but a map or a race, with no
// `after`, `input`, `onFailure`, `compensate` or `when` of its own.
export type ItemStep = Exclude<WorkflowStep, MapStep | RaceStep>;

// What places a step in the workflow, which a map's step and a racer do
// not take: they read the input of the step that holds them.
export const PLACEMENT = [
  "after",
  "input",
  "onFailure",
  "compensate",
  "when",
] as const;

// Whether `stepId` has the form of an item of map `mapId`, `<map>-<index>`.
export function isItemId(mapId: string, stepId: string): boolean {
  return new RegExp(`^${RegExp.escape(mapId)}-\\d+$`, "u").test(stepId);
}

export interface LoopContext {
  // The iteration's own input, its output, and its 1-based number.
  readonly input: unknown;
  readonly output: unknown;
  readonly iteration: number;
}

// A workflow's steps by id.
export type Steps = Readonly<Record<string, WorkflowStep>>;

// The ids of keyed definitions (steps, a race's racers) in ascending
// code-unit order, the order the definition hash sorts keys in. Whatever
// reaches the log follows it, never the order written, so two definitions
// with one hash write one log.
export function idOrder(keyed: object): string[] {
  return Object.keys(keyed).toSorted();
}

export type WorkflowStep =
  | RunStep
  | ToolStep
  | CallStep
  | SendStep
  | ReceiveStep
  | ComputeStep
  | MapStep
  | LoopStep
  | WaitStep
  | RaceStep;

// A step that starts a child.
export type Spawning = RunStep | LoopStep;

export function isSpawning(step: WorkflowStep): step is Spawning {
  return "run" in step || "loop" in step;
}

// What a step calls, the one kind it has; one with none or several is not
// a step, refused as `where`'s when given.
export function kindOf(step: object, where?: string): Kind {
  const kinds = KINDS.filter((kind) => Object.hasOwn(step, kind));
  const [kind] = kinds;
  if (kind !== undefined && kinds.length === 1) return kind;
  const all = KINDS.join(", ");
  const why =
    kinds.length === 0
      ? `has none of ${all}; a step has one, naming what it calls`
      : `has ${kinds.join(" and ")}; a step has one of ${all}, naming what it calls`;
  throw refusal(where === undefined ? why : `${where}: ${why}`, "kind");
}

type Options<P extends WorkflowStep> = Omit<P, Kind>;

export function run(child: Child, options: Options<RunStep> = {}): RunStep {
  return { run: child, ...options };
}

export function tool(name: string, options: Options<ToolStep> = {}): ToolStep {
  return { tool: name, ...options };
}

export function call<In, Out>(
  op: OpHandle<In, Out>,
  options: Options<CallStep> = {},
): CallStep {
  return { call: op as OpHandle<unknown, unknown>, ...options };
}

export function send(to: string, options: Options<SendStep> = {}): SendStep {
  return { send: to, ...options };
}

// `I`: what the step's input reads, as `where` declares it.
export function receive<T, I = unknown>(
  input: InputHandle<T>,
  options: Omit<Options<ReceiveStep>, "where"> & {
    readonly where?: (data: T, input: I) => boolean;
  } = {},
): ReceiveStep {
  return { receive: input, ...options } as ReceiveStep;
}

export function compute<I, O>(
  fn: (input: I) => O,
  options: Options<ComputeStep> = {},
): ComputeStep {
  return { compute: fn, ...options };
}

export function map(step: ItemStep, options: Options<MapStep> = {}): MapStep {
  return { map: step, ...options };
}

export function loop(body: Child, options: Options<LoopStep>): LoopStep {
  return { loop: body, ...options };
}

export function wait(options: Base & Due): WaitStep {
  const { forMs, until, ...rest } = options;
  return { wait: until === undefined ? { forMs } : { until }, ...rest };
}

export function race(
  racers: Readonly<Record<string, Racer>>,
  options: Options<RaceStep> = {},
): RaceStep {
  return { race: racers, ...options };
}

// The step a step's failure routes to, by either field.
export function routeOf(step: Base | undefined): string | undefined {
  return step?.onFailure ?? step?.compensate;
}
