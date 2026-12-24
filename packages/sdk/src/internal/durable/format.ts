import {
  defineModule,
  fnv1a64,
  type Failure,
  type RunState,
} from "@corbits-experimental/core-protocol";
import { type } from "arktype";

// What a durable function keeps in its run's log beside the protocol's own
// events: the `durable` module, and the record each step holds as the input
// of its `step.started`. The module's version names both.

export const STOP = "durable-stop";
export const CHANGED = "durable-changed";

// The gate a parked run opens: one for each park, so an answer says which
// problem it is about.
export const changedGate = (park: number): string =>
  `${CHANGED}-${String(park)}`;

export interface Retry {
  readonly attempts: number;
  readonly backoffMs: number;
  // The longest wait between two attempts: a day where there is none.
  readonly maxBackoffMs?: number;
  // Codes that alone are tried again, and codes that never are.
  readonly only?: readonly string[];
  readonly unless?: readonly string[];
}

// What a step asks for: exactly one key.
export type What =
  | { readonly call: { readonly tool: string; readonly with: object } }
  | {
      readonly op: {
        readonly module: string;
        readonly op: string;
        readonly with: unknown;
      };
    }
  | {
      readonly child: {
        readonly director: string;
        readonly hash?: string;
        readonly with: unknown;
      };
    }
  | {
      readonly prompt: {
        readonly source: { readonly sourceId: string; readonly model?: string };
        readonly instructions: string;
        readonly about: string;
      };
    }
  | {
      readonly gate: {
        readonly type: "approval" | "answer";
        readonly request?: unknown;
      };
    }
  | { readonly signal: { readonly name: string; readonly of?: string } }
  | { readonly message: Record<string, never> }
  | { readonly input: { readonly kind: string } }
  | { readonly sleep: { readonly ms: number } }
  | { readonly until: { readonly at: string } }
  | { readonly now: Record<string, never> }
  // The undo of a step the function no longer waits for, by its id.
  | UndoStep;

export interface UndoStep {
  readonly undo: { readonly step: string };
}

const KINDS = [
  "call",
  "op",
  "child",
  "prompt",
  "gate",
  "signal",
  "message",
  "input",
  "sleep",
  "until",
  "now",
  "stop",
] as const;
type Kind = (typeof KINDS)[number] | "undo";

// The one kind of a record, or undefined where it holds none or several.
// `undo` is a kind only where no other stands beside it; there it is the
// step's own undo.
export function kindOf(record: object): Kind | undefined {
  const [kind, another] = KINDS.filter((k) => Object.hasOwn(record, k));
  if (kind !== undefined) return another === undefined ? kind : undefined;
  const { undo } = record as { undo?: { step?: unknown } };
  return typeof undo?.step === "string" ? "undo" : undefined;
}

// What an undo may be: something with an effect that can be sent from its
// record alone. A prompt takes nothing back.
const UNDOES = new Set<Kind | undefined>(["call", "op", "child"]);

// Whether an undo has one kind that can be one, and nothing of a step's own.
export const isUndoKind = (undo: object): boolean =>
  UNDOES.has(kindOf(undo)) &&
  !Object.hasOwn(undo, "undo") &&
  !Object.hasOwn(undo, "n");

// The step whose undo a step awaits, where that is what it asks for.
export const undoneBy = (asked: object): string | undefined =>
  kindOf(asked) === "undo" ? (asked as UndoStep).undo.step : undefined;

// The steps that have an effect, which a lost answer leaves in doubt.
const EFFECTS = new Set<Kind | undefined>(["call", "op", "prompt", "child"]);
export const hasEffect = (asked: object): boolean => EFFECTS.has(kindOf(asked));

export type Asked = What & {
  readonly retry?: Retry;
  readonly timeoutMs?: number;
  readonly idempotent?: true;
};

// The undo in a step's record: `outputAs` names the argument that is given
// the step's output, and is in no undo's own record.
export type Undo = Asked & { readonly outputAs?: string };

// The record of a step the function began: `n` its place among them.
export type StepRecord = Asked & {
  readonly n: number;
  readonly undo?: Undo | UndoStep["undo"];
};

export function undoOf(record: object): Undo | undefined {
  if (undoneBy(record) !== undefined) return undefined;
  return (record as { undo?: Undo }).undo;
}

// Why a parked function does not fit its log, and the step it is about.
const PROBLEMS = [
  "unread",
  "asks",
  "begins",
  "lets-go",
  "waits",
  "gone",
  "ends",
] as const;
export interface Problem {
  readonly why: (typeof PROBLEMS)[number];
  readonly step?: string;
}

export const Doubted = type({ step: "string" });
// `data` is left out where no event could hold it.
export const Taken = type({
  inputId: "string",
  kind: "string",
  "data?": "unknown",
});

// No reducer: the module's state is the default, a list of each event's
// data. The order steps settled in is the kernel's `settledSeq`.
export const durable = defineModule({
  name: "durable",
  version: 1,
  events: {
    kept: Taken,
    doubted: Doubted,
    // What a call or a child gave once its step no longer waited for it,
    // which the kernel's state does not keep of a call.
    // `output` is left out where no event could hold it.
    late: type({ step: "string", "output?": "unknown" }),
    // `seen` is the settledSeq of the last step the function had been
    // handed, `was` the hash the log held before `directorHash`.
    parked: type({
      problem: { why: type.enumerated(...PROBLEMS), "step?": "string" },
      seen: "number.integer >= 0",
      directorHash: "string",
      "was?": "string",
    }),
    ended: type({ error: "object" }),
  },
  inputs: { stop: type({ "reason?": "string" }) },
});

export type DurableState = ReturnType<typeof durable.read>;
export type Kept = DurableState["kept"][number];

// The gate a parked run waits at: that of its last park, while it is open.
export function parkedAt(state: RunState, d: DurableState): string | undefined {
  const gateId = changedGate(d.parked.length);
  return state.gates.some((g) => g.gateId === gateId) ? gateId : undefined;
}

const PLAIN = /^[A-Za-z][A-Za-z0-9_-]{0,79}$/u;

// A step's id made of the name an author gave: the name when it can be one
// and is none of the format's own, else a readable start of it and its hash.
// 80 characters leave room for the ids made of it, within 128, such as
// `_timer-timeout-undo-<name>-<n>-<attempt>`.
export function stepName(name: string): string {
  if (PLAIN.test(name) && !/^(?:undo|durable)-/u.test(name)) return name;
  const readable = [...name].map((c) => (/[A-Za-z0-9_-]/u.test(c) ? c : "_"));
  return `x-${readable.slice(0, 61).join("")}_${fnv1a64(name)}`;
}

// The ids the steps of one run of a function have taken, by their names.
export class Names {
  constructor(
    // The next number each name is given. Ids are only ever added, so one
    // found taken stays taken, and the search goes on from the last.
    private readonly numbers = new Map<string, number>(),
    private readonly taken = new Set<string>(),
  ) {}

  next(name: string): string {
    let k = this.numbers.get(name) ?? 1;
    let id = "";
    do {
      id = stepName(k === 1 ? name : `${name}-${String(k)}`);
      k += 1;
    } while (this.taken.has(id));
    this.numbers.set(name, k);
    this.taken.add(id);
    return id;
  }

  // To see what an id would be, and take none.
  copy(): Names {
    return new Names(new Map(this.numbers), new Set(this.taken));
  }
}

// The codes of a failure that says nothing of whether the effect was had.
const DOUBTFUL = new Set(["timeout", "interrupted", "aborted", "port-error"]);
export const isDoubtful = (error: Failure): boolean =>
  DOUBTFUL.has(error.code ?? "");

export const isObject = (value: unknown): value is object =>
  typeof value === "object" && value !== null && !Array.isArray(value);
