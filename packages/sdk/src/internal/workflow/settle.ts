import {
  jsonRef,
  refValue,
  spawnOrder,
  type ChildView,
  type InputEvent,
  type IntentEvent,
  type OutcomeEvent,
  type StepView,
} from "@corbits-experimental/core-protocol";
import { answerContent } from "../common.ts";
import type { Draft } from "../draft.ts";
import type { Flow } from "./definition.ts";
import type { LoopContext, LoopStep } from "./steps.ts";
import { primitive, stepIds, view } from "./views.ts";
import {
  called,
  completeAnswered,
  completeStep,
  deadlineTimer,
  failStep,
  runningEffect,
  spawnChild,
  waitTimer,
} from "./record.ts";
import { addressOfChild } from "../children.ts";
import { isSpawning, onSpawnAccess, onSpawnAnswer } from "./spawn.ts";

// One iteration finished: converge, fail (routing to `onFailure`), or carry
// on.
function iterate(
  d: Draft,
  loop: LoopStep,
  step: StepView,
  child: ChildView,
): void {
  const iteration = Object.values(d.state.children).filter(
    (other) => other.stepId === step.stepId,
  ).length;
  const context = {
    input: refValue(child.input),
    output: refValue(child.output),
    iteration,
  };
  const loopFn = (name: "while" | "carry", fn: (c: LoopContext) => unknown) =>
    called(
      () => fn(context),
      "loop-function",
      `step ${step.stepId}: ${name} threw`,
    );
  const more = loopFn("while", loop.while);
  if (!more.ok) return failStep(d, loop, step, more.error);
  if (!more.value) {
    return completeStep(
      d,
      step,
      jsonRef({
        iterations: iteration,
        input: context.input,
        output: context.output ?? null,
      }),
    );
  }
  if (iteration >= loop.maxIterations) {
    return failStep(d, loop, step, {
      message: `step ${step.stepId}: while still held after ${String(iteration)} iterations, its maxIterations`,
      code: "loop-exhausted",
    });
  }
  const next = loop.carry
    ? loopFn("carry", loop.carry)
    : { ok: true as const, value: context.output };
  if (!next.ok) return failStep(d, loop, step, next.error);
  // Every iteration goes where the first went, already allowed.
  const address = addressOfChild(child);
  const input = jsonRef(next.value);
  const { scheduleToStartMs } = loop;
  spawnChild(d, step.stepId, address, iteration + 1, input, scheduleToStartMs);
}

// A child's end settles the step that spawned it; the fold has recorded it
// in the `children` view already.
export function onChildEnded(
  d: Draft,
  flow: Flow,
  event: InputEvent<"input.childEnded">,
): void {
  const { childRunId, end: result } = event.data;
  const child = d.state.children[childRunId] as ChildView;
  const stepId = child.stepId ?? "";
  const def = primitive(flow, stepId);
  const step = view(d.state, stepId);
  // A child its step let go (a deadline passed) no longer speaks for it.
  if (!def || step?.phase !== "running" || child.cancelRequested) return;
  if (result.status !== "completed") {
    return failStep(
      d,
      def,
      step,
      result.error ?? {
        message: `step ${stepId}: child run ${child.childRunId} ${result.status}`,
        code: `child-${result.status}`,
      },
    );
  }
  if ("loop" in def) return iterate(d, def, step, child);
  const output = result.output ?? jsonRef(null);
  completeAnswered(d, def, step, output, refValue(output));
}

// A tool step's call or a send step's message came back.
function onEffect(
  d: Draft,
  flow: Flow,
  event: OutcomeEvent<"tools", "run"> | OutcomeEvent<"messaging", "send">,
  intent: IntentEvent,
): void {
  const [step, def] = runningEffect(d, flow, intent);
  if (!step || !def) return;
  const { result } = event.data;
  if (!result.ok) return failStep(d, def, step, result.error);
  if (!("result" in result.output)) {
    return completeAnswered(
      d,
      def,
      step,
      jsonRef(result.output),
      result.output,
    );
  }
  const tool = result.output.result;
  // A tool that asks for an outside answer waits behind an answer gate,
  // exactly as an agent's tool call does; the answer completes the step.
  if (tool.pending) {
    const { stepId, attempt } = step;
    const gateId = `answer-${stepId}-${String(attempt)}`;
    return d.gate(gateId, "answer", { stepId }, tool.pending.request);
  }
  if (tool.isError) {
    const said =
      typeof tool.content === "string"
        ? tool.content
        : JSON.stringify(tool.content);
    const name = "tool" in def ? def.tool : "";
    return failStep(d, def, step, {
      message: `step ${step.stepId}: tool ${name} answered with an error: ${said}`,
      code: "tool-error",
    });
  }
  completeAnswered(d, def, step, jsonRef(tool.content), tool.content);
}

export function onAnswer(
  d: Draft,
  flow: Flow,
  event: InputEvent<"input.answer">,
): void {
  const { gateId, answer } = event.data;
  const gate = d.clear(gateId);
  const step = view(d.state, gate?.stepId ?? "");
  const def = step && primitive(flow, step.stepId);
  if (step?.phase === "running" && def) {
    if (gate?.type === "approval" && isSpawning(def)) {
      return onSpawnAnswer(d, def, step, answer);
    }
    const content = answerContent(answer);
    completeAnswered(d, def, step, jsonRef(content), content);
  }
}

// What a step waits on is let go: its live child asked to stop, its gate
// closed (an answer to it is then refused).
export function letGo(d: Draft, stepId: string): void {
  const live = spawnOrder(d.state.children).filter(
    (c) => c.stepId === stepId && !c.status && !c.cancelRequested,
  );
  for (const { childRunId } of live) {
    d.append({ kind: "child.cancelRequested", data: { childRunId } });
  }
  for (const gate of d.state.gates.filter((g) => g.stepId === stepId)) {
    d.clear(gate.gateId);
  }
}

// A wait step's time has come, or a running step's deadline has passed:
// what it waits on is let go and it fails like any failure, through `retry`
// and `onFailure`.
export function onTimer(d: Draft, flow: Flow, timerId: string): void {
  for (const stepId of stepIds(d.state, flow)) {
    const def = primitive(flow, stepId);
    const step = view(d.state, stepId);
    if (!def || step?.phase !== "running") continue;
    if ("wait" in def && timerId === waitTimer(stepId)) {
      return completeStep(d, step, step.input ?? jsonRef(null));
    }
    if (timerId === deadlineTimer(stepId, step.attempt)) {
      letGo(d, stepId);
      const ms = "timeoutMs" in def ? String(def.timeoutMs) : "";
      return failStep(d, def, step, {
        message: `step ${stepId}: did not finish within its timeoutMs (${ms})`,
        code: "timeout",
      });
    }
  }
}

// An effect a step issued came back: a tool's run, a message's send, or
// access's decision on where a run step's child may start.
export function onOutcome(
  d: Draft,
  flow: Flow,
  event: OutcomeEvent,
  intent: IntentEvent,
): void {
  if (
    event.kind === "outcome.tools.run" ||
    event.kind === "outcome.messaging.send"
  ) {
    onEffect(d, flow, event, intent);
  }
  if (event.kind === "outcome.access.decide") {
    onSpawnAccess(d, flow, event, intent);
  }
}
