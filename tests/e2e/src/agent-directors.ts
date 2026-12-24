// The agents tests/e2e runs end to end, one agent feature each: the
// smallest agent, a tool call round trip, a choice between two models with
// failover, a tool that waits for a person, and a message whose payload is
// JSON.

import {
  agent,
  extend,
  fallback,
  Failed,
  pending,
  textOf,
  tool,
  type,
  type Agent,
  type Model,
  type RunState,
} from "@corbits-experimental/core";
import { scripted, type ModelReply } from "@corbits-experimental/core/testing";
import type {
  GateId,
  InboundMessage,
  NewInput,
} from "@corbits-experimental/core-protocol";
import { wordCount } from "./support.ts";

export const quickstartAgent: Agent<string, false> = agent({
  name: "agent-quickstart",
  instructions: "You are a helpful assistant. Keep replies concise.",
});

export const auditAgent: Agent<string, false> = agent({
  name: "agent-audit-log",
  instructions: "Use word_count to count words; never count by eye.",
  tools: [wordCount],
});

export const auditReplies = (prompt: string): ModelReply[] => [
  wordCount.calls({ text: prompt }),
  "I counted the words with word_count.",
];

// A model of its own source, whose script is read on from run to run.
function played(sourceId: string, replies: readonly ModelReply[]): Model {
  const port = scripted(replies)(() => {});
  return { source: { sourceId }, open: () => port };
}

const LONG_PROMPT = 80;

function lastUserText({ conversation }: RunState): string {
  const entry = conversation.findLast(({ turn }) => turn.role === "user");
  return entry === undefined ? "" : textOf(entry.turn);
}

// Short prompts go to the cheap model and long ones to the smart one; a
// request the cheap one fails is made again to the smart one. The cheap one
// fails its second call, so the third prompt fails over.
export function multiProviderAgent(): Agent<string, false> {
  const cheap = played("cheap", [
    "4.",
    new Failed({ message: "cheap source is down", code: "provider-error" }),
  ]);
  const smart = played("smart", [
    "Because every decision and every answer is recorded in order.",
    "6.",
  ]);
  const either = fallback(cheap, smart);
  return agent({
    name: "agent-multi-provider",
    instructions: "You are a helpful assistant.",
    model: ({ state }) =>
      lastUserText(state).length < LONG_PROMPT ? either : smart,
  });
}

export const requestApproval = tool({
  name: "request_approval",
  description:
    "Submit a sensitive action for human approval. Answers once an approver decides.",
  input: type({ action: "string" }),
  run: ({ action }) => pending<string>({ action }),
});

export const richToolAgent: Agent<string, false> = agent({
  name: "agent-rich-tool",
  instructions: "Ask for approval with request_approval before acting.",
  tools: [requestApproval],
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

// Woken by a message rather than by its trigger: it does nothing on
// `started`, and every later cause goes to the agent.
export const payloadAgent: Agent<string, false> = extend(
  agent({
    name: "agent-structured-payload",
    instructions:
      "You receive offering.request payloads as JSON. Confirm the offering, its price and currency.",
  }),
  {
    id: "message_first",
    decide: (ctx) => (ctx.cause.type === "started" ? [] : ctx.inner()),
  },
);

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
