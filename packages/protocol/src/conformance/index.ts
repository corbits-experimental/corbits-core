// The port and executor conformance cases and golden logs,
// runner agnostic: nothing here imports a test runner, so any runner can bind
// the cases. `@corbits-experimental/core-protocol/conformance/bun` binds them to bun:test.

export {
  accessCases,
  blobsCases,
  blobsNodeCases,
  blobsSharedCases,
  codecCases,
  context,
  cryptoCases,
  executorCases,
  executorFor,
  inboxCases,
  inboxClockCases,
  inboxNodeCases,
  inboxSharedCases,
  inferenceCases,
  integrityCases,
  isolationCases,
  isolationReaderTool,
  leaseCases,
  leaseNodeCases,
  leaseClockCases,
  leaseSharedCases,
  listTools,
  live,
  logStoreCases,
  logStoreNodeCases,
  logStoreSharedCases,
  moduleAdapterCases,
  nodeStart,
  observeScenario,
  ok,
  replayFetch,
  runCases,
  runScenario,
  scriptedDirector,
  secretsCases,
  setup,
  specCrypto,
  toolsCases,
  transportCases,
  messagingCases,
  type AccessFixture,
  type Case,
  type CaseReport,
  type ExecutorFixture,
  type Factory,
  type Harness,
  type InboxAt,
  type InferenceFixture,
  type IsolationFixture,
  type LeaseAt,
  type ModuleFixture,
  type Replayed,
  type ReplayOptions,
  type SecretsFixture,
  type Stores,
  type ToolsFixture,
  type TransportPorts,
  type MessagingFixture,
} from "./cases/index.ts";
export { goldenLogs } from "./golden.ts";
export {
  type ScenarioAnswer,
  type ScenarioWorld,
  type WorldStep,
} from "./scenario-rows.ts";
export { match, type Matching, type Mismatch } from "./match.ts";
export {
  subjectCases,
  type SubjectCase,
  type SubjectFile,
  type SubjectJudge,
} from "./subject-cases.ts";
export {
  portAnswer,
  replayTranscript,
  respondText,
  type TranscriptFetch,
  type TranscriptWiring,
} from "./transcript.ts";
export * from "./stepped/index.ts";
export * from "./node/index.ts";
export {
  readVectors,
  vectorCases,
  type Vector,
  type VectorCase,
} from "./vectors.ts";
export {
  executorScenarios,
  type Scenario,
  type ScenarioCall,
  type ScenarioDecision,
  type ScenarioEvent,
  type ScenarioExecutor,
  type ScenarioStep,
} from "./scenarios.ts";
export { goldenExpected, goldenStates, type GoldenState } from "./states.ts";
export {
  corpusValidator,
  readManifest,
  type ManifestFile,
} from "./manifest.ts";
export { type ReportLine } from "./report.ts";
export {
  REFERENCE_SUBJECTS,
  referenceTestee,
  runRows,
  type Testee,
  type TesteeAnswer,
} from "./rows.ts";

export { scenarioMisses, worldOf } from "./scenario-rows.ts";
export { MODULES } from "./subjects-modules.ts";
