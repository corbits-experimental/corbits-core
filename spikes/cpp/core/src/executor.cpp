#include "corbits/executor.hpp"

#include <algorithm>
#include <initializer_list>
#include <map>
#include <optional>
#include <set>
#include <string>
#include <vector>

#include "corbits/blobs.hpp"
#include "corbits/hydrate.hpp"
#include "corbits/pointer.hpp"
#include "corbits/shapes.hpp"
#include "corbits/transition.hpp"

namespace corbits {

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
  // For the life of the executor: secret material that never reaches a log.
  Envelopes envelopes{};
  // Leases of its own it could not confirm released or renewed, by run.
  std::map<std::string, std::int64_t, std::less<>> kept{};
  CallId next_call = 1;
  std::vector<std::shared_ptr<Task>> tasks{};
  bool stopped = false;
};

namespace {

constexpr std::size_t kPullMax = 32;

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

json::Shared document(std::string text) {
  return *json::parse_shared(std::move(text));
}

std::string replaced(std::string text, std::string_view from, std::string_view to) {
  for (auto at = text.find(from); at != std::string::npos; at = text.find(from, at + to.size())) {
    text.replace(at, from.size(), to);
  }
  return text;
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

// An event before its envelope. Payloads are JSON as written.
struct Draft {
  std::string kind;
  std::string data;  // as it is decided on: every value in its place
  std::optional<std::string> cause{};
  // As it is appended, when that is not the same: an input's spilled values
  // stay where the inbox had them, named by its `blobs`.
  std::optional<std::string> stored{};
  std::optional<std::string> blobs{};
};

// Why an event is none the log can take.
struct Rejection {
  enum class Why : std::uint8_t { malformed, too_large, illegal } why;
  Failure failure;
};

struct StagedIntent {
  Event event;
  json::Shared input;  // an inference's, with the conversation as of it
};

// An atomic batch being built, and the state with it applied.
// A RunState is close to a kilobyte, and a device decides on a task's small
// stack: a batch is moved, and a copy kept to go back to is on the heap.
struct Batch {
  RunState state;
  std::vector<Event> events{};  // as they are appended
  std::vector<StagedIntent> intents{};
};

bool is_stop(const Event& intent) {
  return intent.is(Kernel::intent_isolation_stop);
}

// What an intent asks: a kernel port's op, or a module's.
struct Asked {
  const PortOp* op = nullptr;
  std::string_view module, name;

  [[nodiscard]] std::string spelled() const {
    return op != nullptr ? std::string(op->port_name) + "." + std::string(op->name)
                         : std::string(module) + ":" + std::string(name);
  }
};
Asked asked(const Event& intent) {
  if (const auto* kernel = intent.kernel()) return {kernel->op, {}, kernel->op->name};
  const auto& kind = std::get<ModuleKind>(intent.kind_of());
  return {nullptr, kind.module, kind.name};
}

}  // namespace

// One `run`: a state machine moved by advance(), each step doing what it
// can without waiting. A step ends with at most one batch to append, and
// nothing more is done until the log store answered it.
class Task {
 public:
  Task(Executor::Shared& ex, std::string run_id) : ex_(ex), run_id_(std::move(run_id)) {}

  [[nodiscard]] bool finished() const { return result_.has_value(); }
  [[nodiscard]] const RunResult& result() const { return *result_; }

  // One step; true when it changed anything.
  bool advance() {
    if (finished()) return false;
    if (hold_ == Hold::held) {
      keep_lease();
      if (finished()) return true;
    }
    if (committing_) return commit();
    switch (phase_) {
      case Phase::start: return start();
      case Phase::open: open(); return true;
      case Phase::recover: return recover();
      case Phase::main: return main_loop();
    }
    return false;
  }

  // stop(): the run returns lost, its lease released unfinished.
  void stop() {
    if (!finished()) finish(RunOutcome::lost);
  }

 private:
  enum class Phase : std::uint8_t { start, open, recover, main };
  // `unconfirmed`: neither renewed nor refused before it ran out, so it may
  // still be this executor's.
  enum class Hold : std::uint8_t { none, held, unconfirmed, gone };

  struct Call {
    CallId id;
    Event intent;
    Adapter* adapter;  // null when it was answered here
    std::shared_ptr<CallBytes> bytes;
    const shape::Shape* output;  // a module op's
    bool aborted = false;
  };

  struct Commit {
    Batch batch;
    bool fence = false;
  };

  const ExecutorOptions& opt() const { return ex_.options; }

  // --- returning ---

  // An answer that comes after is dropped, its intent left in flight for
  // the next holder to recover.
  void finish(RunOutcome status, std::optional<Failure> refusal = std::nullopt) {
    for (const auto& c : calls_) {
      if (c.adapter != nullptr && !c.aborted) c.adapter->abort(c.id);
    }
    calls_.clear();
    settled_.reset();
    committing_.reset();
    bool rests = (status == RunOutcome::done || status == RunOutcome::idle) && !owed_;
    if (hold_ == Hold::held && !opt().lease.release(run_id_, lease_, !rests)) hold_ = Hold::unconfirmed;
    if (hold_ == Hold::unconfirmed) ex_.kept.insert_or_assign(run_id_, lease_);
    hold_ = Hold::none;
    result_ = RunResult{status, state_.head, std::move(refusal)};
  }

  void refuse_run(Failure why) { finish(RunOutcome::refused, std::move(why)); }

  void lose(Hold how) {
    hold_ = how;
    finish(RunOutcome::lost);
  }

  // Renews at half the lease's time, counted from when a renewal was asked:
  // one the store has not answered by the time the lease runs out leaves it
  // unknown who holds the run.
  void keep_lease() {
    auto now = opt().ticks.now_ms();
    auto ttl = opt().lease_ttl_ms;
    if (now >= leased_at_ + ttl) return lose(Hold::unconfirmed);
    if (!renewing_at_) {
      if (now - leased_at_ < std::max<std::uint32_t>(ttl / 2, 1)) return;
      renewing_at_ = now;
    }
    switch (opt().lease.renew(run_id_, lease_, ttl)) {
      case Renewal::pending: return;
      case Renewal::lost: return lose(Hold::gone);
      case Renewal::unconfirmed: return lose(Hold::unconfirmed);
      case Renewal::renewed:
        leased_at_ = *renewing_at_;
        renewing_at_.reset();
        return;
    }
  }

  // --- 1 to 5: read, resolve, lease, fence ---

  StoredBlob stored_blobs() const {
    return [this](std::string_view blob) -> Result<std::optional<std::string>, Failure> {
      if (opt().blobs == nullptr) return std::optional<std::string>();
      return opt().blobs->stored(run_id_, blob);
    };
  }

  // Reads on from the state's head, every spilled value back in its place.
  // Why this executor cannot read the run, if it cannot: a format it does
  // not know, or a value the state still holds that is not where the log
  // says. An ended run decides nothing, and reads as it is.
  std::optional<Failure> read_on() {
    auto events = opt().log.read(run_id_, state_.head + 1);
    if (!events) return std::move(events).error();
    // An erasure takes values the state was folded with.
    bool erases =
        std::any_of(events->begin(), events->end(), [](const Event& e) { return e.is(Kernel::values_erased); });
    if (state_.head > 0 && erases) {
      state_ = {};
      events = opt().log.read(run_id_, 1);
      if (!events) return std::move(events).error();
    }
    bool spilled =
        std::any_of(events->begin(), events->end(), [](const Event& e) { return !value_entries(e.root()).empty(); });
    std::vector<AbsentValue> absent;
    if (spilled) {
      Erased erased;
      for (const auto& e : *events) erased.add(e.root());
      for (auto& e : *events) {
        auto filled = fill(e.json(), erased, stored_blobs());
        if (!filled) return std::move(filled).error();
        auto event = parse_event(std::move(*filled));
        if (!event)
          return failure("port-error", "seq " + std::to_string(e.seq()) + ": " + joined(event.error().issues));
        e = std::move(*event);
        add_absent_values(e.root(), absent);
      }
    }
    auto before = absent.empty() ? nullptr : std::make_unique<RunState>(state_);
    for (const auto& e : *events) {
      if (auto why = reduce_with(state_, modules_, e)) return Failure{.message = "run " + run_id_ + ": " + *why};
    }
    if (absent.empty() || state_.ended()) return std::nullopt;

    std::vector<ValuePosition> positions;
    for (const auto& a : absent) positions.push_back({a.seq.value_or(0), a.path});
    std::set<std::pair<std::int64_t, std::string>> held;
    for (auto& p : held_values(*events, positions, std::move(*before))) held.emplace(p.seq, std::move(p.path));
    std::string named;
    for (const auto& a : absent) {
      if (!held.contains({a.seq.value_or(0), a.path})) continue;
      named += (named.empty() ? "seq " : ", seq ") + std::to_string(a.seq.value_or(0)) + " " + a.path + " " + a.blob;
    }
    if (named.empty()) return std::nullopt;
    return failure("blobs-absent", "run " + run_id_ + " names values its blob store does not hold: " + named);
  }

  bool start() {
    if (!lease_wanted_) {
      if (!resolve()) return true;
      lease_wanted_ = true;
    }
    return take_lease();
  }

  // The director that decides the run, or how the run returns without a
  // lease: false.
  bool resolve() {
    if (auto why = read_on()) {
      state_.head = 0;
      refuse_run(std::move(*why));
      return false;
    }
    if (!state_.status.director_ref) {
      finish(RunOutcome::idle);
      return false;
    }
    const auto& ref = *state_.status.director_ref;
    const auto& hash = state_.status.director_hash ? state_.status.director_hash : state_.status.start_hash;
    // A parked run goes back to the version it last went on under, once held.
    director_ = nullptr;
    if (auto went_on = state_.went_on_under(); went_on && went_on != hash) {
      auto* held = opt().directors.resolve(ref, went_on);
      if (held != nullptr && held->ref() == ref && held->hash() == *went_on) director_ = held;
    }
    if (director_ == nullptr)
      director_ = opt().directors.resolve(ref, hash ? std::optional<std::string_view>(*hash) : std::nullopt);
    bool fails = opt().fail_unresolved && !opt().directors.holds(ref);
    if (director_ == nullptr && !fails && !state_.ended()) {
      finish(RunOutcome::unresolved);
      return false;
    }
    if (director_ != nullptr) modules_ = director_->modules();
    if (modules_.empty()) return true;
    state_ = {};
    auto why = read_on();
    if (why) {
      state_.head = 0;
    } else {
      why = module_refusal();
    }
    if (why) refuse_run(std::move(*why));
    return !why;
  }

  // Why this executor cannot serve the director's modules on the run.
  std::optional<Failure> module_refusal() const {
    for (const auto* module : modules_) {
      const auto& spec = module->spec();
      auto name = std::string(spec.name);
      auto at = [&](std::int64_t version) { return name + "@" + std::to_string(version); };
      auto director = "director \"" + std::string(director_->ref()) + "\" ";
      auto folded = state_.modules.find(spec.name);
      if (folded != state_.modules.end() && folded->second.unread) {
        auto unread = *folded->second.unread;
        std::string reads;
        for (auto v : spec.reads) reads += std::to_string(v) + ", ";
        reads += std::to_string(spec.version);
        std::string hint = unread < spec.version ? "; add reads: [" + std::to_string(unread) + "] to " + name : "";
        return failure("module-version", director + "carries " + at(spec.version) + ", which reads " + reads +
                                             ", and the run was written under " + at(unread) + hint);
      }
      if (spec.ops.empty()) continue;
      const auto* adapter = module_adapter(spec.name);
      std::string missing;
      if (adapter == nullptr) {
        missing = "no \"" + name + "\" adapter was given";
      } else {
        auto it = std::find_if(spec.ops.begin(), spec.ops.end(),
                               [&](const ModuleOpSpec& op) { return !adapter->serves(op.name); });
        if (it != spec.ops.end()) missing = "the \"" + name + "\" adapter has no " + std::string(it->name) + " op";
      }
      if (!missing.empty())
        return failure("unserved-module", director + "uses " + at(spec.version) + ", and " + missing);
    }
    return std::nullopt;
  }

  // Takes the lease, its own from before when that still renews, then fences
  // the log under it: whatever was appended before is read after, and
  // nothing older lands once the fence did.
  bool take_lease() {
    auto now = opt().ticks.now_ms();
    if (auto kept = ex_.kept.find(run_id_); kept != ex_.kept.end()) {
      auto lease = kept->second;
      switch (opt().lease.renew(run_id_, lease, opt().lease_ttl_ms)) {
        case Renewal::pending: return false;
        case Renewal::unconfirmed:
          refuse_run(failure("unavailable", "the lease of run " + run_id_ + " could not be confirmed"));
          return true;
        case Renewal::renewed:
          ex_.kept.erase(kept);
          fence(lease, now);
          return true;
        case Renewal::lost: ex_.kept.erase(kept); break;
      }
    }
    auto acquired = opt().lease.acquire(run_id_, opt().executor_id, opt().lease_ttl_ms);
    if (const auto* granted = std::get_if<Granted>(&acquired)) {
      fence(granted->lease, now);
    } else {
      finish(RunOutcome::busy);
    }
    return true;
  }

  void fence(std::int64_t lease, std::uint64_t now) {
    lease_ = lease;
    leased_at_ = now;
    hold_ = Hold::held;
    phase_ = Phase::open;
    committing_ = Commit{Batch{state_}, true};
  }

  // Decides on `run.started` alone in the log, or fails a run whose director
  // is held at no version.
  void open() {
    if (auto why = read_on()) return refuse_run(std::move(*why));
    recovery_ = state_.in_flight;
    phase_ = Phase::recover;
    const auto& status = state_.status;
    if (state_.ended() || !status.started_id || (state_.head != 1 && director_ != nullptr)) return;
    Batch b{state_};
    decide(b, Started{status.started_at.value_or("")}, *status.started_id);
    append(std::move(b));
  }

  // --- 6: recovery, one intent at a time in log order ---

  // Each intent that was in flight gets an outcome, appended and decided on
  // before the next: called again when its op is idempotent, `interrupted`
  // otherwise. Once the run has ended it is `aborted` without a call, but
  // for the stop of a sidecar.
  bool recover() {
    if (recovering_) {
      // What else answered meanwhile was asked for later, and waits.
      auto answered =
          std::find_if(settled_->begin(), settled_->end(), [&](const Settled& s) { return s.id == *recovering_; });
      if (answered == settled_->end()) return false;
      recovering_.reset();
      settle_answer(answered);
      return true;
    }
    if (next_recovery_ >= recovery_.size()) {
      phase_ = Phase::main;
      return true;
    }
    const Event& intent = recovery_[next_recovery_++];
    if (state_.ended() && !is_stop(intent)) {
      settle(intent, failed_result(failure("aborted", "aborted")));
    } else if (idempotent(asked(intent))) {
      recovering_ = ex_.next_call;
      dispatch({intent, {}});
    } else {
      auto f = failure("interrupted", std::string(intent.kind()) + " was in flight when its executor stopped");
      f.retryable = false;
      settle(intent, failed_result(f));
    }
    return true;
  }

  bool idempotent(const Asked& a) const {
    if (a.op != nullptr) return a.op->idempotent;
    const auto* op = module_op(a);
    return op != nullptr && op->idempotent;
  }

  // --- 7: outcomes as calls settle, inputs as they come ---

  bool main_loop() {
    if (next_input_ < inputs_.size()) {
      take(inputs_[next_input_++]);
      return true;
    }
    if (!inputs_.empty()) {
      inputs_.clear();
      next_input_ = 0;
      opt().inbox.ack(run_id_, acks_);
      acks_.clear();
      return true;
    }
    if (!settled_->empty()) {
      settle_answer(settled_->begin());
      return true;
    }
    // An ended run pulls nothing while a call is in flight.
    if (state_.ended() && !calls_.empty()) return false;
    auto pulled = opt().inbox.pull(run_id_, kPullMax);
    if (!pulled) return false;  // a pull that fails is tried again on the next pump
    if (pulled->empty()) {
      if (!calls_.empty()) return false;
      finish(state_.ended() ? RunOutcome::done : RunOutcome::idle);
      return true;
    }
    inputs_ = std::move(*pulled);
    return true;
  }

  // Whether an input is a timer's firing the run no longer waits on: the
  // timer was cleared or never set, or the run has ended.
  bool stale_firing(std::string_view kind, json::Value data) const {
    if (kind != "input.timer") return false;
    const auto* timer = state_.timer(data.find_string("timerId").value_or(""));
    return state_.ended() || timer == nullptr || timer->fired;
  }

  // Appends an input once, deciding on one the run can take and recording
  // the rest `input.refused`. One the log holds is a redelivery, and a stale
  // firing was queued before the run let go of its timer: neither is
  // recorded. All are acked once the log has them.
  void take(const json::Shared& input) {
    auto v = input.value();
    auto kind = v.find_string("kind");
    auto data = v.find("data");
    auto id = data ? data->find_string("inputId") : std::nullopt;
    // No id to record it under, nor to ack it by: an inbox that queued it
    // broke its own contract.
    if (!kind || !data || !id) return;
    acks_.emplace_back(*id);
    if (state_.input_ids.contains(acks_.back()) || stale_firing(*kind, *data)) return;

    auto filled = fill(input, {}, stored_blobs());
    if (!filled) return refuse_run(std::move(filled).error());
    Batch b{state_};
    auto problem = input_problem(*kind, filled->value());
    if (!problem) {
      Draft draft{std::string(*kind), json::to_string(*filled->value().find("data"))};
      if (auto blobs = v.find("blobs")) {
        draft.stored = json::to_string(*data);
        draft.blobs = json::to_string(*blobs);
      }
      auto event = add(b, draft);
      if (event) {
        decide(b, InputCause{without_sigs(*event)}, event->id(), event->is(Kernel::input_cancel));
        return append(std::move(b));
      }
      problem = std::move(event).error().failure;
      if (problem->code == "malformed") problem->code = "invalid-request";
    }
    std::string refused;
    json::Writer w(refused);
    w.begin_object().key("inputId").string(*id).key("kind").string(*kind);
    w.key("code").string(problem->code.value_or("invalid-input"));
    if (problem->rule) w.key("rule").string(*problem->rule);
    w.key("message").string(problem->message).end_object();
    must(b, {"input.refused", std::move(refused)});
    append(std::move(b));
  }

  // The first refusal that needs no transition rule: the run has ended, a
  // kind that is no input, a module input the director's modules do not take.
  std::optional<Failure> input_problem(std::string_view kind, json::Value input) const {
    if (state_.ended()) return failure("run-ended", "run " + run_id_ + " has ended");
    if (kind == "input.refused") {
      return failure("invalid-request", "input.refused is the executor's record, never pushed");
    }
    auto of = classify_kind(kind);
    if (const auto* const* kernel = std::get_if<const KernelKind*>(&of);
        kernel != nullptr && (*kernel)->cls != EventClass::input) {
      return failure("invalid-request", std::string(kind) + " is not an input");
    }
    const auto* m = std::get_if<ModuleKind>(&of);
    if (m == nullptr) return std::nullopt;
    if (m->cls != EventClass::input) return failure("invalid-request", std::string(kind) + " is not an input");
    auto name = std::string(m->module);
    const auto* module = find_module(modules_, m->module);
    if (module == nullptr) {
      return failure("unknown-module", std::string(kind) + ": the run declares no module " + name);
    }
    const auto* spec = module->spec().input(m->name);
    if (spec == nullptr) return failure("invalid-input", name + " has no input " + std::string(m->name));
    auto slot = input.find("data")->find("data");
    Issues issues;
    if (slot) shape::check(*slot, *spec->data, "", issues);
    if (issues.empty()) return std::nullopt;
    return failure("invalid-input", std::string(kind) + ": " + joined(issues));
  }

  // --- outcomes ---

  void settle_answer(SettleQueue::iterator at) {
    Settled s = std::move(*at);
    settled_->erase(at);
    auto it = std::find_if(calls_.begin(), calls_.end(), [&](const Call& c) { return c.id == s.id; });
    if (it == calls_.end()) return;
    Call call = std::move(*it);
    calls_.erase(it);
    settle(call.intent, recorded(call, s.answer));
  }

  static std::string unrecordable(const Event& intent, std::string_view issues) {
    return failed_result(
        failure("invalid-output",
                asked(intent).spelled() + " answered an output the protocol cannot record: " + std::string(issues)));
  }

  // What an answer comes to as a result to record: redacted of secret
  // material, which is kept beside the log, and with the bytes it handed
  // over put into the run.
  std::string recorded(const Call& call, const Answer& answer) {
    if (const auto* threw = std::get_if<PortThrew>(&answer)) {
      return failed_result(failure(call.aborted ? "aborted" : "port-error", threw->message));
    }
    const auto& given = std::get<json::Shared>(answer);
    auto v = given.value();
    auto ok = v.find("ok");
    if (!ok || !ok->is_bool()) return unrecordable(call.intent, "ok must be a boolean");
    auto result = [&](std::string_view key, json::Value held) {
      std::string out;
      json::Writer(out).begin_object().key("ok").boolean(ok->boolean()).key(key).value(held).end_object();
      return out;
    };
    if (!ok->boolean()) {
      auto error = v.find("error");
      return error ? result("error", *error) : unrecordable(call.intent, "error must be a Failure (was missing)");
    }
    auto held = v.find("output");
    if (!held) return unrecordable(call.intent, "output must be present");
    auto output = given.at(*held);
    auto a = asked(call.intent);
    if (a.op != nullptr) {
      output = redact(*a.op, output, ex_.envelopes);
    } else if (call.output != nullptr) {
      auto issues = shape::check(output.value(), *call.output, "");
      if (!issues.empty()) return unrecordable(call.intent, joined(issues));
    }
    auto put = call.bytes != nullptr ? call.bytes->put_handed(output) : Result<json::Shared, Failure>(output);
    if (!put) return failed_result(put.error());
    return result("output", put->value());
  }

  // Records a call's outcome and, while the run is live, decides on it. An
  // answer the log cannot take is recorded as the call's failure.
  void settle(const Event& intent, std::string_view result) {
    auto draft = [&](std::string_view r) {
      std::string data;
      json::Writer w(data);
      w.begin_object().key("intentId").string(intent.intent_id().value_or("")).key("result").raw(r).end_object();
      return Draft{"outcome" + std::string(intent.kind()).substr(6), std::move(data), std::string(intent.id())};
    };
    Batch b{state_};
    auto event = add(b, draft(result));
    if (!event) {
      const auto& [why, f] = event.error();
      if (why == Rejection::Why::illegal) {
        return refuse_run(
            Failure{.message = "the outcome of " + std::string(intent.kind()) + " rejected: " + f.message});
      }
      auto instead = why == Rejection::Why::too_large
                         ? failed_result(f)
                         : unrecordable(intent, replaced(f.message, "data.result.output.", ""));
      event = add(b, draft(instead));
      if (!event) return refuse_run(std::move(event).error().failure);
    }
    decide(b, OutcomeCause{*event, intent}, event->id());
    append(std::move(b));
  }

  // --- deciding ---

  // Stages what the director decides on a cause and, when that ends the run,
  // the stop of each live sidecar.
  void decide(Batch& b, const Cause& cause, std::string_view cause_id, bool cancel = false) {
    if (b.state.ended()) return;
    auto caused = [&](std::string_view kind, std::string data) {
      must(b, {std::string(kind), std::move(data), std::string(cause_id)});
    };
    // `decide` sees the change of director it decides under, and the change
    // stays whatever it returns.
    if (auto resolved = resolution(b.state)) caused("director.resolved", std::move(*resolved));

    auto failed = decide_on(b, cause, cause_id, cancel);
    // A cancel ends the run whatever the director makes of it.
    if (cancel) {
      caused("run.cancelled", "{}");
    } else if (failed) {
      std::string data;
      json::Writer w(data);
      w.begin_object().key("error");
      write_failure(w, *failed);
      w.end_object();
      caused("run.failed", std::move(data));
    }
    if (!b.state.ended()) return;
    std::vector<std::string> live;
    for (const auto& s : b.state.isolation) {
      if (s.status == SidecarStatus::live) live.push_back(s.sidecar_id);
    }
    for (const auto& id : live) {
      std::string data;
      json::Writer w(data);
      w.begin_object().key("intentId").string("stop-" + fnv1a64_hex(id));
      w.key("input").begin_object().key("sidecarId").string(id).end_object().end_object();
      must(b, {"intent.isolation.stop", std::move(data)});
    }
  }

  // Asks the director and stages its commands, all of them or, with the
  // failure to record, none. Of a cancel's only what it appends is taken.
  std::optional<Failure> decide_on(Batch& b, const Cause& cause, std::string_view cause_id, bool cancel) {
    if (director_ == nullptr) {
      return failure("director-not-found", "no director resolves " + b.state.status.director_ref.value_or(""));
    }
    auto ref = std::string(director_->ref());
    auto decision = director_->decide(b.state, cause);
    if (const auto* threw = std::get_if<Thrown>(&decision)) {
      return failure("director-error",
                     "director " + ref + " threw deciding " + std::string(cause_name(cause)) + ": " + threw->message);
    }
    auto& commands = std::get<std::vector<Command>>(decision);
    if (cancel) std::erase_if(commands, [](const Command& c) { return !std::holds_alternative<Append>(c); });
    if (commands.empty()) return std::nullopt;
    if (auto why = check_commands(commands, ref, modules_)) return failure("invalid-commands", *why);
    const auto before = std::make_unique<Batch>(b);
    for (const auto& command : commands) {
      auto event = add(b, drafted(command, cause_id));
      if (event) continue;
      b = *before;
      auto f = std::move(event).error().failure;
      if (f.code == "malformed") {
        f.code = "invalid-commands";
        if (const auto* issue = std::get_if<Issue>(&command)) {
          f.message = "issue of " + issue->port + "." + issue->op + ": " + replaced(f.message, "data.input.", "input.");
        }
      }
      return f;
    }
    return std::nullopt;
  }

  // The event a command asks for. An intent names no cause: its batch says
  // what it follows.
  Draft drafted(const Command& command, std::string_view cause_id) {
    std::string data;
    json::Writer w(data);
    auto intent = [&](std::string kind, const std::optional<std::string>& id, const std::optional<std::string>& key,
                      const json::Shared& input) {
      w.begin_object().key("intentId").string(id ? *id : opt().ids.next());
      if (key) w.key("key").string(*key);
      w.key("input").value(input.value()).end_object();
      return Draft{std::move(kind), std::move(data)};
    };
    auto event = [&](std::string kind, std::string_view key, const json::Shared& held) {
      w.begin_object();
      if (!held.empty()) w.key(key).value(held.value());
      w.end_object();
      return Draft{std::move(kind), std::move(data), std::string(cause_id)};
    };
    if (const auto* a = std::get_if<Append>(&command)) {
      return {a->kind, json::to_string(a->data.value()), std::string(cause_id)};
    }
    if (const auto* i = std::get_if<Issue>(&command)) {
      return intent("intent." + i->port + "." + i->op, i->intent_id, std::nullopt, i->input);
    }
    if (const auto* m = std::get_if<ModuleCommand>(&command)) {
      if (m->kind.starts_with("intent.")) return intent(m->kind, m->intent_id, m->key, m->data);
      return event(m->kind, "data", m->data);
    }
    if (const auto* c = std::get_if<Complete>(&command)) return event("run.completed", "output", c->output);
    return event("run.failed", "error", std::get<Fail>(command).error);
  }

  // The `director.resolved` owed when the one deciding is not the one the
  // log names.
  std::optional<std::string> resolution(const RunState& state) const {
    const auto& current = state.status.director_hash;
    auto hash = director_ != nullptr ? std::string(director_->hash()) : current.value_or("");
    if (current == hash) return std::nullopt;
    std::string data;
    json::Writer w(data);
    w.begin_object().key("directorRef").string(state.status.director_ref.value_or("")).key("directorHash").string(hash);
    if (!modules_.empty()) {
      w.key("modules").begin_array();
      for (const auto* m : modules_) {
        w.begin_object().key("name").string(m->spec().name).key("version").integer(m->spec().version).end_object();
      }
      w.end_array();
    }
    w.end_object();
    return data;
  }

  // --- staging and appending ---

  // Makes the next event of the batch, judged as the log would judge it, and
  // applies it. What it answers is the event as it is decided on.
  Result<Event, Rejection> add(Batch& b, const Draft& draft) {
    auto id = opt().ids.next();
    auto at = opt().clock.now();
    Envelope envelope{run_id_, b.state.head + 1, id, at, draft.cause, {opt().executor_id, lease_}, draft.blobs};
    auto event = make_event(envelope, draft.kind, draft.data);
    if (!event) return Err{Rejection{Rejection::Why::malformed, failure("malformed", joined(event.error().issues))}};
    // The bytes its payloads name are listed beside them.
    auto listed = listed_bytes(event->root());
    if (listed) {
      envelope.blobs = *listed;
      event = make_event(envelope, draft.kind, draft.data);
      if (!event) return Err{Rejection{Rejection::Why::malformed, failure("malformed", joined(event.error().issues))}};
    }
    if (draft.data.size() + kEnvelopeRoom > kMaxEventBytes) {
      auto over = opt().blobs != nullptr ? std::optional<std::size_t>(0) : std::nullopt;
      if (auto why = too_large(event->root(), over)) {
        return Err{Rejection{Rejection::Why::too_large, failure("too-large", *why)}};
      }
    }
    if (auto f = validate_transition(b.state, *event)) {
      f->code = "invalid-transition";
      return Err{Rejection{Rejection::Why::illegal, std::move(*f)}};
    }
    auto stored = draft.stored ? make_event(envelope, draft.kind, *draft.stored) : event;
    if (!stored) return Err{Rejection{Rejection::Why::malformed, failure("malformed", joined(stored.error().issues))}};
    if (auto why = reduce_with(b.state, modules_, *event)) broke(Failure{.message = *why});
    if (event->cls() == EventClass::intent) {
      json::Shared input;
      if (event->is(Kernel::intent_inference_complete)) input = *hydrated(b.state, *event);
      b.intents.push_back({*event, std::move(input)});
    }
    b.events.push_back(std::move(*stored));
    return std::move(*event);
  }

  // Adds an event the executor itself makes, which is always legal: one that
  // is not is a fault here, and the run is refused rather than written wrong.
  void must(Batch& b, const Draft& draft) {
    auto event = add(b, draft);
    if (!event) broke(Failure{.message = draft.kind + " rejected: " + event.error().failure.message});
  }

  void broke(Failure why) {
    if (!broken_) broken_ = std::move(why);
  }

  void append(Batch&& b) {
    if (broken_) return refuse_run(std::move(*broken_));
    if (!b.events.empty()) committing_ = Commit{std::move(b)};
  }

  // Appends the batch, then calls the ports its intents ask in log order.
  // One that ends the run aborts the calls in flight and its own, but for
  // the stops of sidecars.
  bool commit() {
    auto& [batch, is_fence] = *committing_;
    auto expected = is_fence ? std::nullopt : std::optional<std::int64_t>(state_.head);
    auto appended = opt().log.append({run_id_, expected, lease_, batch.events});
    if (!appended) {
      if (appended.error() == AppendError::pending) return false;
      // Whether the batch landed is for whoever reads the log next.
      if (appended.error() == AppendError::unavailable) {
        finish(RunOutcome::lost);
      } else {
        lose(Hold::gone);
      }
      return true;
    }
    owed_ = owed_ || appended->owed;
    Commit done = std::move(*committing_);
    committing_.reset();
    if (done.fence) return true;
    bool ends = !state_.ended() && done.batch.state.ended();
    state_ = std::move(done.batch.state);
    for (auto& call : calls_) {
      if (!ends || is_stop(call.intent) || call.adapter == nullptr) continue;
      call.aborted = true;
      call.adapter->abort(call.id);
    }
    for (const auto& intent : done.batch.intents) dispatch(intent);
    return true;
  }

  // --- calls ---

  Result<json::Shared, Failure> hydrated(const RunState& state, const Event& intent) const {
    auto input = intent.shared(*intent.data().find("input"));
    const auto* op = asked(intent).op;
    if (op == nullptr) return input;
    return hydrate(state, *op, input, ex_.envelopes);
  }

  const ModuleOpSpec* module_op(const Asked& a) const {
    const auto* module = find_module(modules_, a.module);
    return module == nullptr ? nullptr : module->spec().op(a.name);
  }

  ModuleAdapter* module_adapter(std::string_view name) const {
    const auto& all = opt().modules;
    auto it = std::find_if(all.begin(), all.end(), [&](const ModuleAdapter* a) { return a->name() == name; });
    return it == all.end() ? nullptr : *it;
  }

  // Calls the port an intent asks, or answers it here when none can be: a
  // port not given, an envelope not held, a run that has ended.
  void dispatch(const StagedIntent& staged) {
    const auto& intent = staged.event;
    CallId id = ex_.next_call++;
    auto a = asked(intent);
    auto answer_here = [&](std::string result) {
      calls_.push_back({id, intent, nullptr, nullptr, nullptr});
      settled_->push_back({id, document(std::move(result))});
    };
    auto input = staged.input.empty() ? hydrated(state_, intent) : Result<json::Shared, Failure>(staged.input);
    if (!input) return answer_here(failed_result(input.error()));

    Adapter* adapter = nullptr;
    const shape::Shape* output = nullptr;
    std::optional<std::string> key;
    if (a.op != nullptr) {
      if (opt().driven != nullptr && opt().driven->serves(a.op->port)) adapter = opt().driven;
      if (adapter == nullptr && intent.is(Kernel::intent_tools_list)) {
        return answer_here(R"({"ok":true,"output":{"tools":[]}})");
      }
    } else {
      const auto* spec = module_op(a);
      auto* held = module_adapter(a.module);
      if (spec != nullptr && held != nullptr && held->serves(a.name)) {
        adapter = held;
        output = spec->output;
      }
      auto given = intent.data().find_string("key");
      key = given ? std::string(*given) : run_id_ + "/" + std::string(intent.intent_id().value_or(""));
    }
    if (adapter == nullptr) {
      auto port = a.op != nullptr ? std::string(a.op->port_name) : a.spelled();
      return answer_here(failed_result(failure("port-error", "no adapter for " + port)));
    }
    if (state_.ended() && !is_stop(intent)) return answer_here(failed_result(failure("aborted", "aborted")));
    auto intent_id = intent.intent_id().value_or("");
    auto bytes = std::make_shared<CallBytes>(opt().blobs, run_id_);
    calls_.push_back({id, intent, adapter, bytes, output});
    adapter->call(PortCall{id, a.op, a.module, a.name, *input, document(port_context(state_, intent_id, key)),
                           intent_id, std::move(bytes)},
                  Reply(settled_, id));
  }

  // More than an event's envelope takes, so a payload well under the limit
  // is not measured again.
  static constexpr std::size_t kEnvelopeRoom = 4096;

  Executor::Shared& ex_;
  std::string run_id_;
  Phase phase_ = Phase::start;
  RunState state_;
  Director* director_ = nullptr;
  Modules modules_;

  bool lease_wanted_ = false;
  Hold hold_ = Hold::none;
  std::int64_t lease_ = 0;
  std::uint64_t leased_at_ = 0;  // when what confirmed the lease last was asked
  std::optional<std::uint64_t> renewing_at_;
  bool owed_ = false;  // the node still owes its duties, so the run is released unfinished

  std::optional<Commit> committing_;
  std::optional<Failure> broken_;  // code this executor was given, or its own, broke what it must keep
  std::vector<Event> recovery_;
  std::size_t next_recovery_ = 0;
  std::optional<CallId> recovering_;  // the call recovery waits for
  std::vector<json::Shared> inputs_;  // pulled, taken in turn, acked together
  std::size_t next_input_ = 0;
  std::vector<std::string> acks_;
  std::vector<Call> calls_;  // in the order made
  std::shared_ptr<SettleQueue> settled_ = std::make_shared<SettleQueue>();
  std::optional<RunResult> result_;
};

bool RunHandle::done() const {
  return task_->finished();
}
const RunResult& RunHandle::result() const {
  return task_->result();
}

Executor::Executor(ExecutorOptions options) : shared_(std::make_unique<Shared>(Shared{std::move(options)})) {}
Executor::~Executor() = default;

Result<RunHandle, Failure> Executor::run(std::string_view run_id) {
  if (shared_->stopped) return Err{failure("stopped", "the executor was stopped")};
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

}  // namespace corbits
