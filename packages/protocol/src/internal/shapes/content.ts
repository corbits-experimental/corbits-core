import { type } from "arktype";
import { BlobDescriptor, MediaType } from "../ports/blobs.ts";
import { Fields, IsoTime, objectOnly } from "./misc.ts";

// Every shape here is defined by the content rules. Optional `signature` fields are
// opaque provider signatures that must be echoed back verbatim on follow-up
// turns.

// Where a block's media is: bytes in the run's blobs,
// named by their descriptor; a provider's own file; or a URL. The bytes
// never ride in an event.
const MediaSource = type.or(
  BlobDescriptor.merge({ "+": "reject", kind: "'blob'" }),
  {
    "+": "reject",
    kind: "'file-reference'",
    mediaType: MediaType,
    reference: "string",
  },
  { "+": "reject", kind: "'url'", mediaType: MediaType, url: "string" },
);

const TextBlock = type({
  "+": "reject",
  type: "'text'",
  text: "string",
  "signature?": "string",
});
const ImageBlock = type({
  "+": "reject",
  type: "'image'",
  source: MediaSource,
  "signature?": "string",
});
const AudioBlock = type({
  "+": "reject",
  type: "'audio'",
  source: MediaSource,
});
const VideoBlock = type({
  "+": "reject",
  type: "'video'",
  source: MediaSource,
});
const DocumentBlock = type({
  "+": "reject",
  type: "'document'",
  source: MediaSource,
  "title?": "string",
  "context?": "string",
});
const ThinkingBlock = type({
  "+": "reject",
  type: "'thinking'",
  thinking: "string",
  "signature?": "string",
});
const RedactedThinkingBlock = type({
  "+": "reject",
  type: "'redacted_thinking'",
  data: "string",
});
// An empty reason would be indistinguishable from a refusal whose text was
// lost, so it is rejected.
const RefusalBlock = type({
  "+": "reject",
  type: "'refusal'",
  reason: "string > 0",
});
const ToolCallBlock = type({
  "+": "reject",
  type: "'tool_call'",
  id: "string",
  name: "string",
  arguments: Fields,
  "signature?": "string",
});
const CitationBlock = type({
  "+": "reject",
  type: "'citation'",
  citedText: "string",
  source: objectOnly(
    type({
      "+": "reject",
      "title?": "string",
      "uri?": "string",
      "documentRef?": { "+": "reject", index: "number" },
    }),
  ),
  "location?": {
    "+": "reject",
    kind: "'page' | 'char' | 'content-block'",
    start: "number",
    end: "number",
  },
  "textOffset?": { "+": "reject", start: "number", end: "number" },
});
const SafetyRatingBlock = type({
  "+": "reject",
  type: "'safety_rating'",
  blockReason: "string > 0",
});
const CodeExecutionRequestBlock = type({
  "+": "reject",
  type: "'code_execution_request'",
  id: "string",
  code: "string",
  "language?": "string",
  "signature?": "string",
});
const CodeExecutionResultBlock = type({
  "+": "reject",
  type: "'code_execution_result'",
  requestId: "string",
  status: "'ok' | 'error' | 'aborted' | 'timeout'",
  "stdout?": "string",
  "stderr?": "string",
  "returnCode?": "number",
  "providerOutcome?": "string",
  "abortReason?": "string",
});
// Tool results carry user-facing media only: citations, safety ratings and
// server-side code execution annotate model output, not tool output.
const ResultBlock = type.or(
  TextBlock,
  ImageBlock,
  AudioBlock,
  VideoBlock,
  DocumentBlock,
);

const ToolResultBlock = type({
  "+": "reject",
  type: "'tool_result'",
  callId: "string",
  content: ResultBlock.array(),
  "detail?": "unknown",
  "isError?": "boolean",
});

// What a call results in, as a tool returns it or a person answers it
//: prose, the blocks a tool result turn holds (so
// media reaches the model as media), or a structured value the model reads
// as JSON text.
export const ResultContent = type.or("string", ResultBlock.array(), Fields);
export type ResultContent = typeof ResultContent.infer;

export const ContentBlock = type.or(
  TextBlock,
  ThinkingBlock,
  RedactedThinkingBlock,
  RefusalBlock,
  ImageBlock,
  AudioBlock,
  VideoBlock,
  DocumentBlock,
  CitationBlock,
  SafetyRatingBlock,
  CodeExecutionRequestBlock,
  CodeExecutionResultBlock,
  ToolCallBlock,
  ToolResultBlock,
);
export type ContentBlock = typeof ContentBlock.infer;

// `model` is set on assistant turns so a cross-provider request can decide
// which provider-specific blocks (thinking, signatures) to keep.
export const Turn = type({
  "+": "reject",
  role: "'user' | 'assistant' | 'system'",
  content: ContentBlock.array(),
  "model?": "string",
  at: IsoTime,
});
export type Turn = typeof Turn.infer;

// An image block of bytes in the run's blobs, or of `bytes(...)` a writer
// hands over.
export const imageBlock = (
  image: BlobDescriptor,
): Extract<ContentBlock, { type: "image" }> => ({
  type: "image",
  source: { kind: "blob", ...image },
});
