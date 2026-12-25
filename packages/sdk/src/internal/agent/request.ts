import type {
  DecisionDraft,
  InferenceSourceRef,
  IntentEvent,
  RecordedOutput,
  ToolDefinition,
  Turn,
} from "@corbits-experimental/core-protocol";
import type { Draft } from "../decision/draft.ts";
import { contextOf, type OfContext } from "./context.ts";
import type { Agent } from "./spec.ts";

// A source, system prompt or inference options given as a function is
// asked on every request that sends it, a retry's included. A summary asks a
// function `inference` too, but sends its own system prompt, and asks a
// function `source` only when `compactor.source` is not set.
function asked<R extends string | object>(
  value: R | OfContext<unknown, R>,
  agent: Agent,
  d: Draft,
): R {
  return typeof value === "function" ? value(contextOf(agent, d)) : value;
}

// The agent's source and options go with every request, a summary's too.
// `conversation` is how much of the run's conversation the request sends
// before its `turns`.
export function request(
  agent: Agent,
  d: Draft,
  id: string,
  ask: {
    conversation: number;
    turns?: Turn[];
    tools: readonly ToolDefinition[];
    systemPrompt?: string;
    source?: InferenceSourceRef;
  },
): void {
  const {
    tools,
    systemPrompt = asked(agent.systemPrompt, agent, d),
    source = asked(agent.source, agent, d),
    ...sent
  } = ask;
  const options = { ...asked(agent.inference, agent, d), systemPrompt };
  const input = { source, ...sent, tools: [...tools], options };
  d.issue("inference", "complete", input, id);
}

export function usageOf(
  intent: IntentEvent<"inference", "complete">,
  output: RecordedOutput<"inference", "complete">,
): DecisionDraft {
  return {
    kind: "usage.recorded",
    // The model that served the call when the port says, else the one asked.
    data: {
      usage: output.usage,
      source: output.served ?? intent.data.input.source,
    },
  };
}
