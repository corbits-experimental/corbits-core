import {
  moduleFold,
  runState,
  validateTransition,
  type Director,
  type Event,
  type ToolDefinition,
} from "@corbits-experimental/core-protocol";
import { MODULES } from "@corbits-experimental/core-protocol/conformance";
import type { NamedChild } from "../workflow/address.ts";
import { loadWorkflow } from "../workflow/load.ts";
import { answered, type Subject } from "./subjects-common.ts";
import { answerOf, stubFunction, type FunctionStub } from "./workflow-stubs.ts";
import {
  causeOf,
  envelope,
  filled,
  outcomeOf,
  recorded,
  type CauseGiven,
  type OutcomeGiven,
} from "./workflow-log.ts";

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

const load = (given: Stored): unknown =>
  answered(
    () => described(given),
    ({ ref }) => ({ ref }),
  );

interface DecideGiven extends Stored {
  readonly clock: string;
  readonly log: readonly object[];
  readonly cause: CauseGiven;
}

const decide = (given: DecideGiven): unknown =>
  answered(
    () => described(given),
    (director) => {
      const log = filled(given.clock, given.log);
      const state = moduleFold(director.modules ?? []).fold(log);
      return { commands: director.decide(state, causeOf(log, given.cause)) };
    },
  );

type Fed =
  | { readonly input: { readonly kind: string; readonly data: unknown } }
  | { readonly outcome: OutcomeGiven };

interface RunGiven extends Stored {
  readonly clock: string;
  readonly payload: unknown;
  readonly feed: readonly Fed[];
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
      // This run is folded with no module, so what one records is left out.
      if (command.type === "module") continue;
      this.append({ ...recorded(command), causationId });
    }
  }

  feed(fed: Fed): void {
    if ("input" in fed) {
      const event = this.append(fed.input);
      this.decide({ type: "input", event } as never, event.id);
      return;
    }
    const { intent, draft } = outcomeOf(this.log, fed.outcome);
    const event = this.append(draft);
    this.decide({ type: "outcome", event, intent } as never, event.id);
  }
}

function driven(director: Director, given: RunGiven): object {
  const run = new Run(director, given.clock);
  const directorRef = director.ref;
  const trigger = { type: "manual", payload: given.payload };
  const begun = run.append({
    kind: "run.started",
    data: { directorRef, trigger },
  });
  run.append({
    kind: "director.resolved",
    data: { directorRef, directorHash: "h" },
    causationId: begun.id,
  });
  run.decide({ type: "started", at: begun.at }, begun.id);
  for (const fed of given.feed) run.feed(fed);
  const log = run.log
    .slice(2)
    .map(({ kind, data, causationId }) =>
      causationId === undefined ? { kind, data } : { kind, data, causationId },
    );
  return { log };
}

const run = (given: RunGiven): unknown =>
  answered(
    () => described(given),
    (director) => driven(director, given),
  );

function stub(given: { stub: FunctionStub; args: unknown[] }): object {
  return answerOf(given.stub, given.args);
}

export const WORKFLOW_SUBJECTS: Readonly<Record<string, Subject>> = {
  "sdk.workflow.load": load as Subject,
  "sdk.workflow.decide": decide as Subject,
  "sdk.workflow.run": run as Subject,
  "sdk.workflow.function": stub as Subject,
};
