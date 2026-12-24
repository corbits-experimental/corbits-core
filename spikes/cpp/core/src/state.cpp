#include "corbits/state.hpp"

#include <algorithm>
#include <utility>

namespace corbits {
namespace {

std::optional<std::string> text(json::Value v, std::string_view key) {
  auto s = v.find_string(key);
  return s ? std::optional<std::string>(*s) : std::nullopt;
}

std::int64_t integer(json::Value v, std::string_view key) {
  auto m = v.find(key);
  auto i = m ? json::safe_integer(*m) : std::nullopt;
  return i.value_or(0);
}

json::Shared member(const Event& e, json::Value v, std::string_view key) {
  auto m = v.find(key);
  return m ? e.shared(*m) : json::Shared{};
}

// --- status ---

void started(RunState& s, const Event& e) {
  auto d = e.data();
  auto& st = s.status;
  st.status = RunStatus::running;
  st.run_id = std::string(e.run_id());
  st.started_id = std::string(e.id());
  st.director_ref = text(d, "directorRef");
  st.start_hash = text(d, "directorHash");
  st.trigger = member(e, d, "trigger");
  st.principal = text(d, "principal");
  st.labels = member(e, d, "labels");
  st.pool = text(d, "pool");
  if (d.find("scheduleToStartMs")) st.schedule_to_start_ms = integer(d, "scheduleToStartMs");
  st.started_at = std::string(e.at());
}

void ended(RunState& s, const Event& e, RunStatus status) {
  s.status.status = status;
  s.status.ended_at = std::string(e.at());
  s.status.output = member(e, e.data(), "output");
  s.status.error = member(e, e.data(), "error");
}

// --- steps ---

// Each event of a step writes its view anew, keeping the attempt where the
// event names none and the input its step.started gave.
StepView& rewrite(RunState& s, std::string_view step_id, bool keep_error) {
  auto it = s.steps.find(step_id);
  StepView fresh;
  fresh.step_id = std::string(step_id);
  fresh.first_seq = s.head;
  if (it == s.steps.end()) return s.steps.emplace(fresh.step_id, std::move(fresh)).first->second;
  fresh.attempt = it->second.attempt;
  fresh.first_seq = it->second.first_seq;
  fresh.input = std::move(it->second.input);
  if (keep_error) fresh.error = std::move(it->second.error);
  it->second = std::move(fresh);
  return it->second;
}

void step(RunState& s, const Event& e, Kernel k) {
  auto d = e.data();
  auto id = d.find_string("stepId").value_or("");
  switch (k) {
    case Kernel::step_started: {
      auto& v = rewrite(s, id, false);
      v.phase = StepPhase::running;
      v.attempt = integer(d, "attempt");
      v.input = member(e, d, "input");
      return;
    }
    case Kernel::step_completed: {
      auto& v = rewrite(s, id, false);
      v.phase = StepPhase::completed;
      v.attempt = integer(d, "attempt");
      v.output = member(e, d, "output");
      v.input_id = text(d, "inputId");
      v.settled_seq = e.seq();
      return;
    }
    case Kernel::step_failed: {
      auto& v = rewrite(s, id, false);
      v.routed_to = text(d, "routedTo");
      v.phase = v.routed_to ? StepPhase::routed : StepPhase::failed;
      v.attempt = integer(d, "attempt");
      v.error = member(e, d, "error");
      v.settled_seq = e.seq();
      return;
    }
    case Kernel::step_attempt_scheduled: {
      auto& v = rewrite(s, id, true);
      v.phase = StepPhase::scheduled;
      v.attempt = integer(d, "nextAttempt");
      v.timer_id = text(d, "timerId");
      return;
    }
    case Kernel::step_skipped: {
      auto& v = rewrite(s, id, false);
      v.phase = StepPhase::skipped;
      v.attempt = 0;
      v.by = text(d, "by");
      v.settled_seq = e.seq();
      return;
    }
    case Kernel::cancel_propagated: {
      // Only a step that has not settled is stopped.
      auto held = s.steps.find(id);
      if (held == s.steps.end() || settled(held->second.phase)) return;
      auto& v = rewrite(s, id, false);
      v.phase = StepPhase::cancelled;
      v.by = text(d, "by");
      v.settled_seq = e.seq();
      return;
    }
    default: return;
  }
}

// --- signals ---

bool pairs(const std::string& name_a, const std::optional<std::string>& corr_a, const std::string& name_b,
           const std::optional<std::string>& corr_b) {
  return name_a == name_b && corr_a == corr_b;
}

void awaited(RunState& s, const Event& e) {
  auto d = e.data();
  Await a{e.shared(d), text(d, "stepId"), text(d, "signalName").value_or(""), text(d, "correlationId")};
  auto& unmatched = s.signals.unmatched;
  auto it = std::find_if(unmatched.begin(), unmatched.end(), [&](const Signal& x) {
    return pairs(x.signal_name, x.correlation_id, a.signal_name, a.correlation_id);
  });
  if (it != unmatched.end()) {
    unmatched.erase(it);
  } else {
    s.signals.awaited.push_back(std::move(a));
  }
}

void abandoned(RunState& s, const Event& e) {
  auto d = e.data();
  auto step_id = text(d, "stepId");
  auto name = text(d, "signalName").value_or("");
  auto corr = text(d, "correlationId");
  auto& awaited = s.signals.awaited;
  auto it = std::find_if(awaited.begin(), awaited.end(), [&](const Await& a) {
    return a.step_id == step_id && pairs(a.signal_name, a.correlation_id, name, corr);
  });
  if (it != awaited.end()) awaited.erase(it);
}

void signal(RunState& s, const Event& e) {
  auto d = e.data();
  auto id = text(d, "signalId").value_or("");
  if (!s.signals.observed.insert(id).second) return;
  Signal sig{e.shared(d), text(d, "signalName").value_or(""), text(d, "correlationId")};
  auto& awaited = s.signals.awaited;
  auto it = std::find_if(awaited.begin(), awaited.end(), [&](const Await& a) {
    return pairs(a.signal_name, a.correlation_id, sig.signal_name, sig.correlation_id);
  });
  if (it != awaited.end()) {
    awaited.erase(it);
    return;
  }
  // A signal whose correlation id an await under another name holds was
  // meant for that await: misaddressed, it is dropped rather than kept.
  bool misaddressed = sig.correlation_id && std::any_of(awaited.begin(), awaited.end(), [&](const Await& a) {
                        return a.correlation_id == sig.correlation_id;
                      });
  if (!misaddressed) s.signals.unmatched.push_back(std::move(sig));
}

// --- timers ---

void timer_set(RunState& s, const Event& e) {
  auto d = e.data();
  auto id = text(d, "timerId").value_or("");
  std::erase_if(s.timers, [&](const TimerView& t) { return t.timer_id == id; });
  s.timers.push_back({id, text(d, "at").value_or(""), false});
}

void timer_fired(RunState& s, const Event& e) {
  auto id = e.data().find_string("timerId").value_or("");
  for (auto& t : s.timers) {
    if (t.timer_id == id) t.fired = true;
  }
  for (auto& [_, v] : s.steps) {
    if (v.phase == StepPhase::scheduled && v.timer_id == id) {
      v.phase = StepPhase::pending;
      v.timer_id.reset();
    }
  }
}

// --- conversation and usage ---

void compacted(RunState& s, const Event& e) {
  auto d = e.data();
  auto from = integer(d, "fromSeq");
  auto to = integer(d, "toSeq");
  // The summary takes the range's place, before the first turn at or after
  // `fromSeq`, under the range's last seq.
  std::vector<ConversationEntry> kept;
  kept.reserve(s.conversation.size());
  bool placed = false;
  auto place = [&] {
    if (std::exchange(placed, true)) return;
    if (auto turns = d.find("summary")) {
      for (auto t : turns->items()) kept.push_back({to, e.shared(t)});
    }
  };
  for (auto& entry : s.conversation) {
    if (entry.seq >= from) place();
    if (entry.seq < from || entry.seq > to) kept.push_back(std::move(entry));
  }
  place();
  s.conversation = std::move(kept);
}

TokenUsage read_usage(json::Value v) {
  TokenUsage u;
  for (std::size_t i = 0; i < u.counts.size(); ++i) {
    auto n = v.find(TokenUsage::kKeys[i]);
    u.counts[i] = n && n->is_number() ? n->number() : 0;
  }
  return u;
}

void usage_recorded(RunState& s, const Event& e) {
  auto d = e.data();
  auto source = d.find("source");
  auto usage = d.find("usage");
  if (!source || !usage) return;
  SourceUsage row{text(*source, "sourceId").value_or(""), text(*source, "model"), read_usage(*usage)};
  auto& rows = s.usage.by_source;
  auto it = std::find_if(rows.begin(), rows.end(),
                         [&](const SourceUsage& r) { return r.source_id == row.source_id && r.model == row.model; });
  if (it == rows.end()) {
    rows.push_back(row);
  } else {
    for (std::size_t i = 0; i < row.usage.counts.size(); ++i) it->usage.counts[i] += row.usage.counts[i];
  }
  s.usage.last = std::move(row);
}

// --- intents and outcomes ---

SidecarView* find_sidecar(RunState& s, std::string_view id) {
  auto it =
      std::find_if(s.isolation.begin(), s.isolation.end(), [&](const SidecarView& v) { return v.sidecar_id == id; });
  return it == s.isolation.end() ? nullptr : &*it;
}

void isolation_outcome(RunState& s, Kernel k, json::Value intent_input, json::Value result) {
  auto ok = result.find("ok");
  bool succeeded = ok && ok->is_bool() && ok->boolean();
  auto sidecar = find_sidecar(s, intent_input.find_string("sidecarId").value_or(""));
  if (succeeded) {
    auto output = result.find("output");
    if (!output) return;
    if (k == Kernel::outcome_isolation_start) {
      s.isolation.push_back(
          {text(*output, "sidecarId").value_or(""), text(*output, "publicKey").value_or(""), {}, SidecarStatus::live});
    } else if (k == Kernel::outcome_isolation_deliver && sidecar != nullptr) {
      sidecar->delivered[text(intent_input, "name").value_or("")] = text(*output, "envelopeHash").value_or("");
    }
    return;
  }
  if ((k == Kernel::outcome_isolation_deliver || k == Kernel::outcome_isolation_call) && sidecar != nullptr) {
    auto error = result.find("error");
    auto code = error ? error->find_string("code") : std::nullopt;
    if (code == "sidecar-lost" || code == "not-found") sidecar->status = SidecarStatus::lost;
  }
}

void outcome(RunState& s, const Event& e) {
  auto intent_id = e.intent_id().value_or("");
  auto it =
      std::find_if(s.in_flight.begin(), s.in_flight.end(), [&](const Event& x) { return x.intent_id() == intent_id; });
  auto result = e.data().find("result");
  const auto* k = e.kernel();
  if (k != nullptr && result) {
    auto ok = result->find("ok");
    bool succeeded = ok && ok->is_bool() && ok->boolean();
    if (k->id == Kernel::outcome_inference_complete) {
      if (succeeded) {
        if (s.usage.inferences == 0) s.usage.cycle_turns = 0;
        ++s.usage.inferences;
        s.usage.attempts = 0;
      } else {
        ++s.usage.attempts;
      }
    } else if (k->id == Kernel::outcome_tools_list && succeeded) {
      if (auto tools = result->find("output") ? result->find("output")->find("tools") : std::nullopt) {
        s.tools = e.shared(*tools);
      }
    } else if (k->op != nullptr && k->op->port == Port::isolation && it != s.in_flight.end()) {
      auto input = it->data().find("input");
      if (input) isolation_outcome(s, k->id, *input, *result);
    }
  }
  if (it != s.in_flight.end()) s.in_flight.erase(it);
}

void intent(RunState& s, const Event& e) {
  s.intent_ids.insert(std::string(e.intent_id().value_or("")));
  s.in_flight.push_back(e);
  if (e.is(Kernel::intent_isolation_stop)) {
    auto input = e.data().find("input");
    auto sidecar = input ? find_sidecar(s, input->find_string("sidecarId").value_or("")) : nullptr;
    if (sidecar != nullptr && sidecar->status == SidecarStatus::live) sidecar->status = SidecarStatus::stopped;
  }
}

bool calls_a_tool(json::Value turn) {
  auto content = turn.find("content");
  if (!content) return false;
  for (auto block : content->items()) {
    if (block.find_string("type") == "tool_call") return true;
  }
  return false;
}

void decision(RunState& s, const Event& e, Kernel k) {
  auto d = e.data();
  switch (k) {
    case Kernel::run_started: return started(s, e);
    case Kernel::director_resolved:
      if (auto hash = text(d, "directorHash"); hash != s.status.director_hash) {
        if (s.status.director_hash) {
          s.status.previous_hash = std::move(s.status.director_hash);
          s.status.replaced_seq = e.seq();
        }
        s.status.director_hash = std::move(hash);
      }
      s.status.modules = member(e, d, "modules");
      if (!s.status.modules.empty() && s.status.modules.value().size() == 0) s.status.modules = {};
      return;
    case Kernel::run_completed: return ended(s, e, RunStatus::completed);
    case Kernel::run_failed: return ended(s, e, RunStatus::failed);
    case Kernel::run_cancelled: return ended(s, e, RunStatus::cancelled);
    case Kernel::cancel_propagated:
    case Kernel::step_started:
    case Kernel::step_completed:
    case Kernel::step_failed:
    case Kernel::step_skipped:
    case Kernel::step_attempt_scheduled: return step(s, e, k);
    case Kernel::signal_awaited: return awaited(s, e);
    case Kernel::signal_abandoned: return abandoned(s, e);
    case Kernel::gate_opened:
      s.gates.push_back({text(d, "gateId").value_or(""), e.shared(d), std::string(e.at())});
      s.status.open_gates = static_cast<int>(s.gates.size());
      return;
    case Kernel::gate_cleared: {
      auto id = d.find_string("gateId").value_or("");
      std::erase_if(s.gates, [&](const GateView& g) { return g.gate_id == id; });
      s.status.open_gates = static_cast<int>(s.gates.size());
      return;
    }
    case Kernel::child_spawned: {
      auto id = text(d, "childRunId").value_or("");
      s.children[id] = ChildView{id, e.shared(d), false, {}, e.seq(), {}};
      return;
    }
    case Kernel::child_cancel_requested:
      if (auto it = s.children.find(d.find_string("childRunId").value_or("")); it != s.children.end()) {
        auto& child = it->second;
        auto input = member(e, d, "input");
        if (!child.cancel_requested || input.empty()) child.cancel_input = std::move(input);
        child.cancel_requested = true;
      }
      return;
    case Kernel::message_sent: s.messages.push_back({text(d, "messageId").value_or(""), e.shared(d)}); return;
    case Kernel::values_erased:
      // Only an erasure of every value marks the run erased.
      if (!d.find("values")) s.status.erased = std::string(e.at());
      return;
    case Kernel::turn_appended:
      if (auto turn = d.find("turn")) {
        s.conversation.push_back({e.seq(), e.shared(*turn)});
        bool assistant = turn->find_string("role") == "assistant";
        if (assistant) {
          ++s.usage.assistant_turns;
          ++s.usage.cycle_turns;
        }
        s.usage.resting = assistant && !calls_a_tool(*turn);
      }
      return;
    case Kernel::turn_compacted: return compacted(s, e);
    case Kernel::usage_recorded: return usage_recorded(s, e);
    case Kernel::timer_set: return timer_set(s, e);
    case Kernel::timer_cleared: {
      auto id = d.find_string("timerId").value_or("");
      std::erase_if(s.timers, [&](const TimerView& t) { return t.timer_id == id; });
      return;
    }
    default: return;
  }
}

void input(RunState& s, const Event& e) {
  const auto* k = e.kernel();
  if (k != nullptr && k->id == Kernel::input_refused) return;
  s.input_ids.insert(std::string(e.input_id().value_or("")));
  if (k == nullptr) return;
  auto d = e.data();
  switch (k->id) {
    case Kernel::input_signal: return signal(s, e);
    case Kernel::input_timer: return timer_fired(s, e);
    case Kernel::input_cancel:
      if (s.status.status == RunStatus::running && !s.status.cancel_requested) {
        s.status.cancel_requested =
            CancelRequest{text(d, "reason").value_or(""), text(d, "origin").value_or(""), text(d, "principal")};
      }
      return;
    case Kernel::input_child_ended:
      if (auto it = s.children.find(d.find_string("childRunId").value_or("")); it != s.children.end())
        it->second.end = member(e, d, "end");
      return;
    default: return;
  }
}

// Whether the event brings the run something from outside its own tree: an
// input, and not one the run itself or its node caused.
bool from_outside(const Event& e) {
  if (e.cls() != EventClass::input) return false;
  if (e.is_module() || e.is(Kernel::input_signal)) return true;
  if (!e.is(Kernel::input_message)) return false;
  auto message = e.data().find("message");
  return message && !message->find("fromRunId");
}

}  // namespace

bool settled(StepPhase p) {
  return p == StepPhase::completed || p == StepPhase::failed || p == StepPhase::routed || p == StepPhase::skipped ||
         p == StepPhase::cancelled;
}

void reduce(RunState& s, const Event& e) {
  s.head = e.seq();
  if (s.usage.resting && from_outside(e)) s.usage.cycle_turns = 0;
  switch (e.cls()) {
    case EventClass::intent: return intent(s, e);
    case EventClass::outcome: return outcome(s, e);
    case EventClass::input: return input(s, e);
    case EventClass::decision:
      if (const auto* k = e.kernel()) decision(s, e, k->id);
      return;
  }
}

std::optional<std::string_view> RunState::parent_run_id() const {
  if (status.trigger.empty() || status.trigger.value().find_string("type") != "parent") return std::nullopt;
  auto payload = status.trigger.value().find("payload");
  auto parent = payload ? payload->find_string("parentRunId") : std::nullopt;
  auto step = payload ? payload->find("stepId") : std::nullopt;
  auto input = payload ? payload->find("input") : std::nullopt;
  bool fits = parent && shape::is_id(*parent) && (!step || (step->is_string() && shape::is_id(step->string()))) &&
              input && input->find_string("ref");
  return fits ? parent : std::nullopt;
}

std::optional<GateView::Park> GateView::park() const {
  auto parked = data.empty() ? std::nullopt : data.value().find("parked");
  if (!parked) return std::nullopt;
  auto under = parked->find_string("directorHash");
  auto went_on = parked->find_string("wentOnHash");
  return under && went_on ? std::optional(Park{*under, *went_on}) : std::nullopt;
}

std::vector<const GateView*> RunState::parked_gates() const {
  auto under = replaced_hash();
  if (!under && status.director_hash) under = *status.director_hash;
  std::vector<const GateView*> out;
  for (const auto& gate : gates) {
    if (auto park = gate.park(); park && park->under == under) out.push_back(&gate);
  }
  return out;
}

std::optional<std::string_view> RunState::replaced_hash() const {
  if (status.replaced_seq == 0 || status.replaced_seq != head) return std::nullopt;
  return *status.previous_hash;
}

std::optional<std::string_view> RunState::went_on_under() const {
  for (const auto& gate : gates) {
    if (auto park = gate.park(); park && status.director_hash == park->under) return park->went_on;
  }
  return std::nullopt;
}

const Event* RunState::in_flight_intent(std::string_view intent_id) const {
  auto it =
      std::find_if(in_flight.begin(), in_flight.end(), [&](const Event& x) { return x.intent_id() == intent_id; });
  return it == in_flight.end() ? nullptr : &*it;
}

const TimerView* RunState::timer(std::string_view id) const {
  auto it = std::find_if(timers.begin(), timers.end(), [&](const TimerView& t) { return t.timer_id == id; });
  return it == timers.end() ? nullptr : &*it;
}

const GateView* RunState::gate(std::string_view id) const {
  auto it = std::find_if(gates.begin(), gates.end(), [&](const GateView& g) { return g.gate_id == id; });
  return it == gates.end() ? nullptr : &*it;
}

const SidecarView* RunState::sidecar(std::string_view id) const {
  auto it = std::find_if(isolation.begin(), isolation.end(), [&](const SidecarView& v) { return v.sidecar_id == id; });
  return it == isolation.end() ? nullptr : &*it;
}

std::string_view to_string(RunStatus s) {
  constexpr std::string_view kNames[] = {"pending", "running", "completed", "failed", "cancelled"};
  return kNames[static_cast<std::size_t>(s)];
}

std::string_view to_string(StepPhase p) {
  constexpr std::string_view kNames[] = {"pending", "running",   "completed", "failed",
                                         "routed",  "scheduled", "cancelled", "skipped"};
  return kNames[static_cast<std::size_t>(p)];
}

// --- writing ---

namespace {

std::string_view to_string(SidecarStatus s) {
  constexpr std::string_view kNames[] = {"live", "stopped", "lost"};
  return kNames[static_cast<std::size_t>(s)];
}

void optional(json::Writer& w, std::string_view key, const std::optional<std::string>& v) {
  if (v) w.key(key).string(*v);
}
void optional(json::Writer& w, std::string_view key, const json::Shared& v) {
  if (!v.empty()) w.key(key).value(v.value());
}

// An object's members but those named, written into the object open in `w`.
void members_but(json::Writer& w, json::Value v, std::initializer_list<std::string_view> skip) {
  for (auto m : v.members()) {
    if (std::find(skip.begin(), skip.end(), m.key) == skip.end()) w.key(m.key).value(m.value);
  }
}

void id_set(json::Writer& w, const std::unordered_set<std::string>& ids) {
  w.begin_object();
  for (const auto& id : ids) w.key(id).boolean(true);
  w.end_object();
}

void usage(json::Writer& w, const TokenUsage& u) {
  w.begin_object();
  for (std::size_t i = 0; i < u.counts.size(); ++i) w.key(TokenUsage::kKeys[i]).number(u.counts[i]);
  w.end_object();
}

void source(json::Writer& w, const SourceUsage& s) {
  w.key("sourceId").string(s.source_id);
  optional(w, "model", s.model);
}

void status(json::Writer& w, const StatusView& s) {
  w.begin_object();
  w.key("status").string(to_string(s.status));
  w.key("openGates").integer(s.open_gates);
  optional(w, "runId", s.run_id);
  optional(w, "startedId", s.started_id);
  optional(w, "directorRef", s.director_ref);
  optional(w, "directorHash", s.director_hash);
  optional(w, "startHash", s.start_hash);
  optional(w, "previousHash", s.previous_hash);
  optional(w, "modules", s.modules);
  optional(w, "trigger", s.trigger);
  optional(w, "principal", s.principal);
  optional(w, "labels", s.labels);
  optional(w, "pool", s.pool);
  if (s.schedule_to_start_ms) w.key("scheduleToStartMs").integer(*s.schedule_to_start_ms);
  optional(w, "startedAt", s.started_at);
  optional(w, "endedAt", s.ended_at);
  optional(w, "output", s.output);
  optional(w, "error", s.error);
  if (s.cancel_requested) {
    w.key("cancelRequested").begin_object();
    w.key("reason").string(s.cancel_requested->reason);
    w.key("origin").string(s.cancel_requested->origin);
    optional(w, "principal", s.cancel_requested->principal);
    w.end_object();
  }
  optional(w, "erased", s.erased);
  w.end_object();
}

void step_view(json::Writer& w, const StepView& v) {
  w.begin_object();
  w.key("stepId").string(v.step_id);
  w.key("phase").string(to_string(v.phase));
  w.key("attempt").integer(v.attempt);
  optional(w, "timerId", v.timer_id);
  optional(w, "input", v.input);
  optional(w, "output", v.output);
  optional(w, "inputId", v.input_id);
  optional(w, "error", v.error);
  optional(w, "routedTo", v.routed_to);
  optional(w, "by", v.by);
  if (v.settled_seq != 0) w.key("settledSeq").integer(v.settled_seq);
  w.end_object();
}

void child_view(json::Writer& w, const ChildView& c) {
  w.begin_object();
  members_but(w, c.spawned.value(), {});
  w.key("cancelRequested").boolean(c.cancel_requested);
  optional(w, "cancelInput", c.cancel_input);
  w.key("spawnedSeq").integer(c.spawned_seq);
  if (!c.end.empty()) members_but(w, c.end.value(), {});
  w.end_object();
}

}  // namespace

void write_state(json::Writer& w, const RunState& s) {
  w.begin_object();
  w.key("head").integer(s.head);
  w.key("inputIds");
  id_set(w, s.input_ids);
  w.key("intentIds");
  id_set(w, s.intent_ids);
  w.key("status");
  status(w, s.status);

  w.key("steps").begin_object();
  for (const auto& [id, v] : s.steps) {
    w.key(id);
    step_view(w, v);
  }
  w.end_object();

  w.key("conversation").begin_array();
  for (const auto& c : s.conversation) {
    w.begin_object().key("seq").integer(c.seq).key("turn").value(c.turn.value()).end_object();
  }
  w.end_array();

  w.key("inFlight").begin_array();
  for (const auto& e : s.in_flight) write_event(w, e);
  w.end_array();

  w.key("gates").begin_array();
  for (const auto& g : s.gates) {
    w.begin_object();
    members_but(w, g.data.value(), {});
    w.key("openedAt").string(g.opened_at);
    w.end_object();
  }
  w.end_array();

  w.key("signals").begin_object();
  w.key("awaited").begin_array();
  for (const auto& a : s.signals.awaited) w.value(a.data.value());
  w.end_array();
  w.key("unmatched").begin_array();
  for (const auto& u : s.signals.unmatched) {
    w.begin_object();
    members_but(w, u.data.value(), {"inputId", "sigs"});
    w.end_object();
  }
  w.end_array();
  w.key("observed");
  id_set(w, s.signals.observed);
  w.end_object();

  w.key("timers").begin_array();
  for (const auto& t : s.timers) {
    w.begin_object()
        .key("timerId")
        .string(t.timer_id)
        .key("at")
        .string(t.at)
        .key("fired")
        .boolean(t.fired)
        .end_object();
  }
  w.end_array();

  w.key("children").begin_object();
  for (const auto& [id, c] : s.children) {
    w.key(id);
    child_view(w, c);
  }
  w.end_object();

  w.key("messages").begin_array();
  for (const auto& m : s.messages) w.value(m.data.value());
  w.end_array();

  w.key("usage").begin_object();
  w.key("bySource").begin_array();
  for (const auto& r : s.usage.by_source) {
    w.begin_object();
    source(w, r);
    w.key("usage");
    usage(w, r.usage);
    w.end_object();
  }
  w.end_array();
  if (s.usage.last) {
    w.key("last").begin_object().key("usage");
    usage(w, s.usage.last->usage);
    w.key("source").begin_object();
    source(w, *s.usage.last);
    w.end_object().end_object();
  }
  w.key("inferences").integer(s.usage.inferences);
  w.key("attempts").integer(s.usage.attempts);
  w.key("assistantTurns").integer(s.usage.assistant_turns);
  w.key("cycleTurns").integer(s.usage.cycle_turns);
  w.key("resting").boolean(s.usage.resting);
  w.end_object();

  w.key("isolation").begin_array();
  for (const auto& v : s.isolation) {
    w.begin_object();
    w.key("sidecarId").string(v.sidecar_id);
    w.key("publicKey").string(v.public_key);
    w.key("delivered").begin_object();
    for (const auto& [name, hash] : v.delivered) w.key(name).string(hash);
    w.end_object();
    w.key("status").string(to_string(v.status));
    w.end_object();
  }
  w.end_array();

  w.key("tools");
  if (s.tools.empty()) {
    w.null();
  } else {
    w.value(s.tools.value());
  }
  w.end_object();
}

std::string to_json(const RunState& s) {
  std::string out;
  json::Writer w(out);
  write_state(w, s);
  return out;
}

}  // namespace corbits
