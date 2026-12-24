import type { ToolUse } from "@corbits-experimental/core-adapter-kit";
import type { ToolDefinition } from "@corbits-experimental/core-protocol";
import { answerOf, failedOf, type Answer } from "./answer.ts";
import { asking, checkAsked, type Approve } from "./approve.ts";
import type { Content } from "./content.ts";
import type { Json } from "./json.ts";
import { callsOf, type ModelCalls } from "./model-calls.ts";
import type { Pending } from "./pending.ts";
import {
  fitted,
  isShape,
  read,
  schemaOf,
  shown,
  type ObjectSchema,
  type Shape,
} from "./shape.ts";
import { unwrapped } from "./wrapped.ts";

export interface Tool<
  N extends string = string,
  In = unknown,
  Out = unknown,
> extends ToolDefinition {
  readonly name: N;
  readonly idempotent: boolean;
  readonly asks: ReturnType<typeof asking>;
  /** As it was given: part of the hash of an agent that has the tool. */
  readonly approve?: Approve<never>;
  readonly handler: (
    args: Record<string, unknown>,
    use: ToolUse,
  ) => Promise<Answer>;
  /** What a call gave, read back from the log. */
  read(content: unknown): Out;
  /** For a test: the model's reply that calls this tool. */
  calls(
    ...input: Record<never, never> extends In ? [input?: In] : [input: In]
  ): ModelCalls;
  readonly "~types"?: { readonly in: In; readonly out: Out };
}

export interface ToolSpec<N extends string, In, Out> {
  /** The name the model and the log know it by. */
  readonly name: N;
  /** What the model reads to choose it. */
  readonly description?: string;
  /** A shape, which every call is held against; or a JSON Schema, which is only shown to the model: `run` then gets whatever it gave. */
  readonly input?: Shape<In> | ObjectSchema;
  /** Checked where a workflow reads it. Without it the answer's own type stands. */
  readonly output?: Shape<Out>;
  /** Doing it twice does no harm: a call a crash cut off is made again. */
  readonly idempotent?: boolean;
  /** Ask a person before a model's call of it runs. */
  readonly approve?: Approve<In>;
  /** Any JSON; `throw new Failed(..)` to fail with a code, `pending(..)` to be answered later, `content([..])` to show the model a picture. */
  readonly run: (
    input: In,
    use: ToolUse,
  ) => Out | Pending<Out> | Content | Promise<Out | Pending<Out> | Content>;
}

export function tool<const N extends string, Out, In = Record<string, unknown>>(
  spec: ToolSpec<N, In, Out>,
): Tool<N, In, Json<Out>> {
  const { name, description = "", input, output, run } = spec;
  const shape = input && isShape(input) ? input : undefined;
  const fit = (args: unknown): In =>
    fitted(shape, args, {
      code: "invalid-arguments",
      what: `arguments for ${name}`,
    });
  const asks = asking(name, spec.approve, fit);
  return {
    name,
    description,
    idempotent: spec.idempotent ?? false,
    inputSchema: shape
      ? schemaOf(shape)
      : shown(name, input as ObjectSchema | undefined),
    asks,
    ...(spec.approve === undefined ? {} : { approve: spec.approve }),
    handler: async (args, use) => {
      try {
        await checkAsked(asks, name, use);
        return answerOf(name, await run(fit(args), use), output !== undefined);
      } catch (error) {
        return failedOf(error);
      }
    },
    read: (gave) => {
      const value = unwrapped(gave);
      return (
        output ? read(output, value, `the output of ${name}`) : value
      ) as Json<Out>;
    },
    calls: (given?: unknown) => callsOf(name, (given ?? {}) as object),
  };
}
