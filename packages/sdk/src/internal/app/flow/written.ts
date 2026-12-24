import { StepFailed, type Flow as Engine } from "../../durable.ts";
import { asFailure, Failed } from "../failed.ts";
import { finished, through } from "./finish.ts";
import { Flow } from "./flow.ts";
import { Made, type Flowing } from "./made.ts";
import { Mail } from "./mail.ts";
import type { Mistake } from "./mistake.ts";

// What a run of the function ends with is in the engine's words: a mistake of its author's before all else.
function thrown(error: unknown, made: Made): unknown {
  try {
    made.rethrow();
  } catch (mistake) {
    const { code, message } = mistake as Mistake;
    return new StepFailed({ code, message });
  }
  return error instanceof Failed ? new StepFailed(asFailure(error)) : error;
}

/** A workflow's function, and what its input and its output are held against. */
export interface Written {
  readonly fit: (v: unknown) => unknown;
  readonly give: (v: unknown) => unknown;
  readonly run: (flow: Flow, input: unknown) => Flowing<unknown>;
}
type Runs = (engine: Engine, input: unknown) => Flowing<unknown>;

/** The function as the engine runs it: it is given a flow, and its author's mistakes are found. */
export function functionOf(
  name: string,
  uses: ReadonlySet<unknown>,
  { fit, give, run }: Written,
): Runs {
  return function* written(engine: Engine, input: unknown): Flowing<unknown> {
    const made = new Made();
    const mail = new Mail();
    const flow = new Flow({ engine, made, mail, of: name, uses });
    try {
      const gave = yield* through(run(flow, fit(input)), mail, made);
      return give(finished(gave, made));
    } catch (error) {
      throw thrown(error, made);
    }
  };
}
