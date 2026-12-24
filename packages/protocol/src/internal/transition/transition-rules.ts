// Every rule `validateTransition` checks, in the order it checks them: the
// first an event breaks is its refusal. Each names its code, the kinds it
// judges and what it requires; the transition table of the generated spec is written from this
// (`bun run conformance`), and each rule has a refused fixture in
// conformance/transitions/ but `known-kind`, whose events parseEvent already
// refuses (conformance/parse/).

export interface TransitionRule {
  readonly code: string;
  readonly kinds: string;
  readonly rule: string;
}

const rule = (code: string, kinds: string, text: string): TransitionRule => ({
  code,
  kinds,
  rule: text,
});

export const TRANSITION_RULES = {
  "seq-follows-head": rule("sequence", "any", "`seq` is the head plus one"),
  "run-started-first": rule(
    "phase",
    "any",
    "the event at seq 1 is `run.started`",
  ),
  "run-started-once": rule("phase", "`run.started`", "only at seq 1"),
  "same-run": rule(
    "run-id",
    "any",
    "`runId` is the run's, as `run.started` named it",
  ),
  "ended-records-only": rule(
    "terminal-phase",
    "any",
    "after a terminal event only outcomes, `input.refused`, `values.erased` and an `intent.isolation.stop` of a sidecar the `isolation` view holds `live`",
  ),
  "unserved-codes": rule(
    "phase",
    "`run.failed`",
    "`schedule-to-start-exceeded` only at seq 2, where the log is `run.started` alone; `unserved-after-start` never at seq 2 (§3.1)",
  ),
  "resolved-second": rule(
    "phase",
    "any",
    "the event at seq 2 is `director.resolved`, or the node's end of a start no executor took: `run.failed` `schedule-to-start-exceeded`, or the `input.cancel` it records (§3.1)",
  ),
  "resolved-names-director": rule(
    "director",
    "`director.resolved`",
    "`directorRef` is `run.started`'s",
  ),
  "resolved-changes-hash": rule(
    "director",
    "`director.resolved`",
    "`directorHash` differs from the status view's",
  ),
  "decision-caused": rule(
    "causation",
    "decisions",
    "`causationId` is present (`run.started` and `values.erased` take none, §2.1)",
  ),
  "known-kind": rule(
    "unknown-kind",
    "any",
    "the kind is the kernel's or spelled as a module's (§3.8)",
  ),
  "module-declared": rule(
    "undeclared-module",
    "module kinds",
    "the latest `director.resolved` declares the kind's module, but for an outcome whose `intentId` names an intent in flight, whatever its kind",
  ),
  "erased-before": rule(
    "erasure",
    "`values.erased`",
    "each of `values` names an event before it (§3.7)",
  ),
  "intent-id-unused": rule(
    "duplicate-intent",
    "intents",
    "`intentId` is in no earlier intent of the run",
  ),
  "outcome-in-flight": rule(
    "unknown-intent",
    "outcomes",
    "`intentId` names an intent in flight",
  ),
  "outcome-same-op": rule(
    "unknown-intent",
    "outcomes",
    "that intent is of the outcome's port and op",
  ),
  "outcome-caused-by-intent": rule(
    "causation",
    "outcomes",
    "`causationId` is that intent's event id",
  ),
  "input-id-unused": rule(
    "duplicate-input",
    "inputs but `input.refused`",
    "`inputId` is in no earlier input of the run",
  ),
  "input-id-partition": rule(
    "input-id",
    "inputs but `input.refused`",
    "a module input's `inputId` begins `<module>:` and goes on; a kernel input's holds no colon, and only `input.timer`'s begins `_timer-` (§3.6)",
  ),
  "signal-name-free": rule(
    "signal-name",
    "`input.signal`",
    "`signalName` is neither spelled as a module input's kind nor `input.message`",
  ),
  "timer-input-id": rule(
    "timer",
    "`input.timer`",
    "`inputId` is `_timer-<timerId>`",
  ),
  "timer-held-unfired": rule(
    "timer",
    "`input.timer`",
    "the `timers` view holds the timer, unfired",
  ),
  "cancel-stops-new-work": rule(
    "phase",
    "intents, `run.completed`, `run.failed`, `step.started`, `step.skipped`, `child.spawned`, `cancel.propagated` with `by`",
    "no `input.cancel` came before (an intent after the end is judged by `ended-records-only` alone)",
  ),
  "cancel-requested": rule(
    "phase",
    "`run.cancelled`, `cancel.propagated` without `by`",
    "an `input.cancel` came before",
  ),
  "start-first-attempt": rule(
    "attempt",
    "`step.started`",
    "a step the `steps` view does not hold starts at attempt 1",
  ),
  "start-from-pending": rule(
    "step-already-started",
    "`step.started`",
    "a step the `steps` view holds is `pending`",
  ),
  "start-scheduled-attempt": rule(
    "attempt",
    "`step.started`",
    "a `pending` step starts at the attempt it was scheduled for",
  ),
  "settle-known-step": rule(
    "unknown-step",
    "`step.completed`, `step.failed`",
    "the `steps` view holds the step",
  ),
  "settle-running": rule(
    "step-phase",
    "`step.completed`, `step.failed`",
    "the step is `running`",
  ),
  "settle-attempt": rule(
    "attempt",
    "`step.completed`, `step.failed`",
    "`attempt` is the step's",
  ),
  "taken-input-held": rule(
    "unknown-input",
    "`step.completed`, `step.failed`",
    "an `inputId` given names an input the log holds",
  ),
  "taken-input-free": rule(
    "input-taken",
    "`step.completed`, `step.failed`",
    "no other step took that input",
  ),
  "retry-known-step": rule(
    "unknown-step",
    "`step.attemptScheduled`",
    "the `steps` view holds the step",
  ),
  "retry-unsettled-or-failed": rule(
    "step-phase",
    "`step.attemptScheduled`",
    "the step has not settled, or failed",
  ),
  "retry-later-attempt": rule(
    "attempt",
    "`step.attemptScheduled`",
    "`nextAttempt` is greater than the step's attempt",
  ),
  "retry-timer-set": rule(
    "timer",
    "`step.attemptScheduled`",
    "the `timers` view holds `timerId`, unfired",
  ),
  "skip-unseen": rule(
    "step-phase",
    "`step.skipped`",
    "the `steps` view does not hold the step",
  ),
  "skip-by-settled": rule(
    "step-phase",
    "`step.skipped`",
    "a `by` given is a step that is `skipped`, `routed`, `completed` or `failed`",
  ),
  "stop-live-step": rule(
    "step-phase",
    "`cancel.propagated`",
    "the `steps` view holds the step and it has not settled",
  ),
  "stop-by-settled": rule(
    "step-phase",
    "`cancel.propagated`",
    "a `by` given is a step that is `completed` or `failed`",
  ),
  "timer-set-unspent": rule(
    "timer",
    "`timer.set`",
    "the timer has not fired: `_timer-<timerId>` is in no earlier input",
  ),
  "timer-clear-set": rule(
    "timer",
    "`timer.cleared`",
    "the `timers` view holds the timer",
  ),
  "signal-step-known": rule(
    "unknown-step",
    "`signal.awaited`, `signal.abandoned`",
    "a `stepId` given is one the `steps` view holds",
  ),
  "abandon-matches-await": rule(
    "signal",
    "`signal.abandoned`",
    "when the step has an await, one has the same `signalName` and `correlationId`",
  ),
  "gate-opened-once": rule(
    "duplicate-gate",
    "`gate.opened`",
    "the `gates` view does not hold the gate",
  ),
  "gate-open": rule(
    "unknown-gate",
    "`gate.cleared`, `input.answer`",
    "the `gates` view holds the gate",
  ),
  "child-new": rule(
    "child-already-spawned",
    "`child.spawned`",
    "the `children` view does not hold the child",
  ),
  "child-known": rule(
    "unknown-child",
    "`child.cancelRequested`, `input.childEnded`",
    "the `children` view holds the child",
  ),
  "child-ends-once": rule(
    "child-ended",
    "`input.childEnded`",
    "the child has no status in the `children` view",
  ),
  "message-receiver": rule(
    "message-receiver",
    "`message.sent`",
    "`to` is `parent` and the run's trigger names one, or a child the `children` view holds that has no status",
  ),
  "message-id-free": rule(
    "message-id",
    "`message.sent`",
    "`messageId` is no earlier message's, does not begin `_` and holds no colon",
  ),
  "compaction-behind": rule(
    "compaction",
    "`turn.compacted`",
    "`fromSeq <= toSeq < seq`",
  ),
} as const satisfies Readonly<Record<string, TransitionRule>>;

export type RuleId = keyof typeof TRANSITION_RULES;
