// The agents tests/e2e runs end to end, one agent feature each: the
// smallest agent, a tool call round trip, routing between two inference
// sources with failover, a tool that waits for a person, and a message
// whose payload is JSON.

import {
  callTool,
  say,
  type ScriptedReply,
} from "@corbits-experimental/core-adapter-inference-scripted";
import type { Tool } from "@corbits-experimental/core-adapter-kit";
import {
  type Command,
  type GateId,
  type InboundMessage,
  type InferenceSourceRef,
  type NewInput,
  type Director,
  type RunState,
  type Turn,
} from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";
import { WORD_COUNT } from "./support.ts";

export const quickstartAgent: Director = defineAgent({
  id: "agent-quickstart",
  systemPrompt: "You are a helpful assistant. Keep replies concise.",
});

export const auditAgent: Director = defineAgent({
  id: "agent-audit-log",
  systemPrompt: "Use word_count to count words; never count by eye.",
  tools: [WORD_COUNT],
});

export function auditScript(prompt: string): ScriptedReply[] {
  return [
    callTool(WORD_COUNT.name, { text: prompt }),
    say("I counted the words with word_count."),
  ];
}

const CHEAP: InferenceSourceRef = { sourceId: "cheap" };
const SMART: InferenceSourceRef = { sourceId: "smart" };
const LONG_PROMPT = 80;

function lastUserText(turns: readonly Turn[]): string {
  const turn = turns.findLast((t) => t.role === "user");
  return (turn?.content ?? [])
    .map((block) => (block.type === "text" ? block.text : ""))
    .join(" ");
}

function tierOf(turns: readonly Turn[]): InferenceSourceRef {
  return lastUserText(turns).length < LONG_PROMPT ? CHEAP : SMART;
}

// The agent records its own source on `usage.recorded`; the routed one is
// what served the turn. A request is routed by the conversation as it
// stands when it is issued: the run's, and the turns this decide appends.
function withSource(
  state: RunState,
  commands: Command[],
  served?: InferenceSourceRef,
): Command[] {
  const turns = state.conversation.map((entry) => entry.turn);
  return commands.map((command) => {
    if (command.type === "append" && command.event.kind === "turn.appended") {
      turns.push(command.event.data.turn);
    }
    if (command.type === "issue" && command.port === "inference") {
      const input = { ...command.input, source: tierOf(turns) };
      return { ...command, input };
    }
    if (
      served &&
      command.type === "append" &&
      command.event.kind === "usage.recorded"
    ) {
      const data = { ...command.event.data, source: served };
      return { ...command, event: { ...command.event, data } };
    }
    return command;
  });
}

// Short prompts go to the cheap source and long ones to the smart one; a
// request the cheap source fails is issued again to the smart one.
function routed(agent: Director): Director {
  return {
    ref: agent.ref,
    hash: `${agent.hash}+routed`,
    decide: (state, cause) => {
      if (
        cause.type === "outcome" &&
        cause.intent.kind === "intent.inference.complete" &&
        cause.event.kind === "outcome.inference.complete"
      ) {
        const { input, intentId } = cause.intent.data;
        if (
          !cause.event.data.result.ok &&
          input.source.sourceId === CHEAP.sourceId
        ) {
          return [
            {
              type: "issue",
              port: "inference",
              op: "complete",
              input: { ...input, source: SMART },
              intentId: `failover-${intentId}`,
            },
          ];
        }
        return withSource(state, agent.decide(state, cause), input.source);
      }
      return withSource(state, agent.decide(state, cause));
    },
  };
}

export const multiProviderAgent: Director = routed(
  defineAgent({
    id: "agent-multi-provider",
    systemPrompt: "You are a helpful assistant.",
    source: CHEAP,
  }),
);

// The cheap source fails its second call, so the third prompt fails over.
export const SCRIPTS: Record<string, ScriptedReply[]> = {
  cheap: [
    say("4."),
    { message: "cheap source is down", code: "provider-error" },
  ],
  smart: [
    say("Because every decision and every answer is recorded in order."),
    say("6."),
  ],
};

const REQUEST_APPROVAL = {
  name: "request_approval",
  description:
    "Submit a sensitive action for human approval. Answers once an approver decides.",
  inputSchema: { type: "object", properties: { action: { type: "string" } } },
};

export const approvalTool: Tool = {
  ...REQUEST_APPROVAL,
  handler: (args) => ({ pending: { request: { action: args["action"] } } }),
};

export const richToolAgent: Director = defineAgent({
  id: "agent-rich-tool",
  systemPrompt: "Ask for approval with request_approval before acting.",
  tools: [REQUEST_APPROVAL],
});

export function approvalAnswer(gateId: GateId): NewInput {
  return {
    kind: "input.answer",
    data: {
      inputId: `${gateId}-decision`,
      gateId,
      answer: { content: "approved", principal: "ops@example.com" },
    },
  };
}

const offeringAgent = defineAgent({
  id: "agent-structured-payload",
  systemPrompt:
    "You receive offering.request payloads as JSON. Confirm the offering, its price and currency.",
});

// Woken by a message rather than by its trigger: it does nothing on
// `started`, and every later cause goes to the agent.
export const payloadAgent: Director = {
  ref: offeringAgent.ref,
  hash: `${offeringAgent.hash}+message-first`,
  decide: (state, cause) =>
    cause.type === "started" ? [] : offeringAgent.decide(state, cause),
};

export interface Offering {
  readonly offeringId: string;
  readonly description: string;
  readonly priceCents: number;
  readonly currency: string;
}

export const DEFAULT_OFFERING: Offering = {
  offeringId: "demo-offering-001",
  description: "Premium widget, limited release",
  priceCents: 1999,
  currency: "USD",
};

export function offeringMessage(offering: Offering): NewInput {
  const message: InboundMessage = {
    from: "merchant@example.com",
    to: ["agent@example.com"],
    payload: { type: "offering.request", body: { ...offering } },
  };
  return {
    kind: "input.message",
    data: { inputId: `offer-${offering.offeringId}`, message },
  };
}
