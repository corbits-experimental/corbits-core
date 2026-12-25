import {
  type Cause,
  type Command,
  type Director,
  type RunState,
  type ToolDefinition,
} from "@corbits-experimental/core-protocol";
import { definitionHash } from "../definition/hash.ts";
import { definitionOf } from "../definition/written.ts";
import { checkName } from "../definition/ids.ts";

// A director whose `decide` is a function the application holds, such as a wasm
// export: the application gives its id and the tools it offers, which a decide in
// another language cannot hand over, and its hash covers all three.
export interface DirectorSpec {
  readonly id: string;
  readonly decide: (state: RunState, cause: Cause) => Command[];
  readonly tools?: readonly ToolDefinition[];
}

export function defineDirector(spec: DirectorSpec): Director {
  checkName("defineDirector: id", spec.id);
  const { id, decide, tools } = spec;
  return {
    ref: id,
    hash: definitionHash("director", {
      id,
      decide,
      tools: tools?.map((tool) => definitionOf(tool)),
    }),
    ...(tools ? { tools } : {}),
    decide,
  };
}
