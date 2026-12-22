import type { Type } from "arktype";
import {
  AbandonedRequest,
  AckRequest,
  AcquireRequest,
  AppendRequest,
  Attachment,
  BlobDescriptor,
  BlobEntry,
  BlobHead,
  BlobName,
  ByteRange,
  CancelRequest,
  chainContent,
  ChildEnd,
  ClaimRequest,
  ContentBlock,
  CredentialHandle,
  DeleteBlobsRequest,
  DeleteRunRequest,
  Envelope,
  EraseRequest,
  Event,
  Failure,
  GateAnswer,
  GetBlobRequest,
  GrantRef,
  HeadRequest,
  HolderRequest,
  InboundMessage,
  InferenceOptions,
  InferenceSourceRef,
  IsoTime,
  Labels,
  ListRunsRequest,
  MediaType,
  ModuleRef,
  Name,
  NewEvent,
  NewInput,
  OutboundMessage,
  parse,
  parseAppendRequest,
  parseNewInput,
  Problem,
  Proof,
  PullRequest,
  PushRequest,
  PutBlobHead,
  PutBlobResult,
  ReadRequest,
  readRun,
  redactOutcome,
  ReleaseRequest,
  RenewRequest,
  ResultContent,
  RunId,
  SendReceipt,
  SidecarSpec,
  Sigs,
  SourceUsage,
  StartRequest,
  StatBlobsRequest,
  StopReason,
  TokenUsage,
  ToolCall,
  ToolDefinition,
  ToolResult,
  Trigger,
  Turn,
  ValuePosition,
  ValueRef,
  WaitingRequest,
  type Event as LogEvent,
} from "../index.ts";

// What the parsers take of a value, beside `event.parse`: an exported wire
// shape by its name, a `NewInput`, an append, what `readRun` refuses of a
// log before it folds it, and what `redactOutcome` keeps of an output. A refusal is the code `shape`, the one the
// parse rows use for a value not of its shape; the reference's issues are
// its own words.

const SHAPES: Readonly<Record<string, Type>> = {
  AbandonedRequest,
  AckRequest,
  AcquireRequest,
  AppendRequest,
  Attachment,
  BlobDescriptor,
  BlobEntry,
  BlobHead,
  BlobName,
  ByteRange,
  CancelRequest,
  ChildEnd,
  ClaimRequest,
  ContentBlock,
  CredentialHandle,
  DeleteBlobsRequest,
  DeleteRunRequest,
  Envelope,
  EraseRequest,
  Event,
  Failure,
  GateAnswer,
  GetBlobRequest,
  GrantRef,
  HeadRequest,
  HolderRequest,
  InboundMessage,
  InferenceOptions,
  InferenceSourceRef,
  IsoTime,
  Labels,
  ListRunsRequest,
  MediaType,
  ModuleRef,
  Name,
  NewEvent,
  NewInput,
  OutboundMessage,
  Problem,
  Proof,
  PullRequest,
  PushRequest,
  PutBlobHead,
  PutBlobResult,
  ReadRequest,
  ReleaseRequest,
  RenewRequest,
  ResultContent,
  RunId,
  SendReceipt,
  SidecarSpec,
  Sigs,
  SourceUsage,
  StartRequest,
  StatBlobsRequest,
  StopReason,
  TokenUsage,
  ToolCall,
  ToolDefinition,
  ToolResult,
  Trigger,
  Turn,
  ValuePosition,
  ValueRef,
  WaitingRequest,
};

const verdict = (parsed: { ok: boolean }): unknown =>
  parsed.ok ? "accepted" : { refused: { code: "shape" } };

function shape(given: { shape: string; value: unknown }): unknown {
  const of = SHAPES[given.shape];
  if (of === undefined) throw new Error(`no shape ${given.shape}`);
  return verdict(parse(of, given.value));
}

// `readRun` of a log as written, unparsed, so a format it does not know
// reaches it: its refusal, code and message both, or `read`.
function read(given: { events: readonly unknown[] }): unknown {
  const got = readRun(given.events as readonly LogEvent[]);
  return got.ok ? "read" : { error: got.error };
}

export const PARSE_SUBJECTS: Readonly<
  Record<string, (given: never) => unknown>
> = {
  "shape.parse": shape,
  "input.parse": (given: { value: unknown }) =>
    verdict(parseNewInput(given.value)),
  "log.parse-append": (given: { value: unknown }) =>
    verdict(parseAppendRequest(given.value)),
  "run.read": read,
  "integrity.chain-content": (given: { event: NewEvent }) =>
    chainContent(given.event),
  // What of a port's output the log records.
  "port.redact": (given: { port: string; op: string; output: unknown }) =>
    redactOutcome(
      given.port as never,
      given.op as never,
      given.output as never,
    ),
};
