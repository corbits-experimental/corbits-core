import type {
  After,
  AgentSpec as Lower,
  Before,
  SeamContext,
} from "../../lower.ts";
import type { ToolDefinition } from "@corbits-experimental/core-protocol";
import type { ModelRef } from "../model.ts";
import type { Shape } from "../shape.ts";
import type { AnyDirector, Typed } from "../typed.ts";

type Says = string | object;
export interface Agent<
  Out = unknown,
  Open extends boolean = boolean,
  N extends string = string,
> extends Typed<Says, Out, N> {
  readonly name: N;
  readonly open: Open;
  readonly description: string | undefined;
}
export type AgentTool = ToolDefinition | AnyDirector;

// What an agent takes today and the new form has no words of its own for: passed on as it is.
export type AsToday<C> = Pick<
  Lower<C>,
  | "inference"
  | "retry"
  | "compactAtTokens"
  | "compactor"
  | "isolation"
  | "modules"
  | "show"
  | "gateTimeoutMs"
>;
export interface AgentSpec<
  Out,
  Open extends boolean,
  C,
  N extends string = string,
> extends AsToday<C> {
  /** The name its runs are started by. */
  readonly name: N;
  /** What another model reads to choose it, where it is one of that agent's `tools`. */
  readonly description?: string;
  /** What it asks: a model, or `{ sourceId, model }` where the runtime's own `inference` answers. A function chooses it anew before each request, from the run and its labels; no run meets another's key. */
  readonly model?: ModelRef | ((ctx: SeamContext<C>) => ModelRef);
  readonly instructions: string | ((ctx: SeamContext<C>) => string);
  /** All it may use: tools, and other agents and workflows. A module's op goes in as `asTool(op)`. `"port"`: whatever the runtime's tools port lists as the run starts. */
  readonly tools?: readonly AgentTool[] | "port";
  /** The shape of its answer: the model is told it, and asked again where a reply does not fit. */
  readonly output?: Shape<Out>;
  /** Stays open for the next message; `runtime.chat` takes only an agent that does. */
  readonly conversation?: Open;
  readonly limits?: {
    readonly turnsPerReply?: number;
    readonly tokensPerRun?: number;
  };
  readonly config?: C;
  /** Its earlier versions, for the runs that began on them. */
  readonly previous?: readonly Agent[];
  readonly before?: (ctx: SeamContext<C>) => Before | undefined;
  readonly after?: (ctx: SeamContext<C>) => After | undefined;
}
