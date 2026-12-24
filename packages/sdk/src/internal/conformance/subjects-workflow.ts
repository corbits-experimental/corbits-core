import {
  moduleFold,
  runState,
  validateTransition,
  type Command,
  type Director,
  type Event,
  type IntentEvent,
  type ToolDefinition,
} from "@corbits-experimental/core-protocol";
import { MODULES } from "@corbits-experimental/core-protocol/conformance";
import type { NamedChild } from "../workflow/address.ts";
import { loadWorkflow } from "../workflow/load.ts";
import { refusedOf, type Subject } from "./subjects-common.ts";
import { answerOf, stubFunction, type FunctionStub } from "./workflow-stubs.ts";
import { causeOf, envelope, filled, type CauseGiven } from "./workflow-log.ts";

// The SDK's workflow subjects (conformance/workflow/**/*.jsonl): a stored
// workflow loaded from its registry written as data, then decided on a log
// or run on a feed of causes. Every language's SDK answers the same rows.

export interface RegistryGiven {
  readonly functions?: Readonly<Record<string, FunctionStub>>;
  readonly directors?: readonly NamedChild[];
  readonly tools?: readonly ToolDefinition[];
  readonly modules?: readonly "payments"[];
}

export interface Stored {
  readonly workflow: unknown;
  readonly registry?: RegistryGiven;
  readonly takesOver?: readonly string[];
}

type Refused = { readonly refused: { readonly code: string } };

// The workflow a row describes, or what `loadWorkflow` throws of it.
export function described(given: Stored): Director {
  const { functions = {}, directors, tools } = given.registry ?? {};
  // A name given twice is two modules of one name, not one held twice.
  const modules = given.registry?.modules?.map((name, i, all) =>
    all.indexOf(name) === i ? MODULES[name] : { ...MODULES[name] },
  );
  const table = Object.fromEntries(
    Object.entries(functions).map(([name, written]) => [
      name,
      stubFunction(written),
    ]),
  );
  return loadWorkflow(
    given.workflow,
    {
      functions: table,
      ...(directors ? { directors } : {}),
      ...(tools ? { tools } : {}),
      ...(modules ? { modules } : {}),
    },
    { takesOver: given.takesOver ?? [] },
  );
}

function loaded(given: Stored): Director | Refused {
  const director = refusedOf(() => described(given));
  return "value" in director ? director.value : director;
}

const isRefused = (value: object): value is Refused => "refused" in value;

function load(given: Stored): object {
  const director = loaded(given);
  return isRefused(director) ? director : { ref: director.ref };
}

interface DecideGiven extends Stored {
  readonly clock: string;
  readonly log: readonly object[];
  readonly cause: CauseGiven;
}

function decide(given: DecideGiven): object {
  const director = loaded(given);
  if (isRefused(director)) return director;
  const log = filled(given.clock, given.log);
  const commands = director.decide(
    moduleFold(director.modules ?? []).fold(log),
    causeOf(log, given.cause),
  );
  return { commands };
}

type Fed =
  | { readonly input: { readonly kind: string; readonly data: unknown } }
  | {
      readonly outcome: { readonly intentId: string; readonly result: unknown };
    };

interface RunGiven extends Stored {
  readonly clock: string;
  readonly payload: unknown;
  readonly feed: readonly Fed[];
}

// The event a command puts in the log, as an executor writes it.
function recorded(command: Command): object | undefined {
  switch (command.type) {
    case "append":
      return command.event;
    case "issue": {
      const { port, op, input, intentId } = command;
      return { kind: `intent.${port}.${op}`, data: { intentId, input } };
    }
    case "complete":
      return {
        kind: "run.completed",
        data: command.output ? { output: command.output } : {},
      };
    case "fail":
      return { kind: "run.failed", data: { error: command.error } };
    default:
      return undefined;
  }
}

// A run driven as an executor drives it: started, then each cause of the
// feed appended and decided, every decision appended under it, until the
// run ends. Its answer is the log from the first decision on (seq 3).
class Run {
  readonly log: Event[] = [];
  constructor(
    readonly director: Director,
    readonly clock: string,
  ) {}

  append(draft: object): Event {
    const event = {
      ...envelope(this.clock, this.log.length + 1),
      ...draft,
    } as Event;
    const legal = validateTransition(runState.fold(this.log), event);
    if (!legal.ok) throw new Error(`${event.kind}: ${legal.error.message}`);
    this.log.push(event);
    return event;
  }

  decide(cause: Parameters<Director["decide"]>[1], causationId: string): void {
    const state = runState.fold(this.log);
    if (state.status.status !== "running") return;
    for (const command of this.director.decide(state, cause)) {
      const event = recorded(command);
      if (event) this.append({ ...event, causationId });
    }
  }

  feed(fed: Fed): void {
    if ("input" in fed) {
      const event = this.append(fed.input);
      this.decide({ type: "input", event } as never, event.id);
      return;
    }
    const { intentId, result } = fed.outcome;
    const intent = this.log.find(
      (e): e is IntentEvent =>
        e.kind.startsWith("intent.") &&
        (e as IntentEvent).data.intentId === intentId,
    );
    if (!intent) throw new Error(`no intent ${intentId}`);
    const kind = intent.kind.replace("intent.", "outcome.");
    const draft = { kind, data: { intentId, result }, causationId: intent.id };
    const event = this.append(draft);
    this.decide({ type: "outcome", event, intent } as never, event.id);
  }
}

function run(given: RunGiven): object {
  const director = loaded(given);
  if (isRefused(director)) return director;
  const driven = new Run(director, given.clock);
  const directorRef = director.ref;
  const trigger = { type: "manual", payload: given.payload };
  const begun = driven.append({
    kind: "run.started",
    data: { directorRef, trigger },
  });
  driven.append({
    kind: "director.resolved",
    data: { directorRef, directorHash: "h" },
    causationId: begun.id,
  });
  driven.decide({ type: "started", at: begun.at }, begun.id);
  for (const fed of given.feed) driven.feed(fed);
  const log = driven.log
    .slice(2)
    .map(({ kind, data, causationId }) =>
      causationId === undefined ? { kind, data } : { kind, data, causationId },
    );
  return { log };
}

function stub(given: { stub: FunctionStub; args: unknown[] }): object {
  return answerOf(given.stub, given.args);
}

export const WORKFLOW_SUBJECTS: Readonly<Record<string, Subject>> = {
  "sdk.workflow.load": load as Subject,
  "sdk.workflow.decide": decide as Subject,
  "sdk.workflow.run": run as Subject,
  "sdk.workflow.function": stub as Subject,
};
