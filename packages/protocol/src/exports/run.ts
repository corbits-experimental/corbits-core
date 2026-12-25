// What runs a run: nodes, executors, inputs, readers and integrity.

export {
  absentValues,
  type AbsentValue,
} from "../internal/events/positions.ts";
export { PROTOCOL_VERSION } from "../internal/version.ts";
export {
  abortable,
  aborted,
  failed,
  failure,
} from "../internal/ports/abort.ts";
export {
  acceptInput,
  answerInput,
  cancelInput,
  type Accepted,
} from "../internal/transition/accept.ts";
export { applyDecision } from "../internal/modules/apply-decision.ts";
export { imageBlock } from "../internal/shapes/content.ts";
export { filledLog } from "../internal/blobs/filled-log.ts";
export { type LogReader } from "../internal/ports/log-store.ts";
export { heldAbsent, heldValues, notingReads } from "../internal/blobs/held.ts";
export {
  fillEvents,
  MAX_EVENT_BYTES,
  spillEvents,
  SPILL_OVER_BYTES,
  tooLarge,
  type SpillOptions,
} from "../internal/blobs/spill.ts";
export { jcs, jcsBytes, withinBytes } from "../internal/shapes/jcs.ts";
export { BlobTooLargeError, capped } from "../internal/blobs/capped.ts";
export {
  DeleteShapeError,
  deleting,
  type Deleting,
} from "../internal/ports/deleting.ts";
export {
  blobName,
  BlobSizeError,
  byteStream,
  createBlobsMemory,
  joinBytes,
  MAX_BLOB_BYTES,
  readAll,
  SALT_BYTES,
  servedRange,
  storedSpan,
  writeBlob,
} from "../internal/blobs/stored.ts";
export {
  bytes,
  BytesAbsent,
  bytesReader,
  hasBytes,
  listingBytes,
  putInto,
  sizeOf,
  unheldBytes,
  withBytes,
  type ByteSource,
  type PutBytes,
} from "../internal/blobs/bytes.ts";
export { runClosed, RunClosedError } from "../internal/ports/run-closed.ts";
export { withErasure } from "../internal/blobs/with-erasure.ts";
export { withSpill } from "../internal/blobs/with-spill.ts";
export {
  CodecError,
  type Codec,
  type CodecFault,
} from "../internal/codec/codec.ts";
export { cborCodec } from "../internal/codec/cbor.ts";
export { jsonCodec } from "../internal/codec/json.ts";
export {
  endpointRefusal,
  type EndpointOptions,
  type EndpointReason,
  type EndpointRefusal,
  checkedToken,
  isBearerToken,
} from "../internal/transport/endpoint.ts";
export {
  decodeFrame,
  encodeFrame,
  type Frame,
} from "../internal/transport/frames.ts";
export {
  createClientTransportHttp,
  type ClientTransportHttp,
} from "../internal/transport/http.ts";
export {
  NO_SUCH_BLOB,
  RemoteError,
  RUN_CLOSED,
} from "../internal/transport/call.ts";
export { HEAD_LENGTH, headOff, prefixed } from "../internal/transport/bytes.ts";
export { createRemotePorts } from "../internal/transport/remote.ts";
export {
  type Answer,
  type Call,
  type ClientTransport,
  type Handle,
  type Presented,
  type RemotePorts,
  type RemotePortsOptions,
  type ServerTransport,
  type TransportOptions,
} from "../internal/transport/transport.ts";
export {
  sendBytes,
  type FrameSocket,
} from "../internal/transport/send-bytes.ts";
export { createClientTransportWebSocket } from "../internal/transport/websocket.ts";
export { type Clock } from "../internal/clock.ts";
export {
  UNSERVED_CODES,
  type FailureCode,
} from "../internal/shapes/failure-codes.ts";
export { envelopeHash, fnv1a64 } from "../internal/shapes/hash.ts";
export {
  type Executor,
  type ExecutorFactory,
  type CheckedPorts,
  type ExecutorOptions,
  type ExecutorPorts,
  type ModulePorts,
  type RunOutcome,
  type RunResult,
} from "../internal/node/executor.ts";
export {
  childrenToLookUp,
  nodeDuties,
  openGates,
  serveDuties,
  type DutyNode,
  type GateRef,
  type OpenGate,
} from "../internal/node/node.ts";
export {
  type AckDuty,
  type NodeDuties,
  type PushDuty,
} from "../internal/node/duty.ts";
export { followEvents } from "../internal/node/follow.ts";
export { Proof, Sigs } from "../internal/shapes/proof.ts";
export {
  chainContent,
  type ChainContent,
  type IntegrityReport,
  type IntegrityScheme,
} from "../internal/integrity/scheme.ts";
export {
  withIntegrity,
  type IntegrityOptions,
} from "../internal/integrity/store.ts";
export {
  verifyLog,
  type LogVerdict,
  type VerifyLogOptions,
} from "../internal/integrity/verify.ts";
export {
  deleteRun,
  eraseRun,
  type Removed,
  eraseUnnamed,
} from "../internal/node/erase.ts";
export { type DoorRefusal } from "../internal/node/door-refusal.ts";
export {
  executorRefusal,
  reaches,
  reachesEvery,
  spawnsOf,
  type DoorFacts,
  type DoorRun,
  type ExecutorCall,
  type ExecutorCredential,
} from "../internal/node/door.ts";
export { eraseValues } from "../internal/node/erase-values.ts";
export { EraseRequest } from "../internal/shapes/value-ref.ts";
export { forkRun, type ForkRequest } from "../internal/node/fork.ts";
export {
  findRun,
  startRequested,
  type Found,
  type NewRun,
} from "../internal/node/operate.ts";
export { pushInput, type InputNode } from "../internal/node/push-input.ts";
export {
  CancelRequest,
  ClaimRequest,
  type Claimed,
  type ExecutorIdentity,
  failureOf,
  Problem,
  problemOf,
  StartRequest,
  startRequest,
  triggerOf,
  type RunInput,
  type RunRow,
  type RunsPage,
  type ServedDirectors,
  type ServedExecutor,
  type ClaimRefusal,
  type ServedState,
  type Started,
  type StartOptions,
} from "../internal/node/operator.ts";
export {
  answers,
  lastReply,
  ofKind,
  spawnOrder,
  textOf,
  toolResults,
  totalUsage,
  treeUsage,
  type AnsweredGate,
  type ToolResultView,
  parentOf,
} from "../internal/projections/readers.ts";
export { readState } from "../internal/node/read-state.ts";
export {
  isSettled,
  runReport,
  type RunReport,
  type WaitingOn,
} from "../internal/node/report.ts";
export {
  keptStates,
  runStates,
  type KeptStates,
  type RunStates,
} from "../internal/node/run-states.ts";
export {
  jsonRef,
  readRef,
  refValue,
  textRef,
} from "../internal/shapes/refs.ts";
export {
  directorOf,
  directorRegistry,
  pickDirector,
  reachable,
  wentOnUnder,
  type DirectorAddress,
  type DirectorId,
} from "../internal/node/registry.ts";
export {
  startRun,
  type StartDuty,
  type StartNode,
  type StartResult,
} from "../internal/node/start.ts";
export {
  isTerminal,
  TERMINAL_KINDS,
} from "../internal/projections/terminal.ts";
export {
  checkCommands,
  decideSafely,
  thrownMessage,
} from "../internal/modules/commands.ts";
export {
  isStaleFiring,
  isUnrecorded,
  timerInput,
} from "../internal/transition/timer.ts";
export {
  settleUnserved,
  type UnservedListed,
  type UnservedLook,
} from "../internal/node/settle-unserved.ts";
export {
  CANCEL_SCHEDULE_TO_START_MS,
  unservedDueInMs,
  unservedVerdict,
  type UnservedEvent,
  type UnservedSeen,
  type UnservedVerdict,
} from "../internal/node/unserved.ts";
