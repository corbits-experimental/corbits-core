#include "corbits/transition.hpp"

#include <algorithm>
#include <array>
#include <initializer_list>
#include <string>

namespace corbits {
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

// The answer of a call in flight needs no module declared: code that dropped
// the module may have taken the run over since, and nothing else could end it.
bool module_declared(const RunState& s, const Event& e) {
  if (e.cls() == EventClass::outcome && s.in_flight_intent(e.intent_id().value_or("")) != nullptr) return true;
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
  auto name = str(e, "signalName");
  return name != kernel(input_message).name && !shape::is_input_kind(name);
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

// A message goes to the run's parent, when it has one, or to a child that
// has not ended.
bool message_receiver(const RunState& s, const Event& e) {
  auto to = str(e, "to");
  if (to == "parent") return s.parent_run_id().has_value();
  auto child = s.children.find(to);
  return child != s.children.end() && child->second.end.empty();
}
bool message_sent_before(const RunState& s, std::string_view id) {
  return std::any_of(s.messages.begin(), s.messages.end(), [&](const SentMessage& m) { return m.message_id == id; });
}
// Under an id of its own that no input of its receiver's node or modules
// could hold.
bool message_id_free(const RunState& s, const Event& e) {
  auto id = str(e, "messageId");
  return !message_sent_before(s, id) && !id.starts_with('_') && id.find(':') == std::string_view::npos;
}

// --- how a rule refuses ---

using Text = std::string;

Text cat(std::initializer_list<std::string_view> parts) {
  Text out;
  for (auto p : parts) out += p;
  return out;
}
Text no(std::int64_t n) {
  return std::to_string(n);
}
std::string_view phase_name(const RunState& s, std::string_view step_id) {
  const auto* v = step_of(s, step_id);
  return v == nullptr ? "not in the log" : to_string(v->phase);
}

namespace say {

using S = const RunState&;
using E = const Event&;

Text seq_follows_head(S s, E e) {
  return cat({"seq ", no(e.seq()), " does not follow head ", no(s.head)});
}
Text before_start(S, E e) {
  return cat({e.kind(), " before run.started"});
}
Text started_again(S, E) {
  return "run.started after the run began";
}
Text same_run(S, E e) {
  return cat({"event for run ", e.run_id(), " in another run's log"});
}
Text after_end(S s, E e) {
  return cat({e.kind(), " after run ", to_string(s.status.status)});
}
Text unserved(S, E e) {
  if (e.data().find("error")->find_string("code") == "unserved-after-start") {
    return "run.failed unserved-after-start at seq 2: nothing ran, so the run fails schedule-to-start-exceeded";
  }
  return cat({"run.failed schedule-to-start-exceeded at seq ", no(e.seq()),
              ": an executor appended after run.started, so the run fails unserved-after-start"});
}
Text before_resolved(S, E e) {
  return cat({e.kind(), " before director.resolved"});
}
Text other_director(S, E e) {
  return cat({"director.resolved names ", str(e, "directorRef"), ", not the run's director"});
}
Text same_hash(S, E) {
  return "director.resolved repeats the current hash";
}
Text uncaused(S, E e) {
  return cat({e.kind(), " names no cause"});
}
Text unknown_kind(S, E e) {
  return cat({e.kind(), " is no kind"});
}
Text undeclared(S, E e) {
  return cat({e.kind(), ": the run's director declares no module ", module_of(e)});
}
Text erased_ahead(S s, E e) {
  for (auto v : e.data().find("values")->items()) {
    auto seq = v.find("seq");
    auto n = seq ? json::safe_integer(*seq).value_or(0) : 0;
    if (n > s.head) return cat({"values.erased names seq ", no(n), ", past head ", no(s.head)});
  }
  return {};
}
Text intent_used(S, E e) {
  return cat({"intent ", str(e, "intentId"), " is already in the log"});
}
Text not_in_flight(S, E e) {
  return cat({"no intent ", str(e, "intentId"), " in flight"});
}
Text other_op(S s, E e) {
  return cat({e.kind(), " answers ", s.in_flight_intent(str(e, "intentId"))->kind()});
}
Text other_cause(S s, E e) {
  return cat({"outcome must be caused by event ", s.in_flight_intent(str(e, "intentId"))->id()});
}
Text input_used(S, E e) {
  return cat({"input ", str(e, "inputId"), " already appended"});
}
Text input_partition(S, E e) {
  auto id = str(e, "inputId");
  if (e.is_module()) return cat({e.kind(), " must have an input id that begins ", module_of(e), ":"});
  if (id.find(':') != std::string_view::npos) {
    return cat({e.kind(), " has input id ", id, ": a colon belongs to a module's ids"});
  }
  return cat({e.kind(), " has input id ", id, ", which belongs to a timer"});
}
Text signal_name(S, E e) {
  return cat({"input.signal named ", str(e, "signalName"), ": that name awaits another input"});
}
Text timer_input_id(S, E e) {
  return cat({"input.timer must have input id ", timer_input(str(e, "timerId"))});
}
Text timer_unheld(S, E e) {
  return cat({"input.timer: timer ", str(e, "timerId"), " is not set or has fired"});
}
Text after_cancel(S, E e) {
  return cat({e.kind(), " after cancellation was requested"});
}
Text without_cancel(S, E e) {
  return cat({e.kind(), " without a cancellation request"});
}
Text first_attempt(S, E e) {
  return cat({"step ", str(e, "stepId"), " has not started: its first attempt is 1"});
}
Text step_is(S s, E e) {
  return cat({"step ", str(e, "stepId"), " is ", phase_name(s, str(e, "stepId"))});
}
Text scheduled_for(S s, E e) {
  auto id = str(e, "stepId");
  return cat({"step ", id, " is scheduled for attempt ", no(step_of(s, id)->attempt)});
}
Text unknown_step(S, E e) {
  return cat({"unknown step ", str(e, "stepId")});
}
Text not_running(S s, E e) {
  return cat({e.kind(), " for step in phase ", phase_name(s, str(e, "stepId"))});
}
Text on_attempt(S s, E e) {
  auto id = str(e, "stepId");
  return cat({"step ", id, " is on attempt ", no(step_of(s, id)->attempt)});
}
Text took_none(S, E e) {
  return cat({"step ", str(e, "stepId"), " took no input ", str(e, "inputId")});
}
Text input_taken(S s, E e) {
  auto id = str(e, "inputId");
  for (const auto& [step_id, v] : s.steps) {
    if (v.input_id == id) return cat({"input ", id, " was taken by step ", step_id});
  }
  return {};
}
Text no_retry(S s, E e) {
  auto id = str(e, "stepId");
  return cat({"cannot retry step ", id, " from ", phase_name(s, id)});
}
Text attempt_behind(S s, E e) {
  return cat({"attempt ", no(num(e, "nextAttempt")), " does not follow ", no(step_of(s, str(e, "stepId"))->attempt)});
}
Text retry_timer(S, E e) {
  return cat({"timer ", str(e, "timerId"), " is not set or has fired"});
}
Text no_skip(S s, E e) {
  auto id = str(e, "stepId");
  return cat({"cannot skip step ", id, ": it is ", phase_name(s, id)});
}
Text skipped_by(S s, E e) {
  auto by = str(e, "by");
  return cat({"step ", str(e, "stepId"), " is skipped by ", by, ", which is ", phase_name(s, by)});
}
Text no_stop(S s, E e) {
  auto id = str(e, "stepId");
  return cat({"cannot stop step ", id, ": it is ", phase_name(s, id)});
}
Text stopped_by(S s, E e) {
  auto by = str(e, "by");
  return cat({"step ", str(e, "stepId"), " is stopped by ", by, ", which is ", phase_name(s, by)});
}
Text timer_spent(S, E e) {
  return cat({"timer ", str(e, "timerId"), " has already fired"});
}
Text timer_unset(S, E e) {
  return cat({"timer ", str(e, "timerId"), " is not set"});
}
Text other_await(S, E e) {
  return cat({"signal.abandoned does not match step ", str(e, "stepId"), "'s await"});
}
Text gate_twice(S, E e) {
  return cat({"gate ", str(e, "gateId"), " is already open"});
}
Text gate_closed(S, E e) {
  return cat({"gate ", str(e, "gateId"), " is not open"});
}
Text child_twice(S, E e) {
  return cat({"child ", str(e, "childRunId"), " already spawned"});
}
Text unknown_child(S, E e) {
  return cat({"unknown child ", str(e, "childRunId")});
}
Text child_ended(S, E e) {
  return cat({"child ", str(e, "childRunId"), " has ended"});
}
Text range_ahead(S, E e) {
  return cat({"range [", no(num(e, "fromSeq")), ", ", no(num(e, "toSeq")), "] is not behind seq ", no(e.seq())});
}
Text no_receiver(S, E e) {
  return cat({"message.sent to ", str(e, "to"), ", which is no parent of the run and no child still running"});
}
Text message_id(S s, E e) {
  auto id = str(e, "messageId");
  if (message_sent_before(s, id)) return cat({"message ", id, " is already sent"});
  return cat({"message id ", id, ": an id beginning _ or holding a colon is another's"});
}

}  // namespace say

// The rules in their order: what each judges, what it requires and how it
// refuses.
constexpr std::array kRules = {
    Rule{"seq-follows-head", "sequence", any, seq_follows_head, say::seq_follows_head},
    Rule{"run-started-first", "phase", any, run_started_first, say::before_start},
    Rule{"run-started-once", "phase", kinds<run_started>, run_started_once, say::started_again},
    Rule{"same-run", "run-id", any, same_run, say::same_run},
    Rule{"ended-records-only", "terminal-phase", any, ended_records_only, say::after_end},
    Rule{"unserved-codes", "phase", kinds<run_failed>, unserved_codes, say::unserved},
    Rule{"resolved-second", "phase", any, resolved_second, say::before_resolved},
    Rule{"resolved-names-director", "director", kinds<director_resolved>, resolved_names_director, say::other_director},
    Rule{"resolved-changes-hash", "director", kinds<director_resolved>, resolved_changes_hash, say::same_hash},
    Rule{"decision-caused", "causation", decisions, decision_caused, say::uncaused},
    Rule{"known-kind", "unknown-kind", any, known_kind, say::unknown_kind},
    Rule{"module-declared", "undeclared-module", modules, module_declared, say::undeclared},
    Rule{"erased-before", "erasure", kinds<values_erased>, erased_before, say::erased_ahead},
    Rule{"intent-id-unused", "duplicate-intent", intents, intent_id_unused, say::intent_used},
    Rule{"outcome-in-flight", "unknown-intent", outcomes, outcome_in_flight, say::not_in_flight},
    Rule{"outcome-same-op", "unknown-intent", outcomes, outcome_same_op, say::other_op},
    Rule{"outcome-caused-by-intent", "causation", outcomes, outcome_caused_by_intent, say::other_cause},
    Rule{"input-id-unused", "duplicate-input", inputs_but_refused, input_id_unused, say::input_used},
    Rule{"input-id-partition", "input-id", inputs_but_refused, input_id_partition, say::input_partition},
    Rule{"signal-name-free", "signal-name", kinds<input_signal>, signal_name_free, say::signal_name},
    Rule{"timer-input-id", "timer", kinds<input_timer>, timer_input_id, say::timer_input_id},
    Rule{"timer-held-unfired", "timer", kinds<input_timer>, timer_held_unfired, say::timer_unheld},
    Rule{"cancel-stops-new-work", "phase", new_work, cancel_not_requested, say::after_cancel},
    Rule{"cancel-requested", "phase", cancelling, cancel_was_requested, say::without_cancel},
    Rule{"start-first-attempt", "attempt", kinds<step_started>, start_first_attempt, say::first_attempt},
    Rule{"start-from-pending", "step-already-started", kinds<step_started>, start_from_pending, say::step_is},
    Rule{"start-scheduled-attempt", "attempt", kinds<step_started>, start_scheduled_attempt, say::scheduled_for},
    Rule{"settle-known-step", "unknown-step", kinds<step_completed, step_failed>, step_known, say::unknown_step},
    Rule{"settle-running", "step-phase", kinds<step_completed, step_failed>, settle_running, say::not_running},
    Rule{"settle-attempt", "attempt", kinds<step_completed, step_failed>, settle_attempt, say::on_attempt},
    Rule{"taken-input-held", "unknown-input", kinds<step_completed>, taken_input_held, say::took_none},
    Rule{"taken-input-free", "input-taken", kinds<step_completed, step_failed>, taken_input_free, say::input_taken},
    Rule{"retry-known-step", "unknown-step", kinds<step_attempt_scheduled>, step_known, say::unknown_step},
    Rule{"retry-unsettled-or-failed", "step-phase", kinds<step_attempt_scheduled>, retry_unsettled_or_failed,
         say::no_retry},
    Rule{"retry-later-attempt", "attempt", kinds<step_attempt_scheduled>, retry_later_attempt, say::attempt_behind},
    Rule{"retry-timer-set", "timer", kinds<step_attempt_scheduled>, timer_held_unfired, say::retry_timer},
    Rule{"skip-unseen", "step-phase", kinds<step_skipped>, skip_unseen, say::no_skip},
    Rule{"skip-by-settled", "step-phase", kinds<step_skipped>, skip_by_settled, say::skipped_by},
    Rule{"stop-live-step", "step-phase", kinds<cancel_propagated>, stop_live_step, say::no_stop},
    Rule{"stop-by-settled", "step-phase", kinds<cancel_propagated>, stop_by_settled, say::stopped_by},
    Rule{"timer-set-unspent", "timer", kinds<timer_set>, timer_set_unspent, say::timer_spent},
    Rule{"timer-clear-set", "timer", kinds<timer_cleared>, timer_clear_set, say::timer_unset},
    Rule{"signal-step-known", "unknown-step", kinds<signal_awaited, signal_abandoned>, signal_step_known,
         say::unknown_step},
    Rule{"abandon-matches-await", "signal", kinds<signal_abandoned>, abandon_matches_await, say::other_await},
    Rule{"gate-opened-once", "duplicate-gate", kinds<gate_opened>, gate_new, say::gate_twice},
    Rule{"gate-open", "unknown-gate", kinds<gate_cleared, input_answer>, gate_open, say::gate_closed},
    Rule{"child-new", "child-already-spawned", kinds<child_spawned>, child_new, say::child_twice},
    Rule{"child-known", "unknown-child", kinds<child_cancel_requested, input_child_ended>, child_known,
         say::unknown_child},
    Rule{"child-ends-once", "child-ended", kinds<input_child_ended>, child_ends_once, say::child_ended},
    Rule{"compaction-behind", "compaction", kinds<turn_compacted>, compaction_behind, say::range_ahead},
    Rule{"message-receiver", "message-receiver", kinds<message_sent>, message_receiver, say::no_receiver},
    Rule{"message-id-free", "message-id", kinds<message_sent>, message_id_free, say::message_id},
};

}  // namespace

std::span<const Rule> transition_rules() {
  return kRules;
}

std::optional<Failure> validate_transition(const RunState& state, const Event& event) {
  for (const auto& rule : kRules) {
    if (rule.judges(state, event) && !rule.holds(state, event)) {
      Failure f;
      f.message = rule.says(state, event);
      f.code = std::string(rule.code);
      f.rule = std::string(rule.id);
      return f;
    }
  }
  return std::nullopt;
}

}  // namespace corbits
