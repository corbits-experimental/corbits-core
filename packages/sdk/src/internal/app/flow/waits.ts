import type { Flow as Engine, Step as EngineStep } from "../../durable.ts";
import type { InputHandle } from "@corbits-experimental/core-protocol";
import { Failed, isFailed } from "../failed.ts";
import { json, ms, type Duration } from "../json.ts";
import { pure, read, type Shape } from "../shape.ts";
import { unwrapped } from "../wrapped.ts";
import type { Flowing, Made } from "./made.ts";
import type { Mail } from "./mail.ts";
import { lowered, type StepOptions } from "./options.ts";
import { Step } from "./step.ts";

/** What a flow is made of, for one run of the function. */
export interface Parts {
  readonly engine: Engine;
  readonly made: Made;
  /** The workflow's name, for what it is told. */
  readonly of: string;
  readonly uses: ReadonlySet<unknown>;
  readonly mail: Mail;
}
interface Asking {
  readonly timeout?: Duration;
}
const limitOf = ({ timeout }: Asking): object =>
  timeout ? { timeoutMs: ms(timeout) } : {};

const approved = (name: string, said: unknown): { principal?: string } => {
  const { decision, ...rest } = said as {
    decision: string;
    reason?: string;
    principal?: string;
  };
  if (decision === "approved") return rest;
  throw new Failed({
    code: "denied",
    message: rest.reason ?? `${name} was denied`,
  });
};

type Asked = EngineStep<{ readonly content?: unknown }>;
// Whoever answers may be anywhere, so an answer is held against its shape here, and asked for again where it does not fit.
function* answeredWell(
  first: Asked,
  ask: (reason: string) => Asked,
  output: Shape | undefined,
): Flowing<unknown> {
  for (let one = first; ;) {
    const { content } = yield* one;
    const given = unwrapped(content);
    if (!output) return given;
    try {
      return read(output, given, "the answer does not fit");
    } catch (error) {
      if (!isFailed(error, "invalid-output")) throw error;
      one = ask(error.message);
    }
  }
}

/** What a workflow waits for: a person, a message, an input, time. */
export class Waits {
  protected readonly parts: Parts;

  constructor(parts: Parts) {
    this.parts = parts;
  }

  get runId(): string {
    return this.parts.engine.runId;
  }

  /** Asks a person to approve; a refusal fails with the code `denied`. */
  approve(
    name: string,
    request?: unknown,
    options: Asking = {},
  ): Step<{ principal?: string; reason?: string }> {
    const what = { gate: { type: "approval", request: json(request) } };
    const raw = this.parts.engine.step(name, what as never, limitOf(options));
    return new Step(this.parts.made, name, raw, (v) => approved(name, v));
  }

  /** Asks a person a question and gives the answer: any JSON, or with `output` one of that shape. One that does not fit `output` is asked for again, and the new gate's `reason` says what was wrong. */
  ask(name: string, request?: unknown, options?: Asking): Step<unknown>;
  ask<R>(
    name: string,
    request: unknown,
    options: Asking & { readonly output: Shape<R> },
  ): Step<R>;
  ask(
    name: string,
    request?: unknown,
    { output, ...options }: Asking & { readonly output?: Shape } = {},
  ): Step<unknown> {
    const { engine, made } = this.parts;
    const ask = (reason?: string): Asked =>
      engine.step(
        name,
        {
          gate: {
            type: "answer",
            request: json(request),
            ...(reason === undefined ? {} : { reason }),
          },
        } as never,
        limitOf(options),
      );
    const first = ask();
    return new Step(made, name, {
      [Symbol.iterator]: () => answeredWell(first, ask, output),
    });
  }

  /** The next message to the run, one that came early too. */
  message(options: StepOptions = {}): Step<string> {
    const { made, engine } = this.parts;
    const o = lowered(made, options).options;
    return new Step(
      made,
      "message",
      engine.step("message", { message: {} } as never, o),
    );
  }

  /** The next input of a module's kind, or the next that `where` takes; one it does not take stays for whoever waits for it. */
  receive<T>(
    input: InputHandle<T>,
    options: StepOptions & { readonly where?: (data: T) => boolean } = {},
  ): Step<T> {
    const { made, engine, mail, of } = this.parts;
    const { where = () => true, timeout, name = input.name } = options;
    pure(`workflow ${of}: where`, where);
    const { kind } = input;
    const limit = timeout
      ? engine.step(`${name}-timeout`, { sleep: { ms: ms(timeout) } } as never)
      : undefined;
    const late = (): Failed =>
      new Failed({
        code: "timeout",
        message: `no ${name} came within ${timeout ?? "its time"}`,
      });
    const wanted = {
      ask: () => engine.step<unknown>(name, { input: { kind } } as never),
      isMine: where as (v: unknown) => boolean,
      limit,
      late,
    };
    return new Step(made, name, {
      [Symbol.iterator]: () => mail.take(kind, wanted),
    });
  }

  /** Waits so long, or until a time. */
  sleep(due: Duration | Date): Step<null> {
    if (due instanceof Date && Number.isNaN(due.getTime())) {
      throw new TypeError(
        "flow.sleep: this Date is none: what it was made from is not a time",
      );
    }
    const what =
      due instanceof Date
        ? { until: { at: due.toISOString() } }
        : { sleep: { ms: ms(due) } };
    const raw = this.parts.engine.step("sleep", what as never);
    return new Step(this.parts.made, "sleep", raw);
  }

  /** The time, the same whenever the workflow is replayed. */
  now(): Step<string> {
    return new Step(this.parts.made, "now", this.parts.engine.now());
  }
}
