import {
  checkCommands,
  inputProblem,
  refusedInput,
  type Command,
  type EventId,
  type Failure,
  type Director,
  type InputEvent,
  type ModuleInputEvent,
  moduleDraft,
} from "@corbits-experimental/core-protocol";
import {
  isRejection,
  type Batch,
  type Draft,
  type Pulled,
  type Rejection,
} from "./batch.ts";

// The failure a batch's rejection is recorded as: an illegal transition is
// `invalid-transition` naming the rule it broke, and `malformed` is the
// caller's own code unless the rejection names one (`too-large`).
function failureOf(
  rejection: Rejection,
  message: string,
  malformed: string,
): Failure {
  if (rejection.reason !== "illegal") {
    return { code: rejection.code ?? malformed, message };
  }
  const { rule } = rejection;
  return {
    code: "invalid-transition",
    ...(rule === undefined ? {} : { rule }),
    message,
  };
}

// Stages a pulled input in `batch`: the input to decide on, filled, or, for
// one the log cannot take, its refusal and undefined. The
// refusal is recorded and the input acked rather than redelivered forever.
export function stageInput(
  batch: Batch,
  director: Director | undefined,
  { input, filled }: Pulled,
): InputEvent | ModuleInputEvent | undefined {
  const taken =
    inputProblem(director, filled, batch.state) ??
    batch.add({ ...filled, stored: input.data });
  if (!("message" in taken)) return taken as InputEvent | ModuleInputEvent;
  const failure = isRejection(taken)
    ? failureOf(taken, taken.message, "invalid-request")
    : taken;
  const record = batch.add(refusedInput(input, failure));
  // The executor's own record is legal by construction.
  if (isRejection(record)) throw new Error(`input.refused: ${record.message}`);
  return undefined;
}

export interface ApplyOptions {
  readonly ids: () => string;
  // The cause the commands were decided on, named by every decision.
  readonly causationId: EventId;
}

function eventOf(command: Command, mint: () => string): Draft {
  switch (command.type) {
    case "module":
      return moduleDraft(command, mint);
    case "append":
      return command.event;
    case "issue": {
      // A director-supplied id may encode purpose, so it is kept as is.
      const intentId = command.intentId ?? mint();
      const kind = `intent.${command.port}.${command.op}`;
      return { kind, data: { intentId, input: command.input } };
    }
    case "complete": {
      const { output } = command;
      return { kind: "run.completed", data: output ? { output } : {} };
    }
    case "fail":
      return { kind: "run.failed", data: { error: command.error } };
  }
}

// Every decision names the cause it was decided on; an intent names none.
function toDraft(command: Command, opts: ApplyOptions): Draft {
  const event = eventOf(command, opts.ids);
  if (event.kind.startsWith("intent.")) return event;
  return { ...event, causationId: opts.causationId };
}

// Stages one decide's commands into the batch that already holds its cause.
// A rejected list or transition drops every command, so a half-applied
// decision never reaches the log, and returns the failure the run ends with.
export function applyCommands(
  batch: Batch,
  commands: readonly Command[],
  opts: ApplyOptions & { readonly director: Director },
): Failure | null {
  const mark = batch.size;
  const invalid = checkCommands(commands, opts.director);
  if (invalid) return { message: invalid, code: "invalid-commands" };
  for (const command of commands) {
    const added = batch.add(toDraft(command, opts));
    if (!isRejection(added)) continue;
    batch.truncate(mark);
    // Named as the director wrote it, not by the intent's wire path.
    const named = command.type === "issue" && added.reason === "malformed";
    const message = named
      ? `issue of ${command.port}.${command.op}: ${added.message.replaceAll("data.input.", "input.")}`
      : added.message;
    return failureOf(added, message, "invalid-commands");
  }
  return null;
}
