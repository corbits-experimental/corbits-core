// Shared, non-normative code for adapters and apps (AGENTS.md, Layering).
// Nothing here is protocol: an adapter that does not use the kit is just as
// conformant. README.md lists each module. Loading it loads no database
// driver: the postgres module is types only.
export { canonicalJson } from "./internal/canonical.ts";
export {
  defineTool,
  type SchemaToolSpec,
  type TypedToolSpec,
} from "./internal/define-tool.ts";
export {
  directorTools,
  type DirectorTools,
} from "./internal/director-tools.ts";
export { listOf, required, type Env } from "./internal/env.ts";
export { Fault, raceAbort, retryAfterMs } from "./internal/fault.ts";
export {
  errorCode,
  ifExists,
  readJson,
  runDirs,
  withLock,
  writeAtomic,
} from "./internal/files.ts";
export {
  heldTools,
  type HeldTools,
  type Tool,
  type ToolAnswer,
  type ToolHandler,
  type ToolUse,
} from "./internal/handlers.ts";
export {
  httpCaller,
  type Fetch,
  type HttpCallerOptions,
} from "./internal/http.ts";
export { nextLease, releasedExpiry, RETIRED_EXPIRY } from "./internal/lease.ts";
export { streamLines } from "./internal/lines.ts";
export {
  endsRun,
  eventsFrom,
  parsedAppend,
  runsPage,
  sequenced,
  startedLabels,
} from "./internal/log-store.ts";
export {
  bareMessageId,
  inboundInputId,
  messageInputId,
} from "./internal/message-id.ts";
export { resolveInside } from "./internal/paths.ts";
export { mediaData, type MediaData } from "./internal/media.ts";
export { listenByPolling, pollUntil } from "./internal/poll.ts";
export { migrateOnce, type Sql, type Tx } from "./internal/postgres.ts";
export {
  asObject,
  asString,
  blockMarker,
  malformed,
  parseArguments,
  providerCall,
  providerFailure,
  type InferenceDelta,
  type OnDelta,
  type ProviderStream,
} from "./internal/provider.ts";
export {
  fetchJson,
  statusFailure,
  unexpectedAnswer,
  type JsonCall,
} from "./internal/rest.ts";
export {
  createInferenceRouted,
  type InferenceRoutedOptions,
} from "./internal/routed.ts";
export {
  runSidecar,
  sidecarChildSource,
  type RunSidecarOptions,
} from "./internal/run-sidecar.ts";
export { repeat, timeoutSchedule, type Schedule } from "./internal/schedule.ts";
export {
  createSecretsFromStore,
  type SecretsFromStoreOptions,
  type StoreHandle,
  type StoredSecret,
} from "./internal/secrets.ts";
export { type SidecarProcess } from "./internal/sidecar.ts";
export { sseData } from "./internal/sse.ts";
export {
  createIsolationFromLauncher,
  type IsolationFromLauncherOptions,
} from "./internal/supervisor.ts";
export { toolNameCodec, type ToolNameCodec } from "./internal/tool-name.ts";
export {
  createToolsFromHandlers,
  type ToolsFromHandlersOptions,
} from "./internal/tools.ts";
