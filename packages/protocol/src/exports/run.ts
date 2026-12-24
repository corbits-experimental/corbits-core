// What runs a run: nodes, executors, inputs, readers and integrity.

export { PROTOCOL_VERSION } from "../internal/version.ts";
export { abortable, aborted, failed, failure } from "../internal/abort.ts";
export {
  acceptInput,
  answerInput,
  cancelInput,
  type Accepted,
} from "../internal/accept.ts";
export { applyDecision } from "../internal/apply-decision.ts";
export { imageBlock } from "../internal/shapes/content.ts";
export { filledLog, type LogReader } from "../internal/blobs/filled-log.ts";
export { heldAbsent, heldValues, notingReads } from "../internal/blobs/held.ts";
export {
  absentValues,
  fillEvents,
  MAX_EVENT_BYTES,
  spillEvents,
  SPILL_OVER_BYTES,
  tooLarge,
  type AbsentValue,
  type SpillOptions,
} from "../internal/blobs/spill.ts";
export { jcs, jcsBytes, withinBytes } from "../internal/blobs/jcs.ts";
export { BlobTooLargeError, capped } from "../internal/blobs/capped.ts";
export {
  DeleteShapeError,
  deleting,
  type Deleting,
} from "../internal/blobs/deleting.ts";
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
export { runClosed, RunClosedError } from "../internal/run-closed.ts";
export { withErasure } from "../internal/blobs/with-erasure.ts";
export { withSpill } from "../internal/blobs/with-spill.ts";
export { parentOf } from "../internal/child.ts";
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
  createClientTransportWebSocket,
  sendBytes,
  type FrameSocket,
} from "../internal/transport/websocket.ts";
export { type Clock } from "../internal/clock.ts";
export { UNSERVED_CODES, type FailureCode } from "../internal/failure-codes.ts";
export { envelopeHash, fnv1a64 } from "../internal/hash.ts";
export {
  type Executor,
  type ExecutorFactory,
  type CheckedPorts,
  type ExecutorOptions,
  type ExecutorPorts,
  type ModulePorts,
  type RunOutcome,
  type RunResult,
} from "../internal/executor.ts";
export {
  childrenToLookUp,
  nodeDuties,
  openGates,
  serveDuties,
  type DutyNode,
  type GateRef,
  type OpenGate,
} from "../internal/node.ts";
export {
  type AckDuty,
  type NodeDuties,
  type PushDuty,
} from "../internal/duty.ts";
export { followEvents } from "../internal/follow.ts";
export { Proof, Sigs } from "../internal/integrity/proof.ts";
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
export { deleteRun, eraseRun, type Removed } from "../internal/erase.ts";
export {
  executorRefusal,
  reaches,
  reachesEvery,
  spawnsOf,
  type DoorFacts,
  type DoorRefusal,
  type DoorRun,
  type ExecutorCall,
  type ExecutorCredential,
} from "../internal/door.ts";
export { eraseValues } from "../internal/erase-values.ts";
export { eraseUnnamed } from "../internal/erase-unnamed.ts";
export { EraseRequest } from "../internal/shapes/value-ref.ts";
export { forkRun, type ForkRequest } from "../internal/fork.ts";
export {
  findRun,
  startRequested,
  type Found,
  type NewRun,
} from "../internal/operate.ts";
export { pushInput, type InputNode } from "../internal/push-input.ts";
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
} from "../internal/operator.ts";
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
} from "../internal/readers.ts";
export { readState } from "../internal/read-state.ts";
export {
  isSettled,
  runReport,
  type RunReport,
  type WaitingOn,
} from "../internal/report.ts";
export {
  keptStates,
  runStates,
  type KeptStates,
  type RunStates,
} from "../internal/run-states.ts";
export { jsonRef, readRef, refValue, textRef } from "../internal/refs.ts";
export {
  directorOf,
  directorRegistry,
  pickDirector,
  reachable,
  wentOnUnder,
  type DirectorAddress,
  type DirectorId,
} from "../internal/registry.ts";
export {
  startRun,
  type StartDuty,
  type StartNode,
  type StartResult,
} from "../internal/start.ts";
export { isTerminal, TERMINAL_KINDS } from "../internal/terminal.ts";
export {
  checkCommands,
  decideSafely,
  thrownMessage,
} from "../internal/commands.ts";
export { isStaleFiring, isUnrecorded, timerInput } from "../internal/timer.ts";
export {
  settleUnserved,
  type UnservedListed,
  type UnservedLook,
} from "../internal/settle-unserved.ts";
export {
  CANCEL_SCHEDULE_TO_START_MS,
  unservedDueInMs,
  unservedVerdict,
  type UnservedEvent,
  type UnservedSeen,
  type UnservedVerdict,
} from "../internal/unserved.ts";
