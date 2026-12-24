import { type } from "arktype";
import { ResultContent } from "./content.ts";
import { Fields, objectOnly, safeInteger } from "./misc.ts";

export const ToolCall = type({
  "+": "reject",
  id: "string",
  name: "string",
  arguments: Fields,
});
export type ToolCall = typeof ToolCall.infer;

// `detail` is for the application (validation, audit) and never shown to the
// model. `error` says why a result with `isError` failed, in a form a director
// can branch on; `content` stays what the model reads. `pending` says the call
// waits for an answer from outside: its `request` is what
// the person answering sees, and the answer, not this `content`, becomes the
// call's result.
export const ToolResult = type({
  "+": "reject",
  callId: "string",
  content: ResultContent,
  "detail?": "unknown",
  "isError?": "boolean",
  // What a tool says of its own failure: `retryable` and `retryAfterMs` are a
  // Failure's.
  "error?": {
    "+": "reject",
    code: "string",
    message: "string",
    "retryable?": "boolean",
    "retryAfterMs?": "0 <= number <= 86400000",
  },
  "pending?": objectOnly(type({ "+": "reject", "request?": "unknown" })),
});
export type ToolResult = typeof ToolResult.infer;

export const ToolDefinition = type({
  "+": "reject",
  name: "string",
  description: "string",
  inputSchema: Fields,
});
export type ToolDefinition = typeof ToolDefinition.infer;

// `input` is input tokens not read from cache,
// `cacheRead` and `cacheWrite` the cached ones, `output` every generated
// token thinking included, and `thinking` the thinking share of `output`
// when the provider reports it, else 0.
export const TokenUsage = type({
  "+": "reject",
  input: "number",
  output: "number",
  cacheRead: "number",
  cacheWrite: "number",
  thinking: "number",
});
export type TokenUsage = typeof TokenUsage.infer;

// Why the model stopped: it finished, hit the token limit, refused, or
// wants tools run.
export const StopReason = type("'end' | 'max-tokens' | 'refusal' | 'tool-use'");
export type StopReason = typeof StopReason.infer;

// A reference, never the source itself: credentials and endpoints live in
// the inference adapter and must not reach the log. `sourceId` names which
// configured inference adapter answers.
export const InferenceSourceRef = type({
  "+": "reject",
  sourceId: "string",
  "model?": "string",
});
export type InferenceSourceRef = typeof InferenceSourceRef.infer;

// What one source and model spent: a row of `UsageView.bySource`, and what a
// child reports of its tree when it ends.
export const SourceUsage = type({
  "+": "reject",
  sourceId: "string",
  "model?": "string",
  usage: TokenUsage,
});
export type SourceUsage = typeof SourceUsage.infer;

export const InferenceOptions = objectOnly(
  type({
    "+": "reject",
    "maxTokens?": safeInteger(1),
    "temperature?": "number >= 0",
    "thinking?": {
      "+": "reject",
      enabled: "boolean",
      "budgetTokens?": safeInteger(1),
    },
    "effort?": "'low' | 'medium' | 'high' | 'max'",
    "systemPrompt?": "string",
  }),
);
export type InferenceOptions = typeof InferenceOptions.infer;
