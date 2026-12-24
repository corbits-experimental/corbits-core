import { once } from "../shapes/parse.ts";
import { DECISIONS } from "./decisions.ts";
import { INPUTS } from "./inputs.ts";
import { PORT_OP_SCHEMAS } from "./port-ops.ts";
import {
  MODULE_KINDS,
  type ModuleKindSpelling,
} from "../shapes/module-names.ts";

// The four classes every event belongs to.
export type EventClass = "decision" | "intent" | "outcome" | "input";

// What a kind is, read from its spelling alone: a kernel kind, a module's
// (its class, module and local name), or neither.
export type KindOf =
  | { readonly type: "kernel"; readonly class: EventClass }
  | {
      readonly type: "module";
      readonly class: EventClass;
      readonly module: string;
      readonly name: string;
    }
  | { readonly type: "unknown" };

const KERNEL = once(
  () =>
    new Map<string, EventClass>([
      ...Object.keys(DECISIONS).map((k): [string, EventClass] => [
        k,
        "decision",
      ]),
      ...Object.keys(INPUTS).map((k): [string, EventClass] => [k, "input"]),
      ...Object.entries(PORT_OP_SCHEMAS).flatMap(([port, ops]) =>
        Object.keys(ops).flatMap((op): [string, EventClass][] => [
          [`intent.${port}.${op}`, "intent"],
          [`outcome.${port}.${op}`, "outcome"],
        ]),
      ),
    ]),
);

const CLASSES = Object.entries(MODULE_KINDS) as [
  EventClass,
  ModuleKindSpelling,
][];

export function classifyKind(kind: string): KindOf {
  const known = KERNEL().get(kind);
  if (known !== undefined) return { type: "kernel", class: known };
  for (const [cls, { pattern, reserved }] of CLASSES) {
    const match = pattern.exec(kind);
    if (match && !reserved.test(kind)) {
      const [, module = "", name = ""] = match;
      return { type: "module", class: cls, module, name };
    }
  }
  return { type: "unknown" };
}

// Whether an await (`signal.awaited`) of this name waits on a module's
// input: a `receive` step awaits under the input's kind. The
// name's grammar says so, not the module.
export function awaitsInput(signalName: string): boolean {
  const of = classifyKind(signalName);
  return of.type === "module" && of.class === "input";
}

// The name a run awaits a signal under while it waits for a message, as it
// awaits a module's input under the input's kind.
export const MESSAGE_AWAITED = "input.message";

// Whether a signal may not have this name, since a wait under it is ended by
// an input of another kind.
export const awaitsAnotherInput = (signalName: string): boolean =>
  signalName === MESSAGE_AWAITED || awaitsInput(signalName);

// The kind of a module's event of class `cls` named `name`.
export function moduleKind(
  cls: EventClass,
  module: string,
  name: string,
): string {
  const local = `${module}:${name}`;
  return cls === "decision" ? local : `${cls}.${local}`;
}

// The class of any event a log may hold, kernel or module.
export function classOf(kind: string): EventClass | undefined {
  const of = classifyKind(kind);
  return of.type === "unknown" ? undefined : of.class;
}
