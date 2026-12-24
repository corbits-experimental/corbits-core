import {
  defineModule,
  fnv1a64,
  InboundMessage,
  type Cause,
  type ChildStatus,
  type Command,
  type Failure,
} from "@corbits-experimental/core-protocol";
import {
  compute,
  defineAgent,
  defineWorkflow,
  tool,
  type WorkflowSpec,
  type WorkflowStep,
} from "../internal/lower.ts";
import { append, Log, STARTED } from "./log.ts";

export const editor = defineAgent({
  id: "editor",
  systemPrompt: "Shorten.",
  source: { sourceId: "test" },
});

// A compute step of these options that answers 1.
export const step = (options: Partial<WorkflowStep> = {}): WorkflowStep =>
  compute(() => 1, options as never);

// A tool step of these options that calls the tool h.
export const h = (options: Parameters<typeof tool>[1] = {}): WorkflowStep =>
  tool("h", options);

// What a compute step holds to fail.
export const boom = (): never => {
  throw new Error("boom");
};

// A module whose input is a letter: any shape will do, and the protocol's
// own `InboundMessage` is one.
export const post = defineModule({
  name: "post",
  inputs: { letter: InboundMessage },
});

export function json(value: unknown): { ref: string } {
  return { ref: `json:${JSON.stringify(value)}` };
}

export function started(
  stepId: string,
  attempt: number,
  input: unknown,
): Command {
  return append({
    kind: "step.started",
    data: { stepId, attempt, input: json(input) },
  });
}

export function completed(stepId: string, output: { ref: string }): Command {
  return append({
    kind: "step.completed",
    data: { stepId, attempt: 1, output },
  });
}

export function spawned(
  stepId: string,
  n: number,
  input: { ref: string },
): Command[] {
  const childRunId = `run-1-${stepId}-${String(n)}`;
  return [
    append({
      kind: "child.spawned",
      data: {
        stepId,
        childRunId,
        directorRef: "editor",
        directorHash: editor.hash,
        input,
      },
    }),
  ];
}

// Folds a decide's appends into the log, as the executor would.
export function apply(log: Log, commands: Command[]): void {
  for (const command of commands) {
    if (command.type === "append") log.decision(command.event);
  }
}

export interface ChildReport {
  status: ChildStatus;
  output?: { ref: string };
  error?: Failure;
}

// What a node pushes when child `n` of `stepId` ends.
export function childDone(
  log: Log,
  stepId: string,
  n: number,
  report: ChildReport,
): Cause {
  const childRunId = `run-1-${stepId}-${String(n)}`;
  return log.cause({
    kind: "input.childEnded",
    data: { inputId: `_child-${fnv1a64(childRunId)}`, childRunId, end: report },
  });
}

// A decide's commands, each as one line: an append's kind and what it is
// about, or the command's type and, for an end, what it ends with.
export function lines(commands: Command[]): string[] {
  return commands.map((command) => {
    if (command.type === "append") {
      const data = command.event.data as Record<string, unknown>;
      const by = typeof data["by"] === "string" ? ` by ${data["by"]}` : "";
      return `${command.event.kind} ${String(data["stepId"] ?? "")}${by}`.trim();
    }
    if (command.type === "complete")
      return `complete ${String(command.output?.ref)}`;
    if (command.type === "fail") {
      return `fail ${String(command.error.code)}: ${command.error.message}`;
    }
    return command.type;
  });
}

// The lines of the first decision of workflow `w` of these steps, its run
// started with `payload`; `extra`, the rest of its spec.
export function firstDecision(
  steps: Record<string, WorkflowStep>,
  payload: unknown = 2,
  extra: Partial<WorkflowSpec> = {},
): string[] {
  const director = defineWorkflow({ id: "w", steps, ...extra });
  return lines(
    director.decide(new Log().started(payload, "w").state(), STARTED),
  );
}
