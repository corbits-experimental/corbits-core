// Defining a module, its typed handles, and reading and serving a log that
// holds module events. A director that uses no module
// needs nothing here.

export {
  defineModule,
  type AdapterOf,
  type DefaultState,
  type DefinedModule,
  type EventHandle,
  type InputHandle,
  type ModuleContext,
  type ModuleEventOf,
  type ModuleSpec,
  type OpHandle,
  type OpInput,
  type OpOutput,
  type OpSpec,
} from "../internal/modules/define.ts";
export { moduleFold } from "../internal/modules/fold.ts";
export { type InputOptions } from "../internal/modules/handles.ts";
export { readRun, type RunRead } from "../internal/modules/read.ts";
export {
  type ModuleAdapter,
  type ModuleEventView,
  type ModuleOp,
  type ModuleReducer,
  type OpDefinition,
} from "../internal/modules/module.ts";
export {
  inputProblem,
  isIdempotent,
  moduleCall,
  moduleCommandProblem,
  moduleDraft,
  moduleOp,
  moduleRefs,
  refusedInput,
  resolvedDraft,
} from "../internal/modules/serve.ts";
export { moduleRefusal, unservedModule } from "../internal/modules/refusal.ts";
export { moduleSchema, type ModuleSchema } from "../internal/modules/schema.ts";
export { receivedOf, type Received } from "../internal/modules/slots.ts";
export { codePoints } from "../internal/shapes/misc.ts";
