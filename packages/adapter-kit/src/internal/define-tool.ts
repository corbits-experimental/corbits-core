import { type, type Type } from "arktype";
import type { ToolAnswer, Tool, ToolUse } from "./handlers.ts";

type Answers<A> = (args: A, use: ToolUse) => ToolAnswer | Promise<ToolAnswer>;

interface Described {
  name: string;
  // What the model reads to choose the tool; a tool only a director calls
  // (a workflow action) needs none.
  description?: string;
}

export interface TypedToolSpec<A extends object> extends Described {
  // The arguments' type: the model's arguments are checked against it before
  // the handler runs, and the definition's `inputSchema` is its JSON Schema.
  input: Type<A>;
  handler: Answers<A>;
}

export interface SchemaToolSpec extends Described {
  // Offered to the model as it stands and not checked; an object of any
  // keys when absent.
  inputSchema?: Record<string, unknown>;
  handler: Answers<Record<string, unknown>>;
}

// The JSON Schema of an input type. A part JSON Schema cannot say (a
// narrowing predicate, a morph) is offered as its base: the check before
// the handler still applies it.
const schemaOf = (input: Type): Record<string, unknown> =>
  input.toJsonSchema({
    dialect: null,
    fallback: (ctx) => ctx.base,
  }) as Record<string, unknown>;

// One tool value, given once wherever tools are taken: an agent's or a
// workflow's `tools`, a tools port, a sidecar. With `input`, arguments
// that do not fit it are an error result naming the field, which the model
// can correct, and the handler never sees them.
export function defineTool<A extends object>(spec: TypedToolSpec<A>): Tool;
export function defineTool(spec: SchemaToolSpec): Tool;
export function defineTool(spec: TypedToolSpec<object> | SchemaToolSpec): Tool {
  const { name, description = "" } = spec;
  if (!("input" in spec)) {
    const { inputSchema = { type: "object" }, handler } = spec;
    return { name, description, inputSchema, handler };
  }
  const { input, handler } = spec;
  return {
    name,
    description,
    inputSchema: schemaOf(input),
    handler: (args, use) => {
      const checked = input(args);
      if (checked instanceof type.errors) {
        throw new TypeError(`arguments for ${name}: ${checked.summary}`);
      }
      return handler(checked, use);
    },
  };
}
