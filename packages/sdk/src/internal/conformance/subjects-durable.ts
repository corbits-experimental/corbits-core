import {
  moduleFold,
  parseEvent,
  validateTransition,
  type Cause,
  type Command,
  type Director,
  type Event,
  type IntentEvent,
} from "@corbits-experimental/core-protocol";
import { MODULES } from "@corbits-experimental/core-protocol/conformance";
import { durableDirector } from "../durable/engine.ts";
import { durable, stepName } from "../durable/format.ts";
import type { DurableFunction } from "../durable/replay.ts";
import { reading } from "../durable/reading.ts";
import { programmed, type Program } from "./durable-program.ts";
import type { Subject } from "./subjects-common.ts";
import { envelope, filled } from "./workflow-log.ts";

export type Fed =
  | { readonly deploy: Deployed }
  | {
      readonly input: {
        readonly kind: string;
        readonly data: { inputId: string };
      };
    }
  | {
      readonly outcome: { readonly intentId: string; readonly result: unknown };
    };

export interface Deployed {
  readonly program: Program;
  readonly hash: string;
  readonly modules?: readonly "payments"[];
  readonly directors?: readonly string[];
}

export interface RunGiven {
  readonly program: Program;
  readonly modules?: readonly "payments"[];
  // The directors the function's code holds, where it holds a list.
  readonly directors?: readonly string[];
  readonly clock: string;
  readonly payload: unknown;
  // What the log holds before the first of `feed`, in place of a start.
  readonly log?: readonly object[];
  readonly feed: readonly Fed[];
}

function recorded(command: Command): object {
  switch (command.type) {
    case "append":
      return command.event;
    case "module": {
      const { kind, data, intentId, key } = command;
      if (!kind.startsWith("intent.")) return { kind, data: { data } };
      return { kind, data: { intentId, input: data, ...(key ? { key } : {}) } };
    }
    case "issue": {
      const { port, op, input, intentId } = command;
      return { kind: `intent.${port}.${op}`, data: { intentId, input } };
    }
    case "complete":
      return { kind: "run.completed", data: { output: command.output } };
    case "fail":
      return { kind: "run.failed", data: { error: command.error } };
  }
}

const isIntent = (event: object): boolean =>
  (event as { kind: string }).kind.startsWith("intent.");

const REF = "durable-row";

// A store may hand out its own frozen events, so an engine is given such.
function frozen<T>(value: T): T {
  if (typeof value !== "object" || value === null) return value;
  for (const held of Object.values(value)) frozen(held);
  return Object.freeze(value);
}

// A run of a row's program driven as an executor drives it. A `deploy`
// changes the program under it, and the next cause records the change.
export class Run {
  readonly log: Event[] = [];
  private director: Director;

  // `fn` is run in place of the row's program, for what no program can say.
  constructor(
    private readonly given: RunGiven,
    fn: DurableFunction = programmed(given.program),
  ) {
    this.director = this.directed("h1", fn);
  }

  // The code a deployment brings: what it does not say of its own is as the
  // row gave it.
  private directed(
    hash: string,
    fn: DurableFunction,
    own: Partial<Deployed> = {},
  ): Director {
    const { modules = [], directors } = { ...this.given, ...own };
    const held = directors?.map((ref) => ({ ref, hash, decide: () => [] }));
    return durableDirector(REF, hash, fn, {
      modules: modules.map((name) => MODULES[name]),
      ...(held ? { directors: held } : {}),
    });
  }

  // Folded with every module there is: one no longer declared has events in
  // the log all the same.
  state(): ReturnType<ReturnType<typeof moduleFold>["fold"]> {
    return moduleFold([durable, MODULES.payments]).fold(this.log);
  }

  private event(draft: object): Event {
    const { clock } = this.given;
    const held = { ...envelope(clock, this.log.length + 1), ...draft };
    const parsed = parseEvent(held);
    if (!parsed.ok) throw new Error(parsed.issues.join("; "));
    return frozen(parsed.value);
  }

  private append(draft: object): Event {
    const event = this.event(draft);
    const legal = validateTransition(this.state(), event);
    if (!legal.ok) throw new Error(`${event.kind}: ${legal.error.message}`);
    this.log.push(event);
    return event;
  }

  private resolve(causationId: string): void {
    const { hash: directorHash, modules = [] } = this.director;
    if (this.state().status.directorHash === directorHash) return;
    const declared = modules.map(({ name, version }) => ({ name, version }));
    const data = { directorRef: REF, directorHash, modules: declared };
    this.append({ kind: "director.resolved", data, causationId });
  }

  private decide(cause: Cause, causationId: string): void {
    if (this.state().status.status !== "running") return;
    this.resolve(causationId);
    const state = this.state();
    for (const command of this.director.decide(state, cause)) {
      const event = recorded(command);
      // An intent is no answer to an event, so it names none.
      this.append(isIntent(event) ? event : { ...event, causationId });
    }
    const isCancel =
      cause.type === "input" && cause.event.kind === "input.cancel";
    if (isCancel) {
      this.append({ kind: "run.cancelled", data: {}, causationId });
    }
  }

  start(): void {
    if (this.given.log !== undefined) {
      this.log.push(...frozen(filled(this.given.clock, this.given.log)));
      return;
    }
    const trigger = { type: "manual", payload: this.given.payload };
    const data = { directorRef: REF, trigger };
    const begun = this.append({ kind: "run.started", data });
    this.decide({ type: "started", at: begun.at }, begun.id);
  }

  feed(fed: Fed): void {
    if ("deploy" in fed) {
      const { hash, program } = fed.deploy;
      this.director = this.directed(hash, programmed(program), fed.deploy);
      return;
    }
    if ("input" in fed) {
      // An input the log holds is not taken again (exec.input.once).
      if (this.state().inputIds.has(fed.input.data.inputId)) return;
      const { kind, data } = fed.input;
      const legal = validateTransition(this.state(), this.event(fed.input));
      if (!legal.ok) {
        // An executor records in its place an input the run cannot take, and
        // decides nothing on it (input.refused.in-place).
        const { rule, message } = legal.error;
        const code = "invalid-transition";
        const refused = { inputId: data.inputId, kind, code, rule, message };
        this.append({ kind: "input.refused", data: refused });
        return;
      }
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

  // What a row's answer is: what the log holds past its start, or past the
  // log the row gave, and what a reader says of the whole.
  answer(): { log: object[]; read: ReturnType<typeof reading> } {
    const log = this.log
      .slice(this.given.log?.length ?? 2)
      .map(({ kind, data, causationId }) => {
        const event = { kind, data: plain(data) };
        return causationId === undefined
          ? event
          : Object.assign(event, { causationId });
      });
    return { log, read: reading(this.state(), this.log) };
  }
}

// An inline value is compared as a value, not as text: no language's order
// of keys is another's.
function plain(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((one) => plain(one));
  if (typeof value !== "object" || value === null) return value;
  const { ref } = value as { ref?: unknown };
  if (typeof ref === "string" && ref.startsWith("json:")) {
    return { json: JSON.parse(ref.slice("json:".length)) as unknown };
  }
  const entries = Object.entries(value);
  return Object.fromEntries(entries.map(([k, v]) => [k, plain(v)]));
}

function run(given: RunGiven): object {
  const driven = new Run(given);
  driven.start();
  for (const fed of given.feed) driven.feed(fed);
  return driven.answer();
}

// What a reader without the function reads of a log.
function read(given: { clock: string; log: readonly object[] }): object {
  const log = filled(given.clock, given.log);
  return reading(moduleFold([durable]).fold(log), log);
}

export const DURABLE_SUBJECTS: Readonly<Record<string, Subject>> = {
  "durable.run": run as Subject,
  "durable.read": read as Subject,
  "durable.step-name": ((given: { name: string }) => ({
    id: stepName(given.name),
  })) as Subject,
};
