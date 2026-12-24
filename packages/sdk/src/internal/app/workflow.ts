import type {
  Cause,
  Command,
  Director,
  RunState,
} from "@corbits-experimental/core-protocol";
import { decide, definitionHash, durableDirector } from "../durable.ts";
import type { Flow } from "./flow/flow.ts";
import type { UsedBy } from "./flow/listed.ts";
import type { Flowing } from "./flow/made.ts";
import { functionOf, type Written } from "./flow/written.ts";
import type { Json } from "./json.ts";
import { fitted, named, read, type Shape } from "./shape.ts";
import type { Typed } from "./typed.ts";
import { partsOf, type Use } from "./uses.ts";

export interface Workflow<
  In = unknown,
  Out = unknown,
  N extends string = string,
  Before = unknown,
> extends Typed<In, Out, N, Before> {
  readonly name: N;
  readonly version: string;
}

export interface WorkflowSpec<
  In,
  Out,
  U extends readonly Use[] = readonly Use[],
  N extends string = string,
  P extends readonly Workflow[] = readonly Workflow[],
> {
  /** The name its runs are started by. */
  readonly name: N;
  /** Say another when you change what it does; runs under way go on in the one they began with, where `previous` holds it. */
  readonly version: string;
  readonly input?: Shape<In>;
  /** The shape of what it gives; every `return` is held against it. */
  readonly output?: Shape<Out>;
  /** The tools, agents, workflows and modules it uses. */
  readonly uses?: U;
  readonly previous?: P;
  readonly run: (flow: Flow<UsedBy<U>>, input: In) => Flowing<Out>;
}
type Earlier<P> = P extends readonly (infer W)[]
  ? W extends Typed<unknown, infer O, string, infer B>
    ? O | (unknown extends B ? never : B)
    : never
  : never;
/** What a workflow gives: what its `output` says, or where it has none whatever its function returns. */
type Gives<Out, R> = [Out] extends [never] ? R : NoInfer<Out>;

export function workflow<
  const N extends string,
  R,
  In = null,
  const U extends readonly Use[] = readonly [],
  Out = never,
  const P extends readonly Workflow[] = readonly [],
>(
  spec: Omit<WorkflowSpec<In, Out, U, N, P>, "run"> & {
    readonly run: (flow: Flow<UsedBy<U>>, input: In) => Flowing<Gives<Out, R>>;
  },
): Workflow<In, Json<Gives<Out, R>>, N, Earlier<P>> {
  type Gave = Json<Gives<Out, R>>;
  const { name, version, input, output, previous, run } = spec;
  named("workflow", name);
  const uses: readonly Use[] = spec.uses ?? [];
  const parts = partsOf(`workflow ${name}`, uses);
  const fit = (value: unknown): In =>
    fitted(input, value, {
      code: "invalid-input",
      what: `the input of ${name}`,
    });
  const fn = functionOf(name, new Set(uses), {
    fit,
    give: (gave) =>
      output ? read(output, gave, `the output of ${name}`) : gave,
    run: run as unknown as Written["run"],
  });
  const hash = definitionHash("function", { name, version });
  const kept = durableDirector(name, hash, fn as never, parts);
  const again = { ...parts, modules: kept.modules ?? [] };
  const self: Workflow<In, Gave, N, Earlier<P>> = {
    ...kept,
    name,
    version,
    ...(previous ? { previous } : {}),
    read: (gave) => gave as Gave,
    fit: (value) => void fit(value),
    replaying: (): Director => ({
      ...self,
      decide: (state: RunState, cause: Cause): Command[] =>
        decide(fn as never, state, cause, undefined, again),
    }),
  };
  return self;
}
