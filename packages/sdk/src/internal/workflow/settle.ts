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
import { answerContent, type Draft } from "../decision/draft.ts";
import type { Flow } from "./definition.ts";
import {
  kindOf,
  type LoopContext,
  type LoopStep,
  type Spawning,
} from "./steps.ts";
import { childOf, runningEffect, runningTimer } from "./under-way.ts";
import { primitive, view } from "./views.ts";
import {
  called,
  completeAnswered,
  completeStep,
  failStep,
  intentOf,
  spawnChild,
  waitTimer,
} from "./record.ts";
import { addressOfChild } from "../decision/children.ts";
import {
  allowed,
  leaveIsVoid,
  onSpawnAccess,
  onSpawnAnswer,
  startSpawn,
} from "./spawn.ts";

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

// Begins what a parked run left be: the child access gave leave to start,
// where that leave still counts, or the next iteration.
export function spawnOn(
  d: Draft,
  flow: Flow,
  def: Spawning,
  step: StepView,
  isVoid: boolean,
): void {
  const { stepId, attempt } = step;
  const last = childOf(d, step);
  if (last?.status === "completed") {
    if ("loop" in def) return iterate(d, def, step, last);
    // A loop's iteration that was booked, of a step that is a run now.
    const output = last.output ?? jsonRef(null);
    return completeAnswered(d, def, step, output, refValue(output));
  }
  const asked = intentOf(kindOf(def), stepId, attempt);
  if (isVoid) leaveIsVoid(d, def, step);
  else if (d.state.intentIds.has(asked)) allowed(d, def, step);
  else startSpawn(d, flow, def, step);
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
  if (step?.phase !== "running" || child.cancelRequested) return;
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
  if (def && "loop" in def) {
    // The next iteration is not a parked run's to begin.
    if (!d.held) iterate(d, def, step, child);
    return;
  }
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
  if (!step) return;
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
    // A tool that says it is not to be tried again, or when, is heeded.
    const { retryable, retryAfterMs } = tool.error ?? {};
    const { input } = intent.data;
    const name = "call" in input ? input.call.name : "";
    return failStep(d, def, step, {
      message: `step ${step.stepId}: tool ${name} answered with an error: ${said}`,
      code: "tool-error",
      ...(retryable === undefined ? {} : { retryable }),
      ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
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
  if (step?.phase !== "running") return;
  const def = primitive(flow, step.stepId);
  if (gate?.type === "approval") return onSpawnAnswer(d, def, step, answer);
  const content = answerContent(answer);
  completeAnswered(d, def, step, jsonRef(content), content);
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
  const step = runningTimer(d, timerId);
  if (step === undefined) return;
  const { stepId } = step;
  if (timerId === waitTimer(stepId)) {
    return completeStep(d, step, step.input ?? jsonRef(null));
  }
  letGo(d, stepId);
  const def = primitive(flow, stepId);
  const ms = def && "timeoutMs" in def ? ` (${String(def.timeoutMs)})` : "";
  failStep(d, def, step, {
    message: `step ${stepId}: did not finish within its timeoutMs${ms}`,
    code: "timeout",
  });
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
