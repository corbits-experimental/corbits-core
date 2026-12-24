import {
  defineModule,
  OutboundMessage,
  SendReceipt,
  type Cause,
  type ContentBlock,
  type GateAnswer,
  type IntentEvent,
  type ToolCall,
  type Turn,
} from "@corbits-experimental/core-protocol";
import { defineAgent } from "../internal/lower.ts";
import { at, Log } from "./log.ts";

export const tools = [
  { name: "wordCount", description: "Count words", inputSchema: {} },
];
export const source = { sourceId: "test", model: "m" };
export const usage = {
  input: 10,
  output: 5,
  cacheRead: 0,
  cacheWrite: 0,
  thinking: 0,
};
export const agent = defineAgent({
  id: "editor",
  systemPrompt: "Be brief.",
  tools,
  source,
  retry: { attempts: 2, backoffMs: 100 },
  maxTurns: 3,
});

// A module with one op, which an agent offers as a tool (`asTool`).
export const mailer = defineModule({
  name: "mailer",
  ops: { send: { input: OutboundMessage, output: SendReceipt } },
});

export const ts = (seq: number): number => Date.parse(at(seq));
export const user = (text: string, seq: number): Turn => ({
  role: "user",
  content: [{ type: "text", text }],
  at: at(seq),
});
// An inference request with nothing to send.
export const empty = { source, turns: [], tools: [] };
function toolCallBlock(call: ToolCall): ContentBlock {
  return {
    type: "tool_call",
    id: call.id,
    name: call.name,
    arguments: call.arguments,
  };
}

export const assistant = (...calls: ToolCall[]): Turn => ({
  role: "assistant",
  content: [
    { type: "text", text: "Counting." },
    ...calls.map((call) => toolCallBlock(call)),
  ],
  at: "1970-01-01T00:00:00.000Z",
});
export const reply: Turn = {
  role: "assistant",
  content: [{ type: "text", text: "Done." }],
  at: "1970-01-01T00:00:00.000Z",
};
// started (1), resolved (2), the user turn (3) and the first inference
// intent (4).
export function begun(): { log: Log; first: IntentEvent } {
  const log = new Log().started("Shorten this");
  log.decision({
    kind: "turn.appended",
    data: { turn: user("Shorten this", 1) },
  });
  const first = log.intent(
    "inference",
    "complete",
    { source, turns: [user("Shorten this", 1)], tools, options: {} },
    "infer-2",
  );
  return { log, first };
}

export function answerGate(log: Log, gateId: string, given: GateAnswer): Cause {
  return log.cause({
    kind: "input.answer",
    data: { inputId: `in-${gateId}`, gateId, answer: given },
  });
}
