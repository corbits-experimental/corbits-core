// The whole public API of @corbits-experimental/core: agent and workflow definitions
// as protocol `Director`s. Nothing here touches a port.

export type {
  After,
  AgentContext,
  Before,
  Compactor,
  SeamContext,
  SeamDecision,
  Shown,
} from "./internal/agent/context.ts";
export { defineAgent } from "./internal/agent/define.ts";
export type { AgentSpec } from "./internal/agent/spec.ts";
export { extend, type Layer, type LayerContext } from "./internal/extend.ts";
export type { RetryPolicy } from "./internal/common.ts";
export { defineDirector, type DirectorSpec } from "./internal/director.ts";
export { defineWorkflow } from "./internal/workflow/define.ts";
export {
  loadWorkflow,
  type WorkflowRegistry,
} from "./internal/workflow/load.ts";
export { wasm, type WasmLibrary } from "./internal/wasm.ts";
export {
  asTool,
  type OpTool,
  type SpawnToolOptions,
} from "./internal/modules.ts";
export type { NamedSpawn, SpawnTool } from "./internal/agent/spawn-tool.ts";
export type { Child, NamedChild, Placed } from "./internal/workflow/address.ts";
export type { WorkflowSpec } from "./internal/workflow/definition.ts";
export {
  call,
  compute,
  loop,
  map,
  race,
  receive,
  run,
  send,
  tool,
  wait,
  type CallStep,
  type PureFunction,
  type LoopContext,
  type ReceiveStep,
  type WorkflowStep,
} from "./internal/workflow/steps.ts";
export {
  equals,
  firstOf,
  from,
  list,
  literal,
  merge,
  object,
  type Selector,
} from "./internal/workflow/selectors.ts";
