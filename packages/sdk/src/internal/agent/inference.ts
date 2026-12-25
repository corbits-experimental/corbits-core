import {
  textOf,
  textRef,
  type Failure,
  type FailureCode,
  type GateAnswer,
  type IntentEvent,
  type OutcomeEvent,
  type RecordedOutput,
  type ToolCall,
  type ToolDefinition,
  type Turn,
} from "@corbits-experimental/core-protocol";
import type { Draft } from "../decision/draft.ts";
import { askAfter, askBefore } from "./seams.ts";
import {
  compact,
  OVERFLOW,
  summarized,
  summaryOf,
  THRESHOLD,
} from "./compact.ts";
import { errorResultTurn, openCalls, toolCalls } from "./conversation.ts";
import { request, usageOf } from "./request.ts";
import type { Agent } from "./spec.ts";

// An overflow compacts, a retryable failure retries (an
// interrupted call included, since an inference has no side effect beyond
// its cost), and anything else fails the run.
const CONTEXT_OVERFLOW: FailureCode = "context-overflow";
const INTERRUPTED: FailureCode = "interrupted";

const RETRY = "retry-";
// Marks the request a compaction re-issues, and the retry timer and retry
// of it: no assistant turn has come since the compaction, so an overflow of
// it would only compact a summary again.
const COMPACTED = "-compacted";

function inferWith(
  agent: Agent,
  d: Draft,
  tools: readonly ToolDefinition[],
  mark = "",
): void {
  const conversation = d.state.conversation.length;
  const id = `infer-${String(d.head)}${mark}`;
  request(agent, d, id, { conversation, tools });
}

// An agent that declares no tools offers the model what the tools port
// listed, listed once and read from the state from then on. The list
// carries the request's mark, since `before` may compact a conversation the
// run was opened on before its first request.
function issueInference(agent: Agent, d: Draft, mark = ""): void {
  const tools = agent.tools ?? d.state.tools;
  if (tools) inferWith(agent, d, tools, mark);
  else d.issue("tools", "list", {}, `list-${String(d.head)}${mark}`);
}

const markOf = (id: string): string =>
  id.endsWith(COMPACTED) ? COMPACTED : "";

// The request after a compaction, or after nothing could be compacted.
function afterCompaction(
  agent: Agent,
  d: Draft,
  compacted: ReturnType<typeof compact>,
): void {
  if (compacted === "compacted") issueInference(agent, d, COMPACTED);
  else if (compacted === "none") issueInference(agent, d);
}

export function onList(
  agent: Agent,
  d: Draft,
  event: OutcomeEvent<"tools", "list">,
): void {
  const { intentId, result } = event.data;
  if (result.ok) {
    return inferWith(agent, d, result.output.tools, markOf(intentId));
  }
  const { message } = result.error;
  const why = `agent ${agent.id} could not list its tools: ${message}`;
  d.fail({ ...result.error, message: why });
}

// Only a turn that came back since the last compaction can report a size
// worth acting on; right after a compaction the conversation holds no
// assistant turn and the stale usage must not compact again.
function overThreshold(agent: Agent, d: Draft): boolean {
  const last = d.state.usage.last;
  if (agent.compactAtTokens === undefined || !last) return false;
  return (
    last.usage.input + last.usage.output >= agent.compactAtTokens &&
    d.state.conversation.some((entry) => entry.turn.role === "assistant")
  );
}

// A new cycle: `before` first, which may hold it or ask for a compaction,
// then compact when the last one ran past the threshold. One compaction at
// most per request: one `before` asked for stands in for the threshold's.
export function infer(agent: Agent, d: Draft, answer?: GateAnswer): void {
  const asked = askBefore(agent, d, answer);
  if (asked.held) return;
  const reason =
    asked.compact ?? (overThreshold(agent, d) ? THRESHOLD : undefined);
  if (reason === undefined) issueInference(agent, d);
  else afterCompaction(agent, d, compact(agent, d, reason));
}

// `usage.attempts` already counts the failure being decided on, so the
// first retry waits `backoffMs` and each later one twice the last.
function mainFailed(
  agent: Agent,
  d: Draft,
  error: Failure,
  intentId: string,
): void {
  const { attempts } = d.state.usage;
  const retryable = error.retryable === true || error.code === INTERRUPTED;
  const mark = markOf(intentId);
  if (error.code === CONTEXT_OVERFLOW) {
    if (mark) d.fail(error);
    else {
      const compacted = compact(agent, d, OVERFLOW);
      if (compacted === "none") d.fail(error);
      else afterCompaction(agent, d, compacted);
    }
  } else if (retryable && attempts < agent.retry.attempts) {
    const timerId = `${RETRY}${String(d.head)}${mark}`;
    const at = d.retryAt(agent.retry, attempts, error.retryAfterMs);
    d.timer(timerId, at);
  } else if (retryable) {
    // The run gives up on a failure the provider would retry: it says so,
    // and that nothing will try again.
    const tries = `${String(attempts)} attempt${attempts === 1 ? "" : "s"}`;
    d.fail({
      ...error,
      message: `inference failed after ${tries}: ${error.message}`,
      retryable: false,
    });
  } else d.fail(error);
}

// A user turn that joined the conversation after the request was issued has
// not been answered yet.
function unanswered(d: Draft, intent: IntentEvent): boolean {
  return d.state.conversation.some(
    (entry) => entry.seq > intent.seq && entry.turn.role === "user",
  );
}

function replied(
  agent: Agent,
  d: Draft,
  intent: IntentEvent<"inference", "complete">,
  output: RecordedOutput<"inference", "complete">,
): void {
  const calls = toolCalls(output.turn);
  const usage = usageOf(intent, output);
  // A reply that missed a later user turn is superseded rather than
  // appended, so the conversation never answers out of order: its cost is
  // recorded and the model is asked again with everything said so far.
  if (calls.length === 0 && unanswered(d, intent)) {
    d.append(usage);
    infer(agent, d);
    return;
  }
  d.turn(output.turn);
  d.append(usage);
  if (calls.length === 0) {
    settle(agent, d);
    return;
  }
  if (spent(agent, d, "asked for a tool")) return;
  // What is offered is all the model may call: any other call is answered
  // here and issues nothing. The rest go to access once this decide ends.
  const names = new Set((agent.tools ?? d.state.tools)?.map((t) => t.name));
  for (const call of calls.filter(({ name }) => !names.has(name))) {
    d.turn(errorResultTurn(call.id, `unknown tool ${call.name}`, d.at));
  }
  if (openCalls(d.state).length === 0) infer(agent, d);
}

// Fails the run once the cycle has taken `maxTurns` model turns, before it
// asks for another. Counted by the usage view, so compaction does not reset
// the budget, and only since the run last rested on a reply, so an open
// conversation is bounded per answer rather than over its lifetime; a turn
// it carried in is not its own.
function spent(agent: Agent, d: Draft, why: string): boolean {
  const { maxTurns } = agent;
  if (d.state.usage.cycleTurns < maxTurns) return false;
  d.fail({
    message: `agent ${agent.id} ${why} and reached maxTurns (${String(maxTurns)}) turns in one cycle; raise maxTurns if the task needs more`,
    code: "max-turns",
  });
  return true;
}

// A reply that asks for no tool: `after` is asked first, then the reply
// stands only while it is the last turn of the conversation. A user turn
// after it (the seam's `show`, or a message that came during a hold) asks
// the model again as any new request, so `before` and compaction apply,
// within the cycle's budget; a message that came while the reply rested
// began a new cycle.
export function settle(agent: Agent, d: Draft, answer?: GateAnswer): void {
  if (askAfter(agent, d, answer)) return;
  const last = d.state.conversation.at(-1)?.turn;
  if (last?.role === "assistant") {
    if (!agent.open) d.complete(textRef(textOf(last)));
    return;
  }
  if (!spent(agent, d, "held its reply")) infer(agent, d);
}

export function onInference(
  agent: Agent,
  d: Draft,
  event: OutcomeEvent<"inference", "complete">,
  intent: IntentEvent<"inference", "complete">,
): void {
  const { intentId, result } = event.data;
  const summary = summaryOf(intentId);
  if (summary) {
    if (summarized(agent, d, summary, intent, result)) {
      issueInference(agent, d, COMPACTED);
    }
  } else if (result.ok) replied(agent, d, intent, result.output);
  else mainFailed(agent, d, result.error, intentId);
}

export function onTimer(agent: Agent, d: Draft, timerId: string): void {
  if (!timerId.startsWith(RETRY)) return;
  issueInference(agent, d, markOf(timerId));
}

// Answers a call and, once every call of the turn has its answer, asks the
// model again.
export function answered(agent: Agent, d: Draft, turn: Turn): void {
  d.turn(turn);
  if (openCalls(d.state).length === 0) infer(agent, d);
}

// Answers a call with an error the model reads.
export function refuse(
  agent: Agent,
  d: Draft,
  call: ToolCall,
  why: string,
): void {
  answered(agent, d, errorResultTurn(call.id, why, d.at));
}
