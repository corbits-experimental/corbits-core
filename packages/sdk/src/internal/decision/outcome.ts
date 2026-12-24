import {
  isModuleKind,
  type Cause,
  type ModuleCause,
} from "@corbits-experimental/core-protocol";

export type Outcome = Cause & { type: "outcome" };
type ModuleOutcome = ModuleCause & { type: "outcome" };

export function isModuleOutcome(cause: Outcome): cause is ModuleOutcome {
  return isModuleKind(cause.event.kind);
}
