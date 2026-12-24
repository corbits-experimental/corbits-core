// What a log is made of: ids, shapes, events, ports, projections and
// the transition rules.

export {
  BlobDescriptor,
  BlobEntry,
  BlobName,
  MediaType,
} from "../internal/shapes/blob.ts";
export { MAX_DEPTH, parse, type Parsed } from "../internal/shapes/parse.ts";
export {
  CredentialHandle,
  EventId,
  ExecutorId,
  GateId,
  IntentId,
  isId,
  isName,
  isPattern,
  matchName,
  matchWord,
  Name,
  nameRefusal,
  parseWord,
  patternRefusal,
  RunId,
  SidecarId,
  SignalId,
  StepId,
  TimerId,
  wordPatternRefusal,
  type NameReason,
  type NameRefusal,
  type Word,
} from "../internal/shapes/ids.ts";
export { definePayload, type Payload } from "../internal/shapes/payload.ts";
export {
  ContentBlock,
  ResultContent,
  Turn,
} from "../internal/shapes/content.ts";
export { GateAnswer } from "../internal/shapes/gate.ts";
export {
  InferenceOptions,
  InferenceSourceRef,
  SourceUsage,
  StopReason,
  TokenUsage,
  ToolCall,
  ToolDefinition,
  ToolResult,
} from "../internal/shapes/inference.ts";
export {
  Attachment,
  InboundMessage,
  OutboundMessage,
  SendReceipt,
} from "../internal/shapes/messages.ts";
export {
  Failure,
  GrantRef,
  hasLabels,
  IsoTime,
  jsonSchemaOf,
  Labels,
  SidecarSpec,
} from "../internal/shapes/misc.ts";
export {
  isPosition,
  ValuePosition,
  ValueRef,
} from "../internal/shapes/value-ref.ts";
export {
  Trigger,
  type DecisionData,
  type DecisionEvent,
  type DecisionKind,
} from "../internal/events/decisions.ts";
export {
  Envelope,
  FORMAT,
  UnsupportedFormat,
} from "../internal/events/envelope.ts";
export {
  ChildEnd,
  type ChildStatus,
  type InputData,
  type InputEvent,
  type InputKind,
} from "../internal/events/inputs.ts";
export {
  type IntentEvent,
  type IntentKind,
  type OutcomeEvent,
  type OutcomeKind,
  type PortResult,
} from "../internal/events/intents.ts";
export {
  PORT_OPS,
  type DrivenPortName,
  type OpName,
  type PortInput,
  type PortIssued,
  type PortName,
  type PortOps,
  type PortOutput,
  type RecordedOutput,
} from "../internal/events/port-ops.ts";
export {
  hydrateInput,
  redactOutcome,
  transientOf,
  type Hydration,
  type TransientStore,
} from "../internal/projections/transient.ts";
export {
  Event,
  isDecisionEvent,
  isModuleEvent,
  type AnyIntentEvent,
  NewEvent,
  NewInput,
  parseEvent,
  parseLog,
  parseNewInput,
  type DecisionDraft,
  type EventKind,
} from "../internal/events/schema.ts";
export {
  BlobHead,
  ByteRange,
  DeleteBlobsRequest,
  DeleteRunRequest,
  GetBlobRequest,
  PutBlobHead,
  PutBlobResult,
  StatBlobsRequest,
  type BlobBody,
  type Blobs,
  type ByteStream,
  type PutBlobRequest,
} from "../internal/ports/blobs.ts";
export {
  type Crypto,
  type KeyPair,
  type OpenRequest,
  type SealRequest,
  type SignRequest,
  type VerifyRequest,
} from "../internal/ports/crypto.ts";
export {
  type Access,
  type Inference,
  type Isolation,
  portContext,
  type PortContext,
  type BytesReader,
  type Secrets,
  type Tools,
  type Messaging,
} from "../internal/ports/driven.ts";
export {
  AckRequest,
  PullRequest,
  PushRequest,
  WaitingRequest,
  type Inbox,
  type PushResult,
  type Waiting,
} from "../internal/ports/inbox.ts";
export {
  EXECUTOR_OPERATIONS,
  kindOf,
  OPERATIONS,
  routeOf,
  type ExecutorOperation,
  type Operation,
  type OperationName,
} from "../internal/ports/operations.ts";
export {
  AbandonedRequest,
  type Abandoned,
  AcquireRequest,
  HolderRequest,
  ReleaseRequest,
  RenewRequest,
  type AcquireResult,
  type Holder,
  type Lease,
  type ReleaseResult,
  type RenewResult,
} from "../internal/ports/lease.ts";
export {
  AppendRequest,
  appendVerdict,
  HeadRequest,
  ListRunsRequest,
  parseAppendRequest,
  ReadRequest,
  type AppendError,
  type AppendResult,
  type ListRunsResult,
  type LogStore,
} from "../internal/ports/log-store.ts";
export { type Ports } from "../internal/ports/ports.ts";
export {
  type Cause,
  type Command,
  type Director,
  type ModuleCause,
  type ModuleCommand,
} from "../internal/modules/director.ts";
export {
  type ModuleDecisionEvent,
  type ModuleEvent,
  type ModuleInputEvent,
  type ModuleIntentEvent,
  type ModuleNewInput,
  type ModuleOutcomeEvent,
} from "../internal/events/module-events.ts";
export {
  awaitsInput,
  classifyKind,
  type EventClass,
  type KindOf,
} from "../internal/events/kinds.ts";
export { type Module } from "../internal/modules/module.ts";
export { isModuleKind, ModuleRef } from "../internal/shapes/module-names.ts";
export {
  type ChildView,
  type MessagesView,
  type SentMessage,
} from "../internal/projections/children.ts";
export {
  type ConversationEntry,
  type ToolsView,
} from "../internal/projections/conversation.ts";
export { type GateView } from "../internal/projections/gates.ts";
export { type IdSet } from "../internal/projections/id-set.ts";
export {
  type IsolationView,
  type SidecarStatus,
  type SidecarView,
} from "../internal/projections/isolation.ts";
export { runState, type RunState } from "../internal/projections/run-state.ts";
export {
  type Replaced,
  replacedHash,
  type RunStatus,
  type RunStatusView,
} from "../internal/projections/run-status.ts";
export { type SignalsView } from "../internal/projections/signals.ts";
export {
  type StepPhase,
  type StepView,
} from "../internal/projections/steps.ts";
export { type TimerView } from "../internal/projections/timers.ts";
export { type UsageView } from "../internal/projections/usage.ts";
export { VIEW_NAMES, type ViewName } from "../internal/projections/views.ts";
export {
  validateTransition,
  type TransitionResult,
} from "../internal/transition/transition.ts";
