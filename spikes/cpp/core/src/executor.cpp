#include "intx/executor.hpp"

#include <algorithm>
#include <charconv>
#include <map>
#include <optional>
#include <string>
#include <vector>

#include "intx/shapes.hpp"
#include "intx/transition.hpp"

namespace intx {

std::string fnv1a64_hex(std::string_view text) {
  constexpr char kHex[] = "0123456789abcdef";
  auto h = fnv1a64(text);
  std::string out(16, '0');
  for (int i = 15; i >= 0; --i, h >>= 4) out[static_cast<std::size_t>(i)] = kHex[h & 0xF];
  return out;
}

std::string_view to_string(RunOutcome o) {
  constexpr std::string_view kNames[] = {"done", "idle", "busy", "lost", "unresolved", "refused"};
  return kNames[static_cast<std::size_t>(o)];
}

// What every run of one executor shares.
struct Executor::Shared {
  ExecutorOptions options;
  // Sealed envelopes by hash, for the life of the executor: secret material
  // that never reaches the log.
  std::map<std::string, std::string, std::less<>> envelopes;
  CallId next_call = 1;
  std::vector<std::shared_ptr<Task>> tasks;
  bool stopped = false;
};

namespace {

constexpr std::size_t kPullMax = 32;

std::string joined(const Issues& issues) {
  std::string out;
  for (const auto& i : issues) {
    if (!out.empty()) out += "; ";
    out += i;
  }
  return out;
}

void write_failure(json::Writer& w, const Failure& f) {
  w.begin_object();
  w.key("message").string(f.message);
  if (f.code) w.key("code").string(*f.code);
  if (f.retryable) w.key("retryable").boolean(*f.retryable);
  if (f.retry_after_ms) w.key("retryAfterMs").number(*f.retry_after_ms);
  if (f.rule) w.key("rule").string(*f.rule);
  w.end_object();
}

std::string failed_result(const Failure& f) {
  std::string out;
  json::Writer w(out);
  w.begin_object().key("ok").boolean(false).key("error");
  write_failure(w, f);
  w.end_object();
  return out;
}

Failure coded(std::string_view code, std::string message) {
  Failure f;
  f.message = std::move(message);
  f.code = std::string(code);
  return f;
}

// The value at JSON pointer `pointer` under `v`, if there is one.
std::optional<json::Value> at_pointer(json::Value v, std::string_view pointer) {
  while (!pointer.empty()) {
    if (pointer.front() != '/') return std::nullopt;
    pointer.remove_prefix(1);
    auto end = std::min(pointer.find('/'), pointer.size());
    std::string token;
    for (std::size_t i = 0; i < end; ++i) {
      bool escaped = pointer[i] == '~' && i + 1 < end;
      token += escaped ? (pointer[i + 1] == '1' ? '/' : '~') : pointer[i];
      i += escaped ? 1 : 0;
    }
    pointer.remove_prefix(end);
    std::optional<json::Value> next;
    if (v.is_object()) {
      next = v.find(token);
    } else if (v.is_array()) {
      std::size_t index = 0;
      auto [rest, ec] = std::from_chars(token.data(), token.data() + token.size(), index);
      if (ec != std::errc{} || rest != token.data() + token.size()) return std::nullopt;
      for (auto item : v.items()) {
        if (index-- == 0) {
          next = item;
          break;
        }
      }
    }
    if (!next) return std::nullopt;
    v = *next;
  }
  return v;
}

// Each value an event or an input as stored holds in a blob instead of in
// place, as `<path> <blob>`: a `blobs` entry with no
// mediaType whose position still holds the empty value. The core reads no
// blob store: its log store and inbox put back what they could read, and a
// value still empty was not there to read (erased, or a log moved without
// its blobs). Deciding on the empty value in its place would decide on what
// the run was never given.
std::vector<std::string> spilled_values(json::Value root) {
  std::vector<std::string> out;
  auto blobs = root.find("blobs");
  auto data = root.find("data");
  if (!blobs || !blobs->is_array() || !data) return out;
  for (auto entry : blobs->items()) {
    if (entry.find("mediaType")) continue;
    auto path = entry.find_string("path").value_or("");
    auto value = at_pointer(*data, path);
    bool empty = !value || (value->is_string() && value->string().empty()) ||
                 ((value->is_array() || value->is_object()) && value->size() == 0);
    if (empty) out.push_back(std::string(path) + " " + std::string(entry.find_string("blob").value_or("")));
  }
  return out;
}

// The JSON Pointer of `key` under `at` (RFC 6901).
std::string pointer_to(const std::string& at, std::string_view key) {
  std::string out = at + "/";
  for (char c : key) {
    if (c == '~') {
      out += "~0";
    } else if (c == '/') {
      out += "~1";
    } else {
      out += c;
    }
  }
  return out;
}

// `v` written with the value at each of `paths` the empty value of its type.
void write_emptied(json::Writer& w, json::Value v, const std::string& at, const std::vector<std::string>& paths) {
  if (std::find(paths.begin(), paths.end(), at) != paths.end()) {
    if (v.is_string()) {
      w.string("");
      return;
    }
    if (v.is_array()) {
      w.begin_array().end_array();
      return;
    }
    if (v.is_object()) {
      w.begin_object().end_object();
      return;
    }
  }
  if (v.is_object()) {
    w.begin_object();
    for (auto m : v.members()) {
      w.key(m.key);
      write_emptied(w, m.value, pointer_to(at, m.key), paths);
    }
    w.end_object();
  } else if (v.is_array()) {
    w.begin_array();
    std::size_t i = 0;
    for (auto item : v.items()) write_emptied(w, item, at + "/" + std::to_string(i++), paths);
    w.end_array();
  } else {
    w.value(v);
  }
}

// An input as its node stored it, from the copy its inbox filled: each value
// its node spilled the empty value of its type again, and its `blobs` as
// listed. The node takes an input only in that form; the
// filled copy is what the director decides on.
Result<Event, ParseError> stored_form(const Event& filled, json::Value input) {
  auto blobs = input.find("blobs");
  if (!blobs) return filled;
  std::vector<std::string> paths;
  for (auto entry : blobs->items()) {
    if (!entry.find("mediaType")) paths.emplace_back(entry.find_string("path").value_or(""));
  }
  std::string text;
  json::Writer w(text);
  w.begin_object();
  for (auto m : filled.root().members()) {
    w.key(m.key);
    if (m.key == "data") {
      write_emptied(w, m.value, "", paths);
    } else {
      w.value(m.value);
    }
  }
  w.key("blobs").value(*blobs);
  w.end_object();
  return parse_event(std::move(text));
}

Failure blobs_absent(std::string_view what, const std::string& values) {
  return coded("blobs-absent", std::string(what) + " names values in blobs that could not be read: " + values);
}

// An event of a batch being built, and the state with it applied.
struct StagedIntent {
  Event event;
  json::Shared port_input;  // hydrated as of the intent
  bool end_stop = false;    // a sidecar's stop the end of the run asks for
};

struct Batch {
  RunState state;
  std::vector<Event> events;
  std::vector<StagedIntent> intents;
};

// inference.complete's port input: the conversation as of the intent, its
// first `conversation` entries, then the issued turns, consecutive user
// turns sent as one.
json::Shared hydrate_inference(const RunState& state, json::Value issued) {
  std::vector<json::Value> turns;
  std::vector<std::shared_ptr<const json::Document>> keep;  // the documents the turns live in
  if (auto n = issued.find("conversation")) {
    auto count = static_cast<std::size_t>(json::safe_integer(*n).value_or(0));
    for (std::size_t i = 0; i < count && i < state.conversation.size(); ++i) {
      turns.push_back(state.conversation[i].turn.value());
    }
  }
  if (auto issued_turns = issued.find("turns")) {
    for (auto t : issued_turns->items()) turns.push_back(t);
  }

  std::string out;
  json::Writer w(out);
  w.begin_object();
  for (auto m : issued.members()) {
    if (m.key != "conversation" && m.key != "turns") w.key(m.key).value(m.value);
  }
  w.key("turns").begin_array();
  for (std::size_t i = 0; i < turns.size();) {
    std::size_t end = i + 1;
    if (turns[i].find_string("role") == "user") {
      while (end < turns.size() && turns[end].find_string("role") == "user") ++end;
    }
    w.begin_object();
    for (auto m : turns[i].members()) {
      if (m.key != "content") w.key(m.key).value(m.value);
    }
    w.key("content").begin_array();
    for (bool results : {true, false}) {
      for (std::size_t j = i; j < end; ++j) {
        auto content = turns[j].find("content");
        if (!content) continue;
        for (auto block : content->items()) {
          if ((block.find_string("type") == "tool_result") == results) w.value(block);
        }
      }
    }
    w.end_array().end_object();
    i = end;
  }
  w.end_array().end_object();
  return *json::parse_shared(std::move(out));
}

// The input as a director is handed it: without its sigs, or its answer's.
Event without_sigs(const Event& e) {
  auto data = e.data();
  auto answer = data.find("answer");
  if (!data.find("sigs") && !(answer && answer->find("sigs"))) return e;
  std::string text;
  json::Writer w(text);
  auto root = e.root();
  w.begin_object();
  for (auto m : root.members()) {
    w.key(m.key);
    if (m.key != "data") {
      w.value(m.value);
      continue;
    }
    w.begin_object();
    for (auto d : data.members()) {
      if (d.key == "sigs") continue;
      w.key(d.key);
      if (d.key != "answer") {
        w.value(d.value);
        continue;
      }
      w.begin_object();
      for (auto a : d.value.members()) {
        if (a.key != "sigs") w.key(a.key).value(a.value);
      }
      w.end_object();
    }
    w.end_object();
  }
  w.end_object();
  return *parse_event(std::move(text));
}

}  // namespace

// One `run`: a state machine moved by advance(), each step doing what it
// can without waiting.
class Task {
 public:
  Task(Executor::Shared& ex, std::string run_id) : ex_(ex), run_id_(std::move(run_id)) {}

  [[nodiscard]] bool finished() const { return result_.has_value(); }
  [[nodiscard]] const RunResult& result() const { return *result_; }

  // One step; true when it changed anything.
  bool advance() {
    if (finished()) return false;
    if (leased_ && !renew_if_due()) return true;
    switch (phase_) {
      case Phase::start: start(); return true;
      case Phase::recover: return recover();
      case Phase::main: return main_loop();
    }
    return false;
  }

  // stop(): the run returns lost, its lease released unfinished.
  void stop() {
    if (finished()) return;
    let_go_of_calls();
    if (leased_) ex_.options.lease.release(run_id_, lease_, true);
    leased_ = false;
    result_ = RunResult{RunOutcome::lost, state_.head, std::nullopt};
  }

 private:
  enum class Phase : std::uint8_t { start, recover, main };

  struct Call {
    CallId id;
    Event intent;
    bool called;  // reached a port, so its signal is the port's to abort
    bool end_stop;
  };

  const ExecutorOptions& opt() const { return ex_.options; }

  // --- returning ---

  void finish(RunOutcome status, std::optional<Failure> refusal = std::nullopt) {
    if (leased_) {
      bool clean = (status == RunOutcome::done || status == RunOutcome::idle) && !owed_;
      opt().lease.release(run_id_, lease_, !clean);
      leased_ = false;
    }
    result_ = RunResult{status, state_.head, std::move(refusal)};
  }

  // The lease is gone: abort the calls, append nothing more, release nothing.
  void lost() {
    let_go_of_calls();
    leased_ = false;
    result_ = RunResult{RunOutcome::lost, state_.head, std::nullopt};
  }

  void let_go_of_calls() {
    for (const auto& c : calls_) {
      if (c.called) opt().driven->abort(c.id);
    }
    calls_.clear();
    settled_.reset();  // an answer that comes after is dropped
  }

  bool renew_if_due() {
    auto now = opt().ticks.now_ms();
    if (now - renewed_at_ < opt().lease_ttl_ms / 2) return true;
    if (!opt().lease.renew(run_id_, lease_, opt().lease_ttl_ms)) {
      lost();
      return false;
    }
    renewed_at_ = now;
    return true;
  }

  // --- 1 to 5: read, resolve, lease, fence, started ---

  // An open run that names a value this executor cannot read is refused,
  // nothing written; an ended one decides nothing and reads as it is.
  bool read_on() {
    auto events = opt().log.read(run_id_, state_.head + 1);
    if (!events) {
      finish(RunOutcome::refused, events.error());
      return false;
    }
    std::string absent;
    for (const auto& e : *events) {
      reduce(state_, e);
      for (const auto& value : spilled_values(e.root())) {
        absent += (absent.empty() ? "seq " : ", seq ") + std::to_string(e.seq()) + " " + value;
      }
    }
    if (absent.empty() || state_.ended()) return true;
    finish(RunOutcome::refused, blobs_absent("run " + run_id_, absent));
    return false;
  }

  void start() {
    if (!read_on()) return;
    if (state_.head == 0) return finish(RunOutcome::idle);
    auto ref = state_.status.director_ref.value_or("");
    auto& hash = state_.status.director_hash ? state_.status.director_hash : state_.status.start_hash;
    director_ = opt().directors.resolve(ref, hash ? std::optional<std::string_view>(*hash) : std::nullopt);
    bool fail_unresolved = false;
    if (director_ == nullptr && !state_.ended()) {
      if (!opt().directors.fail_unresolved(ref)) return finish(RunOutcome::unresolved);
      fail_unresolved = true;
    }

    auto acquired = opt().lease.acquire(run_id_, opt().executor_id, opt().lease_ttl_ms);
    if (std::holds_alternative<HeldBy>(acquired)) return finish(RunOutcome::busy);
    if (std::holds_alternative<Retired>(acquired)) {
      return finish(RunOutcome::refused, coded("retired", "run " + run_id_ + " is retired"));
    }
    lease_ = std::get<Granted>(acquired).lease;
    leased_ = true;
    renewed_at_ = opt().ticks.now_ms();
    if (!opt().log.append({run_id_, std::nullopt, lease_, {}})) return lost();
    if (!read_on()) return;

    recovery_ = state_.in_flight;
    phase_ = Phase::recover;
    auto started_id = state_.status.started_id.value_or("");
    if (fail_unresolved && !state_.ended()) {
      Batch b{state_, {}, {}};
      if (state_.head == 1) {
        own(b, "director.resolved", object({{"directorRef", ref}, {"directorHash", ""}}), started_id);
      }
      Failure f = coded("director-not-found", "no director resolves " + ref);
      own(b, "run.failed", error_data(f), started_id);
      stage_stops(b);
      commit(b);
    } else if (director_ != nullptr && !state_.ended()) {
      if (state_.head == 1) {
        Batch b{state_, {}, {}};
        own(b, "director.resolved", object({{"directorRef", director_->ref()}, {"directorHash", director_->hash()}}),
            started_id);
        decide(b, Started{state_.status.started_at.value_or("")}, started_id);
        commit(b);
      } else if (state_.status.director_hash != director_->hash()) {
        resolve_pending_ = true;
      }
    }
  }

  // --- 6: recovery, one intent at a time in log order ---

  bool recover() {
    if (awaiting_) {
      auto it = std::find_if(settled_->begin(), settled_->end(), [&](const Settled& s) { return s.id == *awaiting_; });
      if (it == settled_->end()) return false;
      Settled s = std::move(*it);
      settled_->erase(it);
      awaiting_.reset();
      ++next_recovery_;
      settle(std::move(s));
      return true;
    }
    if (next_recovery_ >= recovery_.size()) {
      phase_ = Phase::main;
      return true;
    }
    const Event intent = recovery_[next_recovery_];
    const auto* row = intent.kernel();
    const PortOp* op = row != nullptr ? row->op : nullptr;
    if (state_.in_flight_intent(intent.intent_id().value_or("")) == nullptr) {
      ++next_recovery_;
    } else if (state_.ended()) {
      if (intent.is(Kernel::intent_isolation_stop)) {
        awaiting_ = dispatch(intent, issued_input(intent), false);
      } else {
        ++next_recovery_;
        record_aborted(intent);
      }
    } else if (op != nullptr && op->idempotent) {
      awaiting_ = dispatch(intent, issued_input(intent), false);
    } else {
      ++next_recovery_;
      Failure f = coded("interrupted", "the executor stopped before " + std::string(intent.kind()).substr(7) +
                                           " answered, and it may have landed");
      f.retryable = false;
      outcome(intent, failed_result(f));
    }
    return true;
  }

  // --- 7: outcomes as calls settle, inputs as they come ---

  bool main_loop() {
    if (!settled_->empty()) {
      Settled s = std::move(settled_->front());
      settled_->pop_front();
      settle(std::move(s));
      return true;
    }
    // An ended run pulls nothing while a call is in flight.
    if (state_.ended() && !calls_.empty()) return false;
    auto pulled = opt().inbox.pull(run_id_, kPullMax);
    if (!pulled) return false;  // a pull that fails is tried again on the next pump
    if (pulled->empty()) {
      if (state_.ended()) {
        finish(RunOutcome::done);
        return true;
      }
      if (calls_.empty()) {
        finish(RunOutcome::idle);
        return true;
      }
      return false;
    }
    bool ended = state_.ended();
    for (const auto& input : *pulled) {
      // What an input ended leaves queued, to be refused once its calls settle.
      if (!ended && state_.ended()) break;
      take(input);
      if (finished()) break;
    }
    return true;
  }

  // Whether an input is a timer's firing for a timer the run does not hold
  // unfired, or one pulled once the run has ended.
  bool stale_firing(std::string_view kind, const json::Value& data) const {
    if (kind != "input.timer") return false;
    const auto* timer = state_.timer(data.find_string("timerId").value_or(""));
    return state_.ended() || timer == nullptr || timer->fired;
  }

  void take(const json::Shared& input) {
    auto v = input.value();
    auto kind = v.find_string("kind");
    auto data = v.find("data");
    auto id = data ? data->find_string("inputId") : std::nullopt;
    if (!kind || !data || !id) {
      // No id to record it under, nor to ack it by: an inbox that queued it
      // broke its own contract.
      return;
    }
    std::string input_id(*id);
    // A redelivery, or a timer's firing the run no longer waits on, queued
    // before the run let go of its timer: neither leaves a record (§3.2).
    if (state_.input_ids.contains(input_id) || stale_firing(*kind, *data)) return ack(input_id);
    if (state_.ended()) return refuse(*kind, input_id, coded("run-ended", "run " + run_id_ + " has ended"));
    if (*kind == "input.refused") {
      return refuse(*kind, input_id,
                    coded("invalid-request", "input.refused is recorded by the executor, never pushed"));
    }
    // Left unacked, for an executor that can read it.
    if (auto absent = spilled_values(v); !absent.empty()) {
      std::string values;
      for (const auto& value : absent) values += (values.empty() ? "" : ", ") + value;
      return finish(RunOutcome::refused, blobs_absent("input " + input_id + " of run " + run_id_, values));
    }
    auto kind_of = classify_kind(*kind);
    if (const auto* m = std::get_if<ModuleKind>(&kind_of); m != nullptr && m->cls == EventClass::input) {
      return refuse(*kind, input_id,
                    coded("unknown-module", "director " + std::string(director_->ref()) + " carries no module " +
                                                std::string(m->module)));
    }

    auto event = make_event(envelope(state_, std::nullopt), *kind, *data);
    if (!event) return refuse(*kind, input_id, coded("invalid-request", joined(event.error().issues)));
    if (event->cls() != EventClass::input) {
      return refuse(*kind, input_id, coded("invalid-request", "kind " + std::string(*kind) + " is not an input"));
    }
    auto stored = stored_form(*event, v);
    if (!stored) return refuse(*kind, input_id, coded("invalid-request", joined(stored.error().issues)));
    if (to_json(*stored).size() > kMaxEventBytes) {
      return refuse(*kind, input_id,
                    coded("too-large", "the input is over " + std::to_string(kMaxEventBytes) + " bytes as an event"));
    }
    if (auto f = validate_transition(state_, *event)) {
      f->code = "invalid-transition";
      return refuse(*kind, input_id, *f);
    }

    Batch b{state_, {}, {}};
    reduce(b.state, *event);
    b.events.push_back(*stored);
    decide(b, InputCause{without_sigs(*event)}, event->id(), event->is(Kernel::input_cancel));
    if (commit(b)) ack(input_id);
  }

  void refuse(std::string_view kind, const std::string& input_id, const Failure& f) {
    std::string data;
    json::Writer w(data);
    w.begin_object().key("inputId").string(input_id).key("kind").string(kind);
    w.key("code").string(f.code.value_or(""));
    if (f.rule) w.key("rule").string(*f.rule);
    w.key("message").string(f.message).end_object();
    Batch b{state_, {}, {}};
    own(b, "input.refused", data, std::nullopt);
    if (commit(b)) ack(input_id);
  }

  void ack(const std::string& input_id) { opt().inbox.ack(run_id_, std::span<const std::string>(&input_id, 1)); }

  // --- outcomes ---

  void settle(Settled s) {
    auto it = std::find_if(calls_.begin(), calls_.end(), [&](const Call& c) { return c.id == s.id; });
    if (it == calls_.end()) return;
    Event intent = std::move(it->intent);
    calls_.erase(it);
    auto result = recorded(*intent.kernel()->op, s.answer);
    outcome(intent, result);
  }

  // What the outcome records of an answer: checked against the op's output,
  // and redacted of secret material, which is kept beside the log.
  std::string recorded(const PortOp& op, const Answer& answer) {
    if (const auto* threw = std::get_if<PortThrew>(&answer)) {
      return failed_result(coded("port-error", threw->message));
    }
    auto v = std::get<json::Shared>(answer).value();
    auto ok = v.find("ok");
    auto name = std::string(op.port_name) + "." + std::string(op.name);
    auto invalid = [&](const Issues& issues) {
      return failed_result(
          coded("invalid-output", name + " answered an output the protocol cannot record: " + joined(issues)));
    };
    if (!ok || !ok->is_bool()) return invalid({"ok must be a boolean"});
    Issues issues;
    if (!ok->boolean()) {
      auto error = v.find("error");
      if (!error) return invalid({"error must be a Failure (was missing)"});
      shape::check(*error, shapes::kFailure, "error", issues);
      if (!issues.empty()) return invalid(issues);
      std::string out;
      json::Writer(out).begin_object().key("ok").boolean(false).key("error").value(*error).end_object();
      return out;
    }
    auto output = v.find("output");
    if (!output) return invalid({"output must be present"});
    shape::check(*output, *op.output, "", issues);
    if (!issues.empty()) return invalid(issues);
    std::string out;
    json::Writer w(out);
    w.begin_object().key("ok").boolean(true).key("output");
    if (op.output != op.recorded) {
      // secrets.seal: the envelope stays in memory, its hash goes to the log
      auto hash = output->find_string("envelopeHash").value_or("");
      ex_.envelopes[std::string(hash)] = std::string(output->find_string("envelope").value_or(""));
      w.begin_object().key("envelopeHash").string(hash).end_object();
    } else {
      w.value(*output);
    }
    w.end_object();
    return out;
  }

  // Appends an outcome, decided on unless the run has ended.
  void outcome(const Event& intent, std::string_view result) {
    std::string data;
    json::Writer w(data);
    w.begin_object().key("intentId").string(intent.intent_id().value_or("")).key("result").raw(result).end_object();
    auto kind = "outcome" + std::string(intent.kind()).substr(6);
    Batch b{state_, {}, {}};
    auto event = stage(b, kind, data, intent.id());
    if (!event) return lost();
    if (!state_.ended()) decide(b, OutcomeCause{*event, intent}, event->id());
    commit(b);
  }

  void record_aborted(const Event& intent) { outcome(intent, failed_result(coded("aborted", "aborted"))); }

  // --- deciding ---

  // Stages what a director decides on a cause into its batch. A decision it
  // cannot carry out stages the failure in its place; a cancel keeps only
  // its decisions, and only when all of them hold.
  void decide(Batch& b, const Cause& cause, std::string_view cause_id, bool cancel = false) {
    if (resolve_pending_) {
      own(b, "director.resolved", object({{"directorRef", director_->ref()}, {"directorHash", director_->hash()}}),
          cause_id);
      resolve_pending_ = false;
    }
    const Batch before = b;
    auto decision = director_->decide(b.state, cause);
    auto* commands = std::get_if<std::vector<Command>>(&decision);

    if (cancel) {
      if (commands != nullptr) {
        std::vector<Command> appends;
        for (auto& c : *commands) {
          if (std::holds_alternative<Append>(c)) appends.push_back(std::move(c));
        }
        if (check_commands(appends) || !stage_all(b, appends, cause_id)) b = before;
      }
      own(b, "run.cancelled", "{}", cause_id);
    } else if (commands == nullptr) {
      fail(b,
           coded("director-error", "director " + std::string(director_->ref()) + " threw deciding " +
                                       std::string(cause_name(cause)) + ": " + std::get<Thrown>(decision).message),
           cause_id);
    } else if (auto why = check_commands(*commands)) {
      fail(b, coded("invalid-commands", *why), cause_id);
    } else if (!stage_all(b, *commands, cause_id)) {
      auto refusal = std::move(refusal_);
      b = before;
      fail(b, refusal, cause_id);
    }
    if (b.state.ended() && !before.state.ended()) stage_stops(b);
  }

  void fail(Batch& b, const Failure& f, std::string_view cause_id) { own(b, "run.failed", error_data(f), cause_id); }

  // Stages the commands, a complete or fail last, so that an intent issued
  // with the end still precedes it. False, with refusal_ set, on the first
  // that does not hold.
  bool stage_all(Batch& b, std::vector<Command>& commands, std::string_view cause_id) {
    const Command* terminal = nullptr;
    for (const auto& c : commands) {
      if (const auto* a = std::get_if<Append>(&c)) {
        if (!staged(stage(b, a->kind, json::to_string(a->data.value()), cause_id))) return false;
      } else if (const auto* i = std::get_if<Issue>(&c)) {
        auto intent_id = i->intent_id ? *i->intent_id : opt().ids.next();
        std::string data;
        json::Writer(data)
            .begin_object()
            .key("intentId")
            .string(intent_id)
            .key("input")
            .value(i->input.value())
            .end_object();
        if (!staged(stage(b, "intent." + i->port + "." + i->op, data, std::nullopt))) return false;
      } else {
        terminal = &c;
      }
    }
    if (terminal == nullptr) return true;
    if (const auto* done = std::get_if<Complete>(terminal)) {
      std::string data = "{}";
      if (!done->output.empty()) {
        data.clear();
        json::Writer(data).begin_object().key("output").value(done->output.value()).end_object();
      }
      return staged(stage(b, "run.completed", data, cause_id));
    }
    std::string data;
    json::Writer(data).begin_object().key("error").value(std::get<Fail>(*terminal).error.value()).end_object();
    return staged(stage(b, "run.failed", data, cause_id));
  }

  bool staged(Result<Event, Failure> r) {
    if (r) return true;
    refusal_ = std::move(r).error();
    return false;
  }

  // The batch that ends a run ends with a stop of each sidecar still live.
  void stage_stops(Batch& b) {
    std::vector<std::string> live;
    for (const auto& s : b.state.isolation) {
      if (s.status == SidecarStatus::live) live.push_back(s.sidecar_id);
    }
    for (const auto& id : live) {
      std::string data;
      json::Writer(data)
          .begin_object()
          .key("intentId")
          .string("stop-" + fnv1a64_hex(id))
          .key("input")
          .begin_object()
          .key("sidecarId")
          .string(id)
          .end_object()
          .end_object();
      if (stage(b, "intent.isolation.stop", data, std::nullopt)) b.intents.back().end_stop = true;
    }
  }

  // --- staging and appending ---

  // The envelope's views are into event_id_ and at_, until the next one.
  Envelope envelope(const RunState& s, std::optional<std::string_view> cause) {
    event_id_ = opt().ids.next();
    at_ = opt().clock.now();
    return Envelope{run_id_, s.head + 1, event_id_, at_, cause, {opt().executor_id, lease_}};
  }

  // Makes the next event of the batch, checks it as the store and the
  // validator would, and applies it.
  Result<Event, Failure> stage(Batch& b, std::string_view kind, std::string_view data,
                               std::optional<std::string_view> cause) {
    auto e = make_event(envelope(b.state, cause), kind, data);
    if (!e) return Err{coded("invalid-commands", std::string(kind) + ": " + joined(e.error().issues))};
    if (auto f = validate_transition(b.state, *e)) {
      f->code = "invalid-transition";
      return Err{*f};
    }
    if (e->cls() == EventClass::intent) {
      auto input = issued_input(*e);
      if (e->is(Kernel::intent_inference_complete)) input = hydrate_inference(b.state, input.value());
      b.intents.push_back({*e, input, false});
    }
    reduce(b.state, *e);
    b.events.push_back(*e);
    return std::move(e).value();
  }

  // An event the executor makes of its own: one the validator refuses is a
  // fault of this executor, and the run is refused rather than written wrong.
  void own(Batch& b, std::string_view kind, std::string_view data, std::optional<std::string_view> cause) {
    if (auto r = stage(b, kind, data, cause); !r && !broken_) broken_ = std::move(r).error();
  }

  // Appends the batch, then calls its intents in log order. An intent issued
  // with the end is recorded aborted, uncalled, and the end aborts every
  // other call but the sidecars' stops.
  bool commit(Batch& b) {
    if (broken_) {
      finish(RunOutcome::refused, std::move(broken_));
      return false;
    }
    auto appended = opt().log.append({run_id_, state_.head, lease_, b.events});
    if (!appended) {
      lost();
      return false;
    }
    owed_ = owed_ || appended->owed;
    bool ended_before = state_.ended();
    state_ = std::move(b.state);
    std::vector<Event> aborted;
    for (auto& i : b.intents) {
      if (state_.ended() && !i.end_stop && !ended_before) {
        aborted.push_back(std::move(i.event));
      } else {
        dispatch(i.event, i.port_input, i.end_stop);
      }
    }
    if (state_.ended() && !ended_before) {
      for (auto& c : calls_) {
        if (c.end_stop) continue;
        if (c.called) opt().driven->abort(c.id);
        aborted.push_back(std::move(c.intent));
      }
      std::erase_if(calls_, [](const Call& c) { return !c.end_stop; });
    }
    for (const auto& intent : aborted) {
      if (finished()) break;
      record_aborted(intent);
    }
    return !finished();
  }

  // --- calls ---

  json::Shared issued_input(const Event& intent) {
    auto input = intent.data().find("input");
    return intent.shared(*input);
  }

  json::Shared port_context(std::string_view intent_id) {
    std::string out;
    json::Writer w(out);
    w.begin_object().key("runId").string(run_id_).key("intentId").string(intent_id);
    w.key("directorRef").string(state_.status.director_ref.value_or(""));
    if (state_.status.principal) w.key("principal").string(*state_.status.principal);
    if (!state_.status.labels.empty()) w.key("labels").value(state_.status.labels.value());
    w.end_object();
    return *json::parse_shared(std::move(out));
  }

  // Calls the port for an intent, or answers it here when no port can: a
  // port not given, an envelope not held. Either way its answer settles.
  CallId dispatch(const Event& intent, json::Shared input, bool end_stop) {
    CallId id = ex_.next_call++;
    const PortOp& op = *intent.kernel()->op;
    auto answer_here = [&](std::string result) {
      calls_.push_back({id, intent, false, end_stop});
      settled_->push_back({id, *json::parse_shared(std::move(result))});
      return id;
    };
    if (opt().driven == nullptr || !opt().driven->serves(op.port)) {
      if (op.port == Port::tools && op.name == "list") return answer_here(R"({"ok":true,"output":{"tools":[]}})");
      return answer_here(failed_result(coded("port-error", "no " + std::string(op.port_name) + " port was given")));
    }
    if (intent.is(Kernel::intent_isolation_deliver)) {
      auto issued = input.value();
      auto hash = issued.find_string("envelopeHash").value_or("");
      auto envelope = ex_.envelopes.find(hash);
      if (envelope == ex_.envelopes.end()) {
        Failure f = coded("envelope-lost", "envelope " + std::string(hash) +
                                               " is not held: the process that sealed it is gone; seal again");
        f.retryable = true;
        return answer_here(failed_result(f));
      }
      std::string out;
      json::Writer(out)
          .begin_object()
          .key("sidecarId")
          .value(*issued.find("sidecarId"))
          .key("envelope")
          .string(envelope->second)
          .key("name")
          .value(*issued.find("name"))
          .end_object();
      input = *json::parse_shared(std::move(out));
    }
    auto intent_id = intent.intent_id().value_or("");
    calls_.push_back({id, intent, true, end_stop});
    opt().driven->call(PortCall{id, &op, input, port_context(intent_id), intent_id}, Reply(settled_, id));
    return id;
  }

  // --- data ---

  static std::string object(std::initializer_list<std::pair<std::string_view, std::string_view>> members) {
    std::string out;
    json::Writer w(out);
    w.begin_object();
    for (const auto& [k, v] : members) w.key(k).string(v);
    w.end_object();
    return out;
  }

  static std::string error_data(const Failure& f) {
    std::string out;
    json::Writer w(out);
    w.begin_object().key("error");
    write_failure(w, f);
    w.end_object();
    return out;
  }

  Executor::Shared& ex_;
  std::string run_id_;
  Phase phase_ = Phase::start;
  RunState state_;
  Director* director_ = nullptr;
  std::int64_t lease_ = 0;
  bool leased_ = false;
  bool owed_ = false;
  bool resolve_pending_ = false;
  std::uint64_t renewed_at_ = 0;
  std::vector<Event> recovery_;
  std::size_t next_recovery_ = 0;
  std::optional<CallId> awaiting_;
  std::vector<Call> calls_;  // in the order made
  std::shared_ptr<SettleQueue> settled_ = std::make_shared<SettleQueue>();
  Failure refusal_;                // why stage_all stopped
  std::optional<Failure> broken_;  // an event of its own refused
  std::string event_id_, at_;      // the envelope being made
  std::optional<RunResult> result_;
};

bool RunHandle::done() const {
  return task_->finished();
}
const RunResult& RunHandle::result() const {
  return task_->result();
}

Executor::Executor(ExecutorOptions options)
    : shared_(std::make_unique<Shared>(Shared{std::move(options), {}, 1, {}, false})) {}
Executor::~Executor() = default;

Result<RunHandle, Failure> Executor::run(std::string_view run_id) {
  if (shared_->stopped) return Err{coded("stopped", "the executor was stopped")};
  auto task = std::make_shared<Task>(*shared_, std::string(run_id));
  shared_->tasks.push_back(task);
  return RunHandle(task);
}

bool Executor::pump() {
  bool moved = false;
  for (bool again = true; again;) {
    again = false;
    for (std::size_t i = 0; i < shared_->tasks.size(); ++i) {
      auto task = shared_->tasks[i];
      while (task->advance()) again = moved = true;
    }
    std::erase_if(shared_->tasks, [](const auto& t) { return t->finished(); });
  }
  return moved;
}

void Executor::stop() {
  shared_->stopped = true;
  for (auto& t : shared_->tasks) t->stop();
  shared_->tasks.clear();
}

bool Executor::working() const {
  return !shared_->tasks.empty();
}

}  // namespace intx
