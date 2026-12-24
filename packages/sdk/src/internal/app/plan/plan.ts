import { defineWorkflow } from "../../lower.ts";
import { fitted, named, type Shape } from "../shape.ts";
import { ending, type AnyDirector } from "../typed.ts";
import type { Workflow } from "../flow/workflow.ts";
import { documented } from "./document.ts";
import type { PutOf } from "./ref.ts";
import { lowered } from "./refs.ts";
import { writing } from "./steps.ts";
import type { Plan } from "./types.ts";
import { Written } from "./written.ts";

export interface PlanSpec<In> {
  readonly name: string;
  /** What `p.input` reads: held against an input before there is a run, and no part of what is stored. */
  readonly input?: Shape<In>;
  /** Whether the document has the names of its tools beside its steps; older ones do, and it is part of the hash. */
  readonly listsTools?: boolean;
  /** Its earlier versions, for the runs that began on them. */
  readonly previous?: readonly AnyDirector[];
}
/** A workflow of steps, written in code. */
export interface Planned<In, Out> extends Workflow<In, Out> {
  /** What to store: `load` makes the same workflow of it, with the same hash. Refuses a step that holds code no document can. */
  document(): Record<string, unknown>;
}
type Gives<Out> = [Out] extends [void]
  ? Readonly<Record<string, unknown>>
  : PutOf<Out>;

/** A workflow of steps, written in code: its steps are there before it runs, to draw or to store. Experimental. */
export function plan<const Out, In = null>(
  spec: PlanSpec<In>,
  write: (p: Plan<In>) => Out,
): Planned<In, Gives<Out>> {
  const { name, input, listsTools = false, previous } = spec;
  const at = `plan ${named("plan", name)}`;
  const written = new Written(at);
  const output = write(writing<In>(written));
  written.checkWon("its output", output);
  const { steps } = written;
  const tools = [...written.tools.values()];
  const said = {
    id: name,
    steps,
    ...(output === undefined ? {} : { output: lowered(output) }),
  };
  const director = defineWorkflow({
    ...said,
    ...(listsTools ? { tools } : {}),
  });
  for (const d of director.directors ?? []) ending(at, d);
  const what = `the input of ${name}`;
  return {
    ...director,
    ...(tools.length > 0 ? { tools } : {}),
    ...(previous ? { previous } : {}),
    ...(input
      ? {
          fit: (value: unknown) =>
            void fitted(input, value, { code: "invalid-input", what }),
        }
      : {}),
    name,
    version: director.hash,
    document: () => ({
      ...said,
      steps: Object.fromEntries(
        Object.entries(steps).map(([id, step]) => [
          id,
          documented(`${at}: step ${id}`, step),
        ]),
      ),
      ...(listsTools ? { tools: tools.map((t) => t.name) } : {}),
    }),
  } as Planned<In, Gives<Out>>;
}
