// See pins-parts.ts: nothing that stands here may be touched.

import { agent, asTool, extend, tool, type } from "@corbits-experimental/core";
import { calls } from "@corbits-experimental/core/testing";
import {
  add,
  bank,
  helper,
  instructions,
  library,
  take,
  type Pinned,
} from "./pins-parts.ts";

const source = { sourceId: "pins", model: "small" };
const plain = agent({ name: "plain", instructions, model: source });
export const agents: Readonly<Record<string, Pinned>> = {
  plain: { definition: plain, input: "Hello", replies: ["Hello."] },
  "with tools and limits": {
    definition: agent({
      name: "tools",
      instructions,
      model: source,
      tools: [add, take],
      limits: { turnsPerReply: 4 },
      inference: { maxTokens: 100 },
      retry: { attempts: 2, backoffMs: 0 },
    }),
    input: "Add one to 1",
    replies: [add.calls({ n: 1 }), "2"],
  },
  "only a config": {
    definition: agent({
      name: "config",
      instructions,
      config: { tone: "calm" },
    }),
    input: "Hello",
    replies: ["Hello."],
  },
  output: {
    definition: agent({
      name: "output",
      instructions,
      output: type({ topic: "'refund' | 'other'" }),
    }),
    input: "Where is it?",
    replies: ["Hm.", { topic: "other" }],
  },
  before: {
    definition: agent({
      name: "before",
      instructions,
      before: ({ state }) =>
        state.conversation.length > 1 ? undefined : { show: "Be kind." },
    }),
    input: "Hello",
    replies: ["Hello."],
  },
  after: {
    definition: agent({
      name: "after",
      instructions,
      after: ({ state }) =>
        state.conversation.length > 2 ? undefined : { show: "Shorter." },
    }),
    input: "Hello",
    replies: ["Hello to you.", "Hello."],
  },
  show: {
    definition: agent({
      name: "show",
      instructions,
      show: () => "Somebody wrote.",
      conversation: true,
    }),
    input: "Hello",
    replies: ["Hello.", "Bye."],
    act: async (run) => {
      await run.settled();
      await run.send("Bye");
    },
  },
  "instructions as a function": {
    definition: agent({
      name: "instructions",
      instructions: ({ config }) => `Be ${config.tone}.`,
      config: { tone: "calm" },
    }),
    input: "Hello",
    replies: ["Hello."],
  },
  "a budget": {
    definition: agent({
      name: "budget",
      instructions,
      tools: [add],
      limits: { tokensPerRun: 1 },
    }),
    input: "Add one to 1",
    replies: [add.calls({ n: 1 }), "2"],
  },
  "a model as a function": {
    definition: agent({
      name: "model",
      instructions,
      model: ({ state }) => ({
        sourceId: "pins",
        model: state.conversation.length > 1 ? "large" : "small",
      }),
    }),
    input: "Hello",
    replies: ["Hello."],
  },
  "a tool that asks": {
    definition: agent({
      name: "asks",
      instructions,
      tools: [
        tool({
          name: "refund",
          input: type({ cents: "number" }),
          approve: ({ cents }) => cents > 100,
          run: ({ cents }) => ({ refunded: cents }),
        }),
      ],
    }),
    input: "Refund it",
    replies: [calls("refund", { cents: 900 }), "Done."],
    act: async (run) => (await run.gate("refund")).approve(),
  },
  "a conversation": {
    definition: agent({ name: "talks", instructions, conversation: true }),
    input: "Hello",
    replies: ["Hello.", "Bye."],
    act: async (run) => {
      await run.settled();
      await run.send("Bye");
    },
  },
  "instructions in wasm": {
    definition: agent({
      name: "wasm",
      instructions: library.fn("words"),
    }),
    input: "Hello",
    replies: ["Hello."],
  },
  "a layer": {
    definition: extend(plain, {
      id: "layer",
      ref: "layered",
      decide: ({ inner }) => inner(),
    }),
    input: "Hello",
    replies: ["Hello."],
  },
  "an agent as a tool": {
    definition: agent({ name: "asks-helper", instructions, tools: [helper] }),
    input: "Hello",
    replies: [calls("helper", { input: "Hello" }), "Hello.", "It says hello."],
  },
  "a run as a tool": {
    definition: agent({
      name: "starts",
      instructions,
      tools: [
        asTool(helper, {
          name: "start_helper",
          description: "Starts it.",
          input: type({ about: "string" }),
          wait: true,
          result: (said) => `It says: ${String(said)}`,
        }),
      ],
    }),
    input: "Hello",
    replies: [calls("start_helper", { about: "x" }), "Hello.", "Done."],
  },
  "an op as a tool": {
    definition: agent({
      name: "op",
      instructions,
      tools: [asTool(bank.ops.rate, { description: "The rate." })],
    }),
    input: "What is it?",
    replies: [calls("rate", { of: "euro" }), "4"],
  },
};
