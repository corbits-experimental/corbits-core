import type { Director, ModuleCommand } from "./director.ts";
import type { InputData } from "../events/inputs.ts";
import { PORT_OPS, type DrivenPortName } from "../events/port-ops.ts";
import type { PortResult } from "../events/intents.ts";
import type { NewInput } from "../events/schema.ts";
import { parseExact } from "../shapes/json-schema-check.ts";
import type { RunState } from "../projections/run-state.ts";
import type { Failure } from "../shapes/misc.ts";
import { classifyKind } from "../events/kinds.ts";
import type { Module, ModuleOp, OpDefinition } from "./module.ts";

// What an executor and a node need to serve a director's modules
//: which adapter is missing, whether a command or an
// input fits its module, and the call an intent makes. None of it is the
// kernel's: the append check and the fold never call these.

export function moduleRefs(
  director: Director,
): Pick<Module, "name" | "version">[] {
  return (director.modules ?? []).map(({ name, version }) => ({
    name,
    version,
  }));
}

// The `director.resolved` a decision under `director` needs first, when the
// log names another hash (§3.1), declaring the director's modules (§3.8).
export function resolvedDraft(
  state: RunState,
  director: Director | undefined,
  causationId: string,
):
  { kind: "director.resolved"; data: object; causationId: string } | undefined {
  const { directorRef, directorHash } = state.status;
  const hash = director?.hash ?? directorHash ?? "";
  if (hash === directorHash) return undefined;
  const modules = director ? moduleRefs(director) : [];
  const declared = modules.length > 0 ? { modules } : {};
  return {
    kind: "director.resolved",
    data: { directorRef, directorHash: hash, ...declared },
    causationId,
  };
}

function moduleNamed(
  director: Director | undefined,
  name: string,
): Module | undefined {
  return director?.modules?.find((module) => module.name === name);
}

// The op an intent of a module kind calls, when the director carries it.
export function moduleOp(
  director: Director | undefined,
  kind: string,
): { module: Module; op: string; definition: OpDefinition } | undefined {
  const of = classifyKind(kind);
  if (of.type !== "module" || of.class !== "intent") return undefined;
  const module = moduleNamed(director, of.module);
  const definition = module?.ops[of.name];
  return module && definition ? { module, op: of.name, definition } : undefined;
}

// Whether an intent in flight at a crash is called again with its intent
// id rather than recorded `interrupted`: a port's op as
// `PORT_OPS` says, a module's op as its module says.
export function isIdempotent(
  director: Director | undefined,
  kind: string,
): boolean {
  if (classifyKind(kind).type === "module") {
    return moduleOp(director, kind)?.definition.idempotent ?? false;
  }
  const [, port = "", op = ""] = kind.split(".");
  const ops: Readonly<Record<string, { idempotent: boolean }>> | undefined =
    PORT_OPS[port as DrivenPortName];
  return ops?.[op]?.idempotent ?? false;
}

// What a module command appends: its payload in its class's wrapper
//, a call under the director's intent id or else `mint()`.
export function moduleDraft(
  command: ModuleCommand,
  mint: () => string,
): { kind: string; data: unknown } {
  const { kind, data, key } = command;
  if (!kind.startsWith("intent.")) return { kind, data: { data } };
  const intentId = command.intentId ?? mint();
  return {
    kind,
    data: { intentId, ...(key === undefined ? {} : { key }), input: data },
  };
}

// Why a director's module command cannot be appended, or undefined.
export function moduleCommandProblem(
  director: Director,
  command: ModuleCommand,
): string | undefined {
  const of = classifyKind(command.kind);
  const isCall = of.type === "module" && of.class === "intent";
  if (of.type !== "module" || !(of.class === "decision" || isCall)) {
    return `module command of ${command.kind}, which is not a module's event or op`;
  }
  const module = moduleNamed(director, of.module);
  if (module === undefined) {
    return `module command of ${command.kind}: director ${director.ref} carries no module ${of.module}`;
  }
  const schema = isCall
    ? module.ops[of.name]?.input
    : module.events[of.name]?.schema;
  if (schema === undefined) {
    return `module command of ${command.kind}: ${of.module} has no ${isCall ? "op" : "event"} ${of.name}`;
  }
  const parsed = parseExact(schema, command.data);
  return parsed.ok ? undefined : `${command.kind}: ${parsed.issues.join("; ")}`;
}

// Why an executor will not take a pulled input into the run whose state is
// given, or undefined: any input once the run has ended (`run-ended`, as
// `acceptInput` refuses one pushed after the end); an `input.refused`,
// which only an executor records (`invalid-request`); a module input of a
// module the director does not carry (`unknown-module`), or one its module
// has no such input for or whose data does not fit (`invalid-input`). Any
// other kernel input passes.
export function inputProblem(
  director: Director | undefined,
  input: NewInput,
  state: RunState,
): Failure | undefined {
  // Only a terminal event sets `endedAt`.
  if (state.status.endedAt !== undefined) {
    const message = `run ${String(state.status.runId)} has ended`;
    return { code: "run-ended", message };
  }
  if (input.kind === ("input.refused" as string)) {
    const message = "input.refused is the executor's record, never pushed";
    return { code: "invalid-request", message };
  }
  const of = classifyKind(input.kind);
  if (of.type !== "module") return undefined;
  const module = moduleNamed(director, of.module);
  if (module === undefined) {
    const message = `${input.kind}: the run declares no module ${of.module}`;
    return { code: "unknown-module", message };
  }
  const schema = module.inputs[of.name]?.schema;
  if (schema === undefined) {
    const message = `${of.module} has no input ${of.name}`;
    return { code: "invalid-input", message };
  }
  const parsed = parseExact(schema, (input.data as { data: unknown }).data);
  if (parsed.ok) return undefined;
  const message = `${input.kind}: ${parsed.issues.join("; ")}`;
  return { code: "invalid-input", message };
}

// The `input.refused` an executor appends in place of an input it does not
// take, and acks.
export function refusedInput(
  input: NewInput,
  error: Failure,
): { kind: "input.refused"; data: InputData<"input.refused"> } {
  const { inputId } = input.data;
  const { code = "invalid-input", rule, message } = error;
  return {
    kind: "input.refused",
    data: {
      inputId,
      kind: input.kind,
      code,
      ...(rule === undefined ? {} : { rule }),
      message,
    },
  };
}

// The call of a module intent's op on the adapter `ports` holds under the
// module's name, its answer as the log may record it: an output the op's
// shape refuses is `invalid-output`. Undefined when the director carries no
// such op or `ports` has no function for it.
export function moduleCall(
  director: Director | undefined,
  ports: object,
  kind: string,
):
  | ((...call: Parameters<ModuleOp>) => Promise<PortResult<unknown>>)
  | undefined {
  const found = moduleOp(director, kind);
  const adapter =
    found && (ports as Record<string, unknown>)[found.module.name];
  const call =
    found && typeof adapter === "object" && adapter !== null
      ? (adapter as Record<string, unknown>)[found.op]
      : undefined;
  if (!found || typeof call !== "function") return undefined;
  const op = kind.slice("intent.".length);
  return async (input, context, signal) => {
    const result = await (call as ModuleOp)(input, context, signal);
    if (!result.ok) return result;
    const parsed = parseExact(found.definition.output, result.output);
    if (parsed.ok) return { ok: true, output: parsed.value };
    const why = parsed.issues.join("; ");
    const message = `${op} answered an output the protocol cannot record: ${why}`;
    return { ok: false, error: { code: "invalid-output", message } };
  };
}
