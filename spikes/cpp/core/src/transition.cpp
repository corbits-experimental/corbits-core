#include "intx/transition.hpp"

#include <algorithm>
#include <array>

namespace intx {
namespace {

using enum Kernel;

// --- what a rule judges ---

bool any(const RunState&, const Event&) {
  return true;
}
bool decisions(const RunState&, const Event& e) {
  return e.cls() == EventClass::decision;
}
bool intents(const RunState&, const Event& e) {
  return e.cls() == EventClass::intent;
}
bool outcomes(const RunState&, const Event& e) {
  return e.cls() == EventClass::outcome;
}
bool modules(const RunState&, const Event& e) {
  return e.is_module();
}
bool inputs_but_refused(const RunState&, const Event& e) {
  return e.cls() == EventClass::input && !e.is(input_refused);
}

template <Kernel... Ks>
bool kinds(const RunState&, const Event& e) {
  return (e.is(Ks) || ...);
}

bool has_by(const Event& e) {
  return e.data().find("by").has_value();
}

// Work a cancel stops; an intent after the end is ended-records-only's alone.
bool new_work(const RunState& s, const Event& e) {
  if (e.cls() == EventClass::intent) return !s.ended();
  return e.is(run_completed) || e.is(run_failed) || e.is(step_started) || e.is(step_skipped) || e.is(child_spawned) ||
         (e.is(cancel_propagated) && has_by(e));
}
bool cancelling(const RunState&, const Event& e) {
  return e.is(run_cancelled) || (e.is(cancel_propagated) && !has_by(e));
}

// --- helpers on the state and the event ---

std::string_view str(const Event& e, std::string_view key) {
  return e.data().find_string(key).value_or("");
}
std::optional<std::string_view> opt(const Event& e, std::string_view key) {
  return e.data().find_string(key);
}
std::int64_t num(const Event& e, std::string_view key) {
  auto v = e.data().find(key);
  return v ? json::safe_integer(*v).value_or(0) : 0;
}

const StepView* step_of(const RunState& s, std::string_view id) {
  auto it = s.steps.find(id);
  return it == s.steps.end() ? nullptr : &it->second;
}

bool settled(StepPhase p) {
  return p == StepPhase::completed || p == StepPhase::failed || p == StepPhase::routed || p == StepPhase::skipped ||
         p == StepPhase::cancelled;
}

std::string_view module_of(const Event& e) {
  const auto* m = std::get_if<ModuleKind>(&e.kind_of());
  return m == nullptr ? std::string_view{} : m->module;
}

std::string timer_input(std::string_view timer_id) {
  return "_timer-" + std::string(timer_id);
}

// --- what a rule requires ---

bool seq_follows_head(const RunState& s, const Event& e) {
  return e.seq() == s.head + 1;
}
bool run_started_first(const RunState&, const Event& e) {
  return e.seq() != 1 || e.is(run_started);
}
bool run_started_once(const RunState&, const Event& e) {
  return e.seq() == 1;
}
bool same_run(const RunState& s, const Event& e) {
  return !s.status.run_id || *s.status.run_id == e.run_id();
}

bool ended_records_only(const RunState& s, const Event& e) {
  if (!s.ended()) return true;
  if (e.cls() == EventClass::outcome || e.is(input_refused) || e.is(values_erased)) return true;
  if (!e.is(intent_isolation_stop)) return false;
  auto input = e.data().find("input");
  const auto* sidecar = input ? s.sidecar(input->find_string("sidecarId").value_or("")) : nullptr;
  return sidecar != nullptr && sidecar->status == SidecarStatus::live;
}

// A run no executor took in time is ended by the node before any director
// is resolved: failed, or cancelled after the
// input.cancel it records.
bool ends_unserved(const Event& e) {
  if (e.is(input_cancel)) return true;
  auto error = e.data().find("error");
  return e.is(run_failed) && error && error->find_string("code") == "schedule-to-start-exceeded";
}
// The node's two failures of a run no executor served say whether anything
// ran: schedule-to-start-exceeded only on a log of
// run.started alone, unserved-after-start never there.
bool unserved_codes(const RunState& s, const Event& e) {
  auto error = e.data().find("error");
  auto code = error ? error->find_string("code") : std::nullopt;
  bool at_start = s.head == 1;
  if (code == "schedule-to-start-exceeded") return at_start;
  if (code == "unserved-after-start") return !at_start;
  return true;
}
bool resolved_second(const RunState&, const Event& e) {
  return e.seq() != 2 || e.is(director_resolved) || ends_unserved(e);
}
bool resolved_names_director(const RunState& s, const Event& e) {
  return s.status.director_ref == str(e, "directorRef");
}
bool resolved_changes_hash(const RunState& s, const Event& e) {
  return s.status.director_hash != str(e, "directorHash");
}
// The node's values.erased is recorded, not decided, and takes no cause.
bool decision_caused(const RunState&, const Event& e) {
  return e.is(run_started) || e.is(values_erased) || e.causation_id().has_value();
}
bool known_kind(const RunState&, const Event& e) {
  return !std::holds_alternative<UnknownKind>(e.kind_of());
}

bool module_declared(const RunState& s, const Event& e) {
  if (s.status.modules.empty()) return false;
  auto name = module_of(e);
  for (auto m : s.status.modules.value().items()) {
    if (m.find_string("name") == name) return true;
  }
  return false;
}

// Whether each value is a value position of its event is the node's to
// judge, which reads that event.
bool erased_before(const RunState& s, const Event& e) {
  auto values = e.data().find("values");
  if (!values) return true;
  for (auto v : values->items()) {
    auto seq = v.find("seq");
    if (seq && json::safe_integer(*seq).value_or(0) > s.head) return false;
  }
  return true;
}

bool intent_id_unused(const RunState& s, const Event& e) {
  return !s.intent_ids.contains(std::string(e.intent_id().value_or("")));
}
bool outcome_in_flight(const RunState& s, const Event& e) {
  return s.in_flight_intent(e.intent_id().value_or("")) != nullptr;
}

bool outcome_same_op(const RunState& s, const Event& e) {
  const auto* intent = s.in_flight_intent(e.intent_id().value_or(""));
  constexpr std::string_view kIntent = "intent.", kOutcome = "outcome.";
  return intent->kind().substr(kIntent.size()) == e.kind().substr(kOutcome.size());
}

bool outcome_caused_by_intent(const RunState& s, const Event& e) {
  return e.causation_id() == s.in_flight_intent(e.intent_id().value_or(""))->id();
}

bool input_id_unused(const RunState& s, const Event& e) {
  return !s.input_ids.contains(std::string(e.input_id().value_or("")));
}

bool input_id_partition(const RunState&, const Event& e) {
  auto id = e.input_id().value_or("");
  if (e.is_module()) {
    auto prefix = std::string(module_of(e)) + ":";
    return id.size() > prefix.size() && id.starts_with(prefix);
  }
  if (id.find(':') != std::string_view::npos) return false;
  return e.is(input_timer) || !id.starts_with("_timer-");
}

bool signal_name_free(const RunState&, const Event& e) {
  auto kind = classify_kind(str(e, "signalName"));
  const auto* m = std::get_if<ModuleKind>(&kind);
  return m == nullptr || m->cls != EventClass::input;
}

bool timer_input_id(const RunState&, const Event& e) {
  return e.input_id() == timer_input(str(e, "timerId"));
}
bool timer_held_unfired(const RunState& s, const Event& e) {
  const auto* t = s.timer(str(e, "timerId"));
  return t != nullptr && !t->fired;
}

bool cancel_not_requested(const RunState& s, const Event&) {
  return !s.status.cancel_requested;
}
bool cancel_was_requested(const RunState& s, const Event&) {
  return s.status.cancel_requested.has_value();
}

bool start_first_attempt(const RunState& s, const Event& e) {
  return step_of(s, str(e, "stepId")) != nullptr || num(e, "attempt") == 1;
}
bool start_from_pending(const RunState& s, const Event& e) {
  const auto* v = step_of(s, str(e, "stepId"));
  return v == nullptr || v->phase == StepPhase::pending;
}
bool start_scheduled_attempt(const RunState& s, const Event& e) {
  const auto* v = step_of(s, str(e, "stepId"));
  return v == nullptr || v->attempt == num(e, "attempt");
}

bool step_known(const RunState& s, const Event& e) {
  return step_of(s, str(e, "stepId")) != nullptr;
}
bool settle_running(const RunState& s, const Event& e) {
  return step_of(s, str(e, "stepId"))->phase == StepPhase::running;
}
bool settle_attempt(const RunState& s, const Event& e) {
  return step_of(s, str(e, "stepId"))->attempt == num(e, "attempt");
}

bool taken_input_held(const RunState& s, const Event& e) {
  auto id = opt(e, "inputId");
  return !id || s.input_ids.contains(std::string(*id));
}
bool taken_input_free(const RunState& s, const Event& e) {
  auto id = opt(e, "inputId");
  if (!id) return true;
  auto step_id = str(e, "stepId");
  return std::none_of(s.steps.begin(), s.steps.end(),
                      [&](const auto& kv) { return kv.first != step_id && kv.second.input_id == *id; });
}

bool retry_unsettled_or_failed(const RunState& s, const Event& e) {
  auto phase = step_of(s, str(e, "stepId"))->phase;
  return !settled(phase) || phase == StepPhase::failed;
}
bool retry_later_attempt(const RunState& s, const Event& e) {
  return num(e, "nextAttempt") > step_of(s, str(e, "stepId"))->attempt;
}

bool skip_unseen(const RunState& s, const Event& e) {
  return step_of(s, str(e, "stepId")) == nullptr;
}
bool skip_by_settled(const RunState& s, const Event& e) {
  auto by = opt(e, "by");
  if (!by) return true;
  const auto* v = step_of(s, *by);
  return v != nullptr && (v->phase == StepPhase::skipped || v->phase == StepPhase::routed ||
                          v->phase == StepPhase::completed || v->phase == StepPhase::failed);
}
bool stop_live_step(const RunState& s, const Event& e) {
  const auto* v = step_of(s, str(e, "stepId"));
  return v != nullptr && !settled(v->phase);
}
bool stop_by_settled(const RunState& s, const Event& e) {
  auto by = opt(e, "by");
  if (!by) return true;
  const auto* v = step_of(s, *by);
  return v != nullptr && (v->phase == StepPhase::completed || v->phase == StepPhase::failed);
}

bool timer_set_unspent(const RunState& s, const Event& e) {
  return !s.input_ids.contains(timer_input(str(e, "timerId")));
}
bool timer_clear_set(const RunState& s, const Event& e) {
  return s.timer(str(e, "timerId")) != nullptr;
}

bool signal_step_known(const RunState& s, const Event& e) {
  auto id = opt(e, "stepId");
  return !id || step_of(s, *id) != nullptr;
}
bool abandon_matches_await(const RunState& s, const Event& e) {
  auto step_id = opt(e, "stepId");
  auto name = str(e, "signalName");
  auto corr = opt(e, "correlationId");
  bool has_await = false;
  for (const auto& a : s.signals.awaited) {
    if (a.step_id != step_id) continue;
    has_await = true;
    if (a.signal_name == name && a.correlation_id == corr) return true;
  }
  return !has_await;
}

bool gate_new(const RunState& s, const Event& e) {
  return s.gate(str(e, "gateId")) == nullptr;
}
bool gate_open(const RunState& s, const Event& e) {
  return s.gate(str(e, "gateId")) != nullptr;
}
bool child_new(const RunState& s, const Event& e) {
  return !s.children.contains(str(e, "childRunId"));
}
bool child_known(const RunState& s, const Event& e) {
  return s.children.contains(str(e, "childRunId"));
}
bool child_ends_once(const RunState& s, const Event& e) {
  auto it = s.children.find(str(e, "childRunId"));
  return it == s.children.end() || it->second.end.empty();
}
bool compaction_behind(const RunState&, const Event& e) {
  auto from = num(e, "fromSeq"), to = num(e, "toSeq");
  return from <= to && to < e.seq();
}

// The rules in their order.
constexpr std::array kRules = {
    Rule{"seq-follows-head", "sequence", "seq is the head plus one", any, seq_follows_head},
    Rule{"run-started-first", "phase", "the event at seq 1 is run.started", any, run_started_first},
    Rule{"run-started-once", "phase", "run.started only at seq 1", kinds<run_started>, run_started_once},
    Rule{"same-run", "run-id", "runId is the run's, as run.started named it", any, same_run},
    Rule{"ended-records-only", "terminal-phase",
         "after a terminal event only outcomes, input.refused, values.erased and an intent.isolation.stop of a live "
         "sidecar",
         any, ended_records_only},
    Rule{"unserved-codes", "phase",
         "schedule-to-start-exceeded only at seq 2, where the log is run.started alone; unserved-after-start never "
         "at seq 2",
         kinds<run_failed>, unserved_codes},
    Rule{"resolved-second", "phase",
         "the event at seq 2 is director.resolved, or the node's end of a start no executor took: run.failed "
         "schedule-to-start-exceeded, or the input.cancel it records",
         any, resolved_second},
    Rule{"resolved-names-director", "director", "directorRef is run.started's", kinds<director_resolved>,
         resolved_names_director},
    Rule{"resolved-changes-hash", "director", "directorHash differs from the status view's", kinds<director_resolved>,
         resolved_changes_hash},
    Rule{"decision-caused", "causation", "causationId is present", decisions, decision_caused},
    Rule{"known-kind", "unknown-kind", "the kind is the kernel's or spelled as a module's", any, known_kind},
    Rule{"module-declared", "undeclared-module", "the latest director.resolved declares the kind's module", modules,
         module_declared},
    Rule{"erased-before", "erasure", "each of values names an event before it", kinds<values_erased>, erased_before},
    Rule{"intent-id-unused", "duplicate-intent", "intentId is in no earlier intent of the run", intents,
         intent_id_unused},
    Rule{"outcome-in-flight", "unknown-intent", "intentId names an intent in flight", outcomes, outcome_in_flight},
    Rule{"outcome-same-op", "unknown-intent", "that intent is of the outcome's port and op", outcomes, outcome_same_op},
    Rule{"outcome-caused-by-intent", "causation", "causationId is that intent's event id", outcomes,
         outcome_caused_by_intent},
    Rule{"input-id-unused", "duplicate-input", "inputId is in no earlier input of the run", inputs_but_refused,
         input_id_unused},
    Rule{"input-id-partition", "input-id",
         "a module input's inputId begins <module>: and goes on; a kernel input's holds no colon, and only "
         "input.timer's begins _timer-",
         inputs_but_refused, input_id_partition},
    Rule{"signal-name-free", "signal-name", "signalName is not spelled as a module input's kind", kinds<input_signal>,
         signal_name_free},
    Rule{"timer-input-id", "timer", "inputId is _timer-<timerId>", kinds<input_timer>, timer_input_id},
    Rule{"timer-held-unfired", "timer", "the timers view holds the timer, unfired", kinds<input_timer>,
         timer_held_unfired},
    Rule{"cancel-stops-new-work", "phase", "no input.cancel came before", new_work, cancel_not_requested},
    Rule{"cancel-requested", "phase", "an input.cancel came before", cancelling, cancel_was_requested},
    Rule{"start-first-attempt", "attempt", "a step the steps view does not hold starts at attempt 1",
         kinds<step_started>, start_first_attempt},
    Rule{"start-from-pending", "step-already-started", "a step the steps view holds is pending", kinds<step_started>,
         start_from_pending},
    Rule{"start-scheduled-attempt", "attempt", "a pending step starts at the attempt it was scheduled for",
         kinds<step_started>, start_scheduled_attempt},
    Rule{"settle-known-step", "unknown-step", "the steps view holds the step", kinds<step_completed, step_failed>,
         step_known},
    Rule{"settle-running", "step-phase", "the step is running", kinds<step_completed, step_failed>, settle_running},
    Rule{"settle-attempt", "attempt", "attempt is the step's", kinds<step_completed, step_failed>, settle_attempt},
    Rule{"taken-input-held", "unknown-input", "an inputId given names an input the log holds",
         kinds<step_completed, step_failed>, taken_input_held},
    Rule{"taken-input-free", "input-taken", "no other step took that input", kinds<step_completed, step_failed>,
         taken_input_free},
    Rule{"retry-known-step", "unknown-step", "the steps view holds the step", kinds<step_attempt_scheduled>,
         step_known},
    Rule{"retry-unsettled-or-failed", "step-phase", "the step has not settled, or failed",
         kinds<step_attempt_scheduled>, retry_unsettled_or_failed},
    Rule{"retry-later-attempt", "attempt", "nextAttempt is greater than the step's attempt",
         kinds<step_attempt_scheduled>, retry_later_attempt},
    Rule{"retry-timer-set", "timer", "the timers view holds timerId, unfired", kinds<step_attempt_scheduled>,
         timer_held_unfired},
    Rule{"skip-unseen", "step-phase", "the steps view does not hold the step", kinds<step_skipped>, skip_unseen},
    Rule{"skip-by-settled", "step-phase", "a by given is a step that is skipped, routed, completed or failed",
         kinds<step_skipped>, skip_by_settled},
    Rule{"stop-live-step", "step-phase", "the steps view holds the step and it has not settled",
         kinds<cancel_propagated>, stop_live_step},
    Rule{"stop-by-settled", "step-phase", "a by given is a step that is completed or failed", kinds<cancel_propagated>,
         stop_by_settled},
    Rule{"timer-set-unspent", "timer", "the timer has not fired: _timer-<timerId> is in no earlier input",
         kinds<timer_set>, timer_set_unspent},
    Rule{"timer-clear-set", "timer", "the timers view holds the timer", kinds<timer_cleared>, timer_clear_set},
    Rule{"signal-step-known", "unknown-step", "a stepId given is one the steps view holds",
         kinds<signal_awaited, signal_abandoned>, signal_step_known},
    Rule{"abandon-matches-await", "signal", "when the step has an await, one has the same signalName and correlationId",
         kinds<signal_abandoned>, abandon_matches_await},
    Rule{"gate-opened-once", "duplicate-gate", "the gates view does not hold the gate", kinds<gate_opened>, gate_new},
    Rule{"gate-open", "unknown-gate", "the gates view holds the gate", kinds<gate_cleared, input_answer>, gate_open},
    Rule{"child-new", "child-already-spawned", "the children view does not hold the child", kinds<child_spawned>,
         child_new},
    Rule{"child-known", "unknown-child", "the children view holds the child",
         kinds<child_cancel_requested, input_child_ended>, child_known},
    Rule{"child-ends-once", "child-ended", "the child has no status in the children view", kinds<input_child_ended>,
         child_ends_once},
    Rule{"compaction-behind", "compaction", "fromSeq <= toSeq < seq", kinds<turn_compacted>, compaction_behind},
};

// What the event is about, for its refusal's message: its first id.
std::string subject(const Event& e) {
  for (std::string_view key : {"stepId", "gateId", "timerId", "childRunId", "intentId", "inputId"}) {
    if (auto v = opt(e, key)) return " (" + std::string(key) + " " + std::string(*v) + ")";
  }
  return "";
}

}  // namespace

std::span<const Rule> transition_rules() {
  return kRules;
}

std::optional<Failure> validate_transition(const RunState& state, const Event& event) {
  for (const auto& rule : kRules) {
    if (rule.judges(state, event) && !rule.holds(state, event)) {
      Failure f;
      f.message = std::string(event.kind()) + " at seq " + std::to_string(event.seq()) + subject(event) + " breaks " +
                  std::string(rule.id) + ": " + std::string(rule.requires_);
      f.code = std::string(rule.code);
      f.rule = std::string(rule.id);
      return f;
    }
  }
  return std::nullopt;
}

}  // namespace intx
