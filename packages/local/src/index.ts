// The whole public API of @corbits-experimental/core-local (README.md): runs directors in one
// process, on memory adapters unless given others.

export {
  createLocalRuntime,
  type ForkOptions,
  type LocalRuntime,
} from "./internal/runtime.ts";
export { LocalError } from "./internal/local-error.ts";
export type { LocalRuntimeOptions } from "./internal/assemble.ts";
export {
  runLocal,
  type RunLocalOptions,
  type RunLocalResult,
} from "./internal/run-local.ts";
export type { LocalPorts, PortOptions } from "./internal/ports.ts";
export { createStoresMemory, type Stores } from "./internal/stores.ts";
export { virtualTime } from "./internal/virtual-time.ts";
// What a local director needs beside the SDK: a tool, and the scripted
// model's replies.
export { defineTool, type Tool } from "@corbits-experimental/core-adapter-kit";
export {
  callTool,
  say,
} from "@corbits-experimental/core-adapter-inference-scripted";
