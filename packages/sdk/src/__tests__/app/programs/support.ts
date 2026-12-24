import {
  agent,
  anthropic,
  fallback,
  openai,
  tool,
  type,
} from "../../../index.ts";

interface Order {
  id: string;
  item: string;
  euros: number;
}
export const shop = {
  orders: new Map<string, Order>([
    ["42", { id: "42", item: "kettle", euros: 80 }],
  ]),
  refunded: [] as string[],
};

export const lookupOrder = tool({
  name: "lookup_order",
  description: "An order's item and price.",
  input: type({ orderId: "string" }),
  // An interface, a list or nothing at all.
  run: ({ orderId }) => shop.orders.get(orderId),
});

export const refund = tool({
  name: "refund",
  description: "Refund an order, in full or in part.",
  input: type({ orderId: "string", euros: "number > 0" }),
  approve: ({ euros }) => euros > 50 && "Refunds over 50 EUR need a person.",
  run: ({ orderId, euros }) => {
    shop.refunded.push(`${orderId}:${euros}`);
    return { refunded: euros };
  },
});

export const support = agent({
  name: "support",
  model: fallback(anthropic("claude-sonnet-5-5"), openai("gpt-5.6-sol")),
  instructions: "You help customers of a kitchen shop with their orders.",
  tools: [lookupOrder, refund],
  output: type({ message: "string", topic: "'order' | 'refund' | 'other'" }),
  conversation: true,
  limits: { turnsPerReply: 6, tokensPerRun: 100_000 },
});
