// The companion's mind: an agent in an open conversation, extended by a
// layer that gives it bodies. The agent talks and calls tools; the layer
// starts a child run in the current body's pool for what the person should
// see and hear (the face, a line said aloud, a screen, a gate's prompt),
// moves to another body when the node ends a child its body did not serve,
// hears what the person says on a body before the agent reads it, and
// stops the running task and Pip's speech when the person shakes the body.
import { defineTool } from "@corbits-experimental/core-adapter-kit";
import type {
  Cause,
  Command,
  Director,
  Event,
  RunState,
} from "@corbits-experimental/core-protocol";
import {
  asTool,
  defineAgent,
  extend,
  type LayerContext,
} from "@corbits-experimental/core";
import {
  bodyChild,
  bodyChildren,
  bodyOf,
  isQuietWake,
  outputText,
  wakeFacts,
  type WakeFacts,
} from "./bodies.ts";
import {
  LAYER,
  MIND_POOL,
  MIND_REF,
  SHOWN,
  SIGNALS,
  SYSTEM_PROMPT,
  TASK_REF,
  TIMING,
  TOOLS,
  VOICE,
} from "./config.ts";
import { catalogueText, compileScreen } from "./openui.ts";
import { Plan } from "./plan.ts";
import { answeredCall, recordingOf } from "./voice-calls.ts";

export const showScreen = defineTool({
  name: TOOLS.screen,
  description: "Show a screen on your body, written in OpenUI Lang.",
  inputSchema: {
    type: "object",
    properties: { source: { type: "string" } },
    required: ["source"],
  },
  handler: (args) => {
    const compiled = compileScreen(String(args["source"] ?? ""));
    if (!compiled.ok) {
      throw new Error(`the screen does not compile: ${compiled.error}`);
    }
    return JSON.stringify(compiled.tree);
  },
});

const tidyFolder = asTool(
  { ref: TASK_REF },
  {
    name: TOOLS.tidy,
    description: "Tidy a folder of the person's, by its name.",
    pool: MIND_POOL,
    wait: false,
  },
);

// How long ago, as the model reads it.
function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 120) return `${String(s)} s`;
  if (s < 7_200) return `${String(Math.round(s / 60))} min`;
  if (s < 172_800) return `${String(Math.round(s / 3_600))} h`;
  return `${String(Math.round(s / 86_400))} days`;
}

function factsText(facts: WakeFacts, shown: typeof SHOWN): string {
  const { sinceSpokeMs, sinceWokeMs, wokeOn, finished, waiting } = facts;
  return [
    sinceSpokeMs === undefined
      ? shown.neverSpoke
      : shown.spokeAgo.replace("{ago}", ago(sinceSpokeMs)),
    sinceWokeMs === undefined
      ? shown.neverWoke
      : shown.wokeAgo
          .replace("{ago}", ago(sinceWokeMs))
          .replace("{body}", wokeOn ?? ""),
    ...finished.map((output) => shown.finished.replace("{output}", output)),
    ...waiting.map((prompt) => shown.waiting.replace("{prompt}", prompt)),
    ...(finished.length + waiting.length === 0 ? [shown.nothingNew] : []),
  ].join(" ");
}

// What the agent is shown of a signal: a body's waking, with what the mind
// knows of it, or its shake.
function signalText(
  event: Extract<Event, { kind: "input.signal" }>,
  state: RunState,
  shown: typeof SHOWN,
): string | false {
  const { signalName, payload } = event.data;
  const body = bodyOf(payload) ?? "";
  if (signalName === SIGNALS.awake) {
    return shown.awake
      .replace("{body}", body)
      .replace("{facts}", factsText(wakeFacts(state, event.at), shown));
  }
  return signalName === SIGNALS.shake ? shown.shake : false;
}

const agent = defineAgent({
  id: MIND_REF,
  systemPrompt: `${SYSTEM_PROMPT}\n\nOpenUI Lang catalogue:\n${catalogueText()}`,
  tools: [showScreen, tidyFolder],
  conversation: "open",
  config: { shown: SHOWN, task: TASK_REF },
  // Of the children, only a task that finished is news to the agent: what
  // a body did is the layer's business.
  show: ({ cause, state, config }) => {
    if (cause.type !== "input") return;
    const { event } = cause;
    if (event.kind === "input.signal") {
      return signalText(event, state, config.shown);
    }
    if (event.kind !== "input.childEnded") return;
    const child = state.children[event.data.childRunId];
    if (child?.directorRef !== config.task || child.status !== "completed") {
      return false;
    }
    const { output } = event.data.end;
    return config.shown.taskDone.replace(
      "{output}",
      output ? outputText(output) : "",
    );
  },
});

// A body child ended: what it failed to show goes to another body. A task
// that finished is cheered on the body at once (it looks proud and plays
// its sound for a task done), before the agent has thought of what to say
// of it.
// Answers whether the event was a body child's.
function childEnded(plan: Plan, state: RunState, childRunId: string): boolean {
  const ended = state.children[childRunId];
  if (ended?.directorRef === TASK_REF && ended.status === "completed") {
    plan.toCurrent("face", { expression: "proud", task: childRunId });
  }
  const child = bodyChild(ended);
  if (!child) return false;
  if (child.status !== "completed") plan.recover(child);
  return true;
}

// A body's signal. Answers whether it was a quiet wake: one the layer
// settles alone, with no turn of the model's.
function signal(plan: Plan, state: RunState, event: Event): boolean {
  if (event.kind !== "input.signal") return false;
  const { signalName, payload } = event.data;
  const body = bodyOf(payload);
  // A body that wakes becomes the current one: it gets the next child. Its
  // face is the waking look it took itself, which passes on its own, so a
  // wake the model answers with nothing leaves no look behind.
  if (signalName === SIGNALS.awake && body !== undefined) {
    plan.spawn("face", body, { expression: "waking", woke: event.at });
    return isQuietWake(wakeFacts(state, event.at), TIMING.quietWakeMs);
  }
  if (signalName !== SIGNALS.shake) return false;
  const tasks = Object.values(state.children).filter(
    (c) =>
      c.directorRef === TASK_REF &&
      c.status === undefined &&
      !c.cancelRequested,
  );
  for (const task of tasks) plan.cancel(task.childRunId);
  // A line being said stops at once; the rest of it is never made.
  const speaking = bodyChildren(state).filter(
    (c) =>
      c.ref === "say" &&
      c.status === undefined &&
      !state.children[c.childRunId]?.cancelRequested,
  );
  for (const line of speaking) plan.cancel(line.childRunId);
  return false;
}

// The outcome of one of the layer's own calls: a sentence made into sound,
// or a recording heard. Answers what the agent is handed of it.
function answered(plan: Plan, mine: string, cause: Cause): Cause | undefined {
  const answer = answeredCall(cause);
  if (answer === undefined) return undefined;
  if (mine.startsWith(`${VOICE.speak}-`)) plan.spoke(answer);
  if (mine.startsWith(`${VOICE.transcribe}-`)) return plan.heard(answer);
  return undefined;
}

function decide(ctx: LayerContext): Command[] {
  const { state, cause } = ctx;
  const plan = new Plan(
    ctx,
    cause.type === "started" ? state.head : cause.event.seq,
  );
  if (ctx.mine !== undefined) {
    const handed = answered(plan, ctx.mine, cause);
    if (handed !== undefined) plan.follow(ctx.inner(handed), handed);
    return plan.commands;
  }
  if (cause.type === "input") {
    const { event } = cause;
    if (
      event.kind === "input.childEnded" &&
      childEnded(plan, state, event.data.childRunId)
    ) {
      return plan.commands;
    }
    if (event.kind === "input.answer") plan.withdraw(event.data.gateId);
    const recording = recordingOf(event);
    if (recording !== undefined) {
      plan.listen(recording);
      return plan.commands;
    }
    if (signal(plan, state, event)) return plan.commands;
  }
  plan.follow(ctx.inner(), cause);
  return plan.commands;
}

export const companion: Director = extend(agent, { id: LAYER, decide });
