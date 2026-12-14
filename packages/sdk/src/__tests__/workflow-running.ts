import {
  moduleFold,
  validateTransition,
  type Cause,
  type Command,
  type Director,
  type Event,
  type IntentEvent,
  type Module,
  type RunState,
} from "@corbits-experimental/core-protocol";
import { at, RUN } from "./log.ts";

// A run of `director` driven as the executor drives it: each cause decided,
// its decisions appended and its intents issued, every event checked by
// `validateTransition`; the test plays the ports, the node and the person.
export interface Running {
  readonly events: Event[];
  state(): RunState;
  input(input: { kind: string; data: unknown }): void;
  outcome(intentId: string, result: unknown): void;
  // `kind data`, one per event from `head` on.
  since(head: number): string[];
}

// The event a command puts in the log, as the executor writes it.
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

class Run implements Running {
  readonly events: Event[] = [];
  readonly #director: Director;
  readonly #fold: ReturnType<typeof moduleFold>;

  constructor(director: Director, modules: readonly Module[]) {
    this.#director = director;
    this.#fold = moduleFold(modules);
  }

  state(): RunState {
    return this.#fold.fold(this.events);
  }

  append(draft: object): Event {
    const seq = this.events.length + 1;
    const actor = { executorId: "exec", lease: 1 };
    const id = `e${String(seq)}`;
    const envelope = { v: 1, runId: RUN, seq, id, at: at(seq), actor };
    const event = { ...envelope, ...draft } as Event;
    const legal = validateTransition(this.state(), event);
    if (!legal.ok) throw new Error(`${event.kind}: ${legal.error.message}`);
    this.events.push(event);
    return event;
  }

  // As the executor: nothing is decided once the run has ended.
  decide(cause: Cause, causationId: string): void {
    if (this.state().status.status !== "running") return;
    for (const command of this.#director.decide(this.state(), cause)) {
      const event = recorded(command);
      if (event) this.append({ ...event, causationId });
    }
  }

  input(input: { kind: string; data: unknown }): void {
    const event = this.append(input);
    this.decide({ type: "input", event } as Cause, event.id);
  }

  outcome(intentId: string, result: unknown): void {
    const intent = this.events.find(
      (e): e is IntentEvent =>
        e.kind.startsWith("intent.") &&
        (e as IntentEvent).data.intentId === intentId,
    );
    if (!intent) throw new Error(`no intent ${intentId}`);
    const kind = intent.kind.replace("intent.", "outcome.");
    const data = { intentId, result };
    const event = this.append({ kind, data, causationId: intent.id });
    this.decide({ type: "outcome", event, intent } as Cause, event.id);
  }

  since(head: number): string[] {
    return this.events
      .slice(head)
      .map((e) => `${e.kind} ${JSON.stringify(e.data)}`);
  }
}

export function running(
  director: Director,
  payload: unknown = null,
  modules: readonly Module[] = [],
): Running {
  const run = new Run(director, modules);
  const begun = run.append({
    kind: "run.started",
    data: { directorRef: director.ref, trigger: { type: "manual", payload } },
  });
  const declared = modules.map(({ name, version }) => ({ name, version }));
  const resolved = { directorRef: director.ref, directorHash: director.hash };
  run.append({
    kind: "director.resolved",
    data: declared.length > 0 ? { ...resolved, modules: declared } : resolved,
    causationId: begun.id,
  });
  run.decide({ type: "started", at: begun.at }, begun.id);
  return run;
}
