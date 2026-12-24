import {
  callTool,
  type ScriptedTurn,
} from "@corbits-experimental/core-adapter-inference-scripted";

/** The model's part in a test, where it is not a plain reply. */
export class ModelCalls {
  constructor(readonly turn: ScriptedTurn) {}
}
/** A reply that calls the tool of this name. */
export const callsOf = (name: string, input: object = {}): ModelCalls =>
  new ModelCalls(callTool(name, input as Record<string, unknown>));
