// The engine of durable functions. A decision books what the cause means for
// the steps, runs the function from its beginning over the steps it was handed
// before, holds what it does against the log, and then hands it what is new.
//
// Each command is folded into a copy of the state as it is given, so every
// question below is asked of the log as it will stand.
#include "corbits/durable.hpp"

#include <algorithm>
#include <cmath>
#include <deque>
#include <map>
#include <set>

#include "corbits/clock.hpp"
#include "corbits/refs.hpp"
#include "corbits/shape.hpp"
#include "corbits/values.hpp"
#include "durable_log.hpp"

namespace corbits::durable {
namespace {

using log::kDayMs;
using log::kDeepest;
using log::kLongestMs;
using log::kMostAttempts;
// How deep a value an event of the module may hold: the event, its data and
// the module's lie around it.
constexpr int kDeepestNoted = json::Document::kMaxDepth - 3;

template <class Write>
std::string written(Write write) {
  std::string out;
  json::Writer w(out);
  write(w);
  return out;
}
template <class Write>
Value value_of(Write write) {
  return *json::parse_shared(written(write));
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
Value failure_value(const Failure& f) {
  return value_of([&](json::Writer& w) { write_failure(w, f); });
}
Value failure_value(std::string code, std::string message) {
  return failure_value(failure(std::move(code), std::move(message)));
}
Failure failure_from(const Value& v) {
  Failure f;
  f.message = std::string(v.value().find_string("message").value_or(""));
  if (auto code = v.value().find_string("code")) f.code = std::string(*code);
  if (auto retryable = v.value().find("retryable")) f.retryable = retryable->boolean();
  if (auto after = v.value().find("retryAfterMs")) f.retry_after_ms = after->number();
  if (auto rule = v.value().find_string("rule")) f.rule = std::string(*rule);
  return f;
}

// --- records ---

void write_retry(json::Writer& w, const Retry& r) {
  auto codes = [&](std::string_view key, const std::vector<std::string>& list) {
    if (list.empty()) return;
    w.key(key).begin_array();
    for (const auto& code : list) w.string(code);
    w.end_array();
  };
  w.key("retry").begin_object().key("attempts").integer(r.attempts).key("backoffMs").integer(r.backoff_ms);
  if (r.max_backoff_ms) w.key("maxBackoffMs").integer(*r.max_backoff_ms);
  codes("only", r.only);
  codes("unless", r.unless);
  w.end_object();
}

void write_request(json::Writer& w, const detail::Request& r) {
  w.key(r.key).value(r.ask.value());
  if (r.retry) write_retry(w, *r.retry);
  if (r.timeout_ms) w.key("timeoutMs").integer(*r.timeout_ms);
  if (r.idempotent) w.key("idempotent").boolean(true);
  if (r.output_as) w.key("outputAs").string(*r.output_as);
  if (r.undo) {
    w.key("undo").begin_object();
    write_request(w, *r.undo);
    w.end_object();
  }
}

// The record of the step `undo-<s>`: the undo as the step's record holds it,
// with the step's output put into `with` where it is known.
Value undo_record(const log::Record& undo, const Value& whole, const std::optional<Value>& output) {
  return value_of([&](json::Writer& w) {
    w.begin_object();
    for (auto m : whole.value().members()) {
      if (m.key == "outputAs") continue;
      w.key(m.key);
      if (m.key != undo.key || !undo.output_as || !output) {
        w.value(m.value);
        continue;
      }
      w.begin_object();
      for (auto a : m.value.members()) {
        w.key(a.key);
        if (a.key != "with") {
          w.value(a.value);
          continue;
        }
        w.begin_object();
        // A log another wrote may hold the key already, and an object holds
        // none twice.
        for (auto given : a.value.members()) {
          if (given.key != *undo.output_as) w.key(given.key).value(given.value);
        }
        w.key(*undo.output_as).value(output->value()).end_object();
      }
      w.end_object();
    }
    w.end_object();
  });
}

// --- a step asked for against the log's ---

bool is_sleep(std::string_view key) {
  return key == "sleep" || key == "until";
}

// Whether what is asked is what the log's step asked. The keys that count are
// named, since the log's record may hold one this version does not know.
bool same(const detail::Request& asked, const log::Record& held) {
  if (is_sleep(asked.key)) return is_sleep(held.key);
  if (asked.key != held.key) return false;
  auto equal = [&](auto... keys) {
    auto one = [&](std::string_view key) {
      auto a = asked.ask.value().find(key), b = held.ask.value().find(key);
      return a && b ? json::equal(*a, *b) : !a && !b;
    };
    return (one(keys) && ...);
  };
  if (asked.key == "call") return equal("tool", "with");
  if (asked.key == "op") return equal("module", "op", "with");
  if (asked.key == "child") return equal("director", "with");
  if (asked.key == "prompt") return equal("about");
  if (asked.key == "gate") return equal("type");
  if (asked.key == "signal") return equal("name", "of");
  if (asked.key == "input") return equal("kind");
  if (asked.key == "undo") return equal("step");
  return true;  // a `message` or a `now`, told by its kind
}

std::string quoted(std::string_view text) {
  return '"' + std::string(text) + '"';
}

// Why no log could hold this step, or none. The function fails where it asks,
// and may handle that.
std::optional<std::string> refusal(const detail::Request& r) {
  if (auto why = log::ask_refusal(r.key, r.ask.value())) return why;
  auto within = [](std::int64_t n, std::int64_t from, std::int64_t to) { return n >= from && n <= to; };
  if (r.retry) {
    if (!within(r.retry->attempts, 1, kMostAttempts)) return "a step is tried 1 to 1000 times";
    if (!within(r.retry->backoff_ms, 0, kDayMs) || !within(r.retry->max_backoff_ms.value_or(0), 0, kDayMs)) {
      return "a retry waits from 0 ms to a day";
    }
  }
  if (!within(r.timeout_ms.value_or(1), 1, kLongestMs)) return "a step is given 1 ms to 100 years";
  if (r.output_as) {
    if (auto why = log::output_refusal(r.ask.value(), *r.output_as)) return why;
  }
  if (r.undo) return r.key == "undo" ? "an undo has no undo" : refusal(*r.undo);
  return std::nullopt;
}

// What is asked for by a step, or by its undo; no key for no undo.
struct Asked {
  std::string_view key{};
  json::Value ask{};
  bool lacks_output = false;  // that is still to be put into its `with`
};

// What the function's code carries, and the run declares.
struct Carried {
  Modules modules;
  std::vector<ModuleRef> declared;
  const std::optional<std::vector<Director*>>& directors;

  // Why a step is refused for what is carried, or none. That a part is lacking
  // comes before that an op's arguments do not fit.
  [[nodiscard]] std::optional<Failure> judge(const Asked& step, const Asked& undo) const {
    const Asked* const both[] = {&step, &undo};
    for (const auto* asked : both) {
      if (auto why = lacks(asked->key, asked->ask)) return failure("not-carried", std::move(*why));
    }
    for (const auto* asked : both) {
      if (asked->lacks_output) continue;
      if (auto why = refuses(asked->key, asked->ask)) return failure("invalid-arguments", std::move(*why));
    }
    return std::nullopt;
  }

 private:
  // What is asked for that is not there to be asked, or none.
  [[nodiscard]] std::optional<std::string> lacks(std::string_view key, json::Value ask) const {
    auto text = [&](std::string_view of) { return ask.find_string(of).value_or(""); };
    auto none = [](std::string_view what, std::string_view name) {
      return "the director of this run carries no " + std::string(what) + " " + quoted(name);
    };
    if (key == "op") {
      if (module(text("module")) == nullptr) return none("module", text("module"));
      if (op(ask) == nullptr) return none("op", std::string(text("module")) + ":" + std::string(text("op")));
    }
    if (key == "input") {
      auto kind = classify_kind(text("kind"));
      const auto* input = std::get_if<ModuleKind>(&kind);
      auto name = input == nullptr ? std::string_view() : input->module;
      if (module(name) == nullptr) return none("module", name);
    }
    auto named = [&](const auto* d) { return d->ref() == text("director"); };
    if (key == "child" && directors && std::none_of(directors->begin(), directors->end(), named)) {
      return none("director", text("director"));
    }
    return std::nullopt;
  }
  // Why the module of an op refuses its `with`, or none.
  [[nodiscard]] std::optional<std::string> refuses(std::string_view key, json::Value ask) const {
    const auto* asked = key == "op" ? op(ask) : nullptr;
    if (asked == nullptr) return std::nullopt;
    auto null = json::null();
    auto issues = shape::check(ask.find("with").value_or(null.value()), *asked->input, "");
    if (issues.empty()) return std::nullopt;
    return "intent." + std::string(ask.find_string("module").value_or("")) + ":" + std::string(asked->name) + ": " +
           corbits::joined(issues);
  }

  [[nodiscard]] const Module* module(std::string_view name) const {
    const auto* held = find_module(modules, name);
    if (held == nullptr) return nullptr;
    auto is_it = [&](const ModuleRef& ref) { return ref.name == name && ref.version == held->spec().version; };
    return std::any_of(declared.begin(), declared.end(), is_it) ? held : nullptr;
  }
  [[nodiscard]] const ModuleOpSpec* op(json::Value ask) const {
    const auto* of = module(ask.find_string("module").value_or(""));
    return of == nullptr ? nullptr : of->spec().op(ask.find_string("op").value_or(""));
  }
};

Asked asked_by(const detail::Request& r) {
  return {r.key, r.ask.value(), r.output_as.has_value()};
}

// The ids the steps of one run of a function take, by their names.
class Names {
 public:
  Names() = default;
  // One that goes on from another and leaves it as it is.
  explicit Names(const Names* from) : from_(from) {}

  // Gives a step its id. A name that comes again is numbered on from its last
  // number, since the ids before that are taken for good.
  std::string next(const std::string& name) {
    auto number = last(name);
    auto id = number == 0 ? step_id(name) : std::string();
    if (number == 0) number = 1;
    while (id.empty() || taken(id)) id = step_id(name + "-" + std::to_string(++number));
    numbers_.insert_or_assign(name, number);
    places_.emplace(id, places_.size());
    return id;
  }
  [[nodiscard]] bool taken(std::string_view id) const {
    return places_.contains(id) || (from_ != nullptr && from_->taken(id));
  }
  [[nodiscard]] std::size_t place(std::string_view id) const { return places_.find(id)->second; }
  [[nodiscard]] std::size_t count() const { return places_.size(); }

 private:
  [[nodiscard]] int last(std::string_view name) const {
    auto it = numbers_.find(name);
    if (it != numbers_.end()) return it->second;
    return from_ == nullptr ? 0 : from_->last(name);
  }
  const Names* from_ = nullptr;
  std::map<std::string, int, std::less<>> numbers_;         // the last each name took
  std::map<std::string, std::size_t, std::less<>> places_;  // every id, and in what order
};

}  // namespace

namespace detail {

// The function while it runs: the steps it began and waits for, and what it
// did since it was last looked at.
class Run {
 public:
  // A step's record as the log holds it, by the step's id.
  using Records = std::map<std::string, log::Record, std::less<>>;
  Run(const Records& records, Carried what) : carried(std::move(what)), records_(records) {}

  // Answers false for a step that is refused, which is over at once.
  bool begin(StepWait& wait) {
    if (muted) return true;
    if (auto why = refused(wait.request())) {
      wait.settle(Err{std::move(*why)});
      return false;
    }
    wait.turn_ = ++turns_;
    fresh_.emplace(wait.turn_, &wait);
    return true;
  }

  // A step whose wait is gone: let go, or handed over and done with.
  void forget(StepWait& wait) {
    fresh_.erase(wait.turn_);
    if (wait.id_.empty()) return;
    waiting_.erase(wait.id_);
    let_go_.push_back(std::move(wait.id_));
  }

  // Gives a step just begun its id, and takes it among those waited for.
  const std::string& place(StepWait& wait) {
    wait.turn_ = 0;
    wait.id_ = names_.next(wait.request().name);
    waiting_.emplace(wait.id_, &wait);
    return wait.id_;
  }

  // The wait for a step it is about to be handed, or null when it waits for
  // no such step.
  [[nodiscard]] StepWait* take(std::string_view id) {
    auto it = waiting_.find(id);
    if (it == waiting_.end()) return nullptr;
    auto* wait = it->second;
    waiting_.erase(it);
    wait->id_.clear();
    return wait;
  }

  [[nodiscard]] bool began(std::string_view id) const { return names_.taken(id); }
  [[nodiscard]] std::size_t count() const { return names_.count(); }
  [[nodiscard]] bool waits_for(std::string_view id) const { return waiting_.contains(id); }
  [[nodiscard]] bool waits() const { return !waiting_.empty() || !fresh_.empty(); }

  // What it began since it was last asked, in no log yet, in the order begun.
  [[nodiscard]] std::vector<StepWait*> take_fresh() {
    std::vector<StepWait*> out;
    for (const auto& [_, wait] : std::exchange(fresh_, {})) out.push_back(wait);
    return out;
  }
  // What it let go since, in the order begun.
  [[nodiscard]] std::vector<std::string> take_let_go() {
    auto ids = std::exchange(let_go_, {});
    std::sort(ids.begin(), ids.end(), [&](const auto& a, const auto& b) { return names_.place(a) < names_.place(b); });
    return ids;
  }

  bool muted = false;
  const Carried carried;

 private:
  // Why a step is refused, or none. A fault of the function's own comes before
  // what its code lacks, and that before an op's arguments.
  std::optional<Failure> refused(const Request& r) const {
    if (auto why = refusal(r)) return Failure{.message = std::move(*why)};
    if (r.key == "undo") {
      if (auto why = no_undo(r.ask.value())) return Failure{.message = std::move(*why)};
    }
    auto why = carried.judge(asked_by(r), r.undo ? asked_by(*r.undo) : Asked{});
    return why && is_held(r) ? std::nullopt : why;
  }

  // Whether the log holds what is asked for as the step it would be, were the
  // function to wait here: it then goes on by the log, whatever the code lacks
  // by now. The undo is compared only where it is what lacks, since the undo
  // that is made is the record's.
  bool is_held(const Request& r) const {
    Names names(&names_);
    for (const auto& [_, wait] : fresh_) names.next(wait->request().name);
    auto held = records_.find(names.next(r.name));
    if (held == records_.end() || !same(r, held->second)) return false;
    if (!r.undo || !carried.judge(asked_by(*r.undo), {})) return true;
    auto undo = held->second.undo.empty() ? std::nullopt : log::read_undo(held->second.undo);
    return undo && undo->output_as == r.undo->output_as && same(*r.undo, *undo);
  }

  // Why it may not ask for the undo of a step. It is asked what this run of
  // the function has begun and was handed, and not the log, which knows more
  // of a function run again than of one run for the first time.
  std::optional<std::string> no_undo(json::Value ask) const {
    auto step = std::string(ask.find_string("step").value_or(""));
    if (!began(step)) return quoted(step) + " is no step begun";
    if (waits_for(step)) return quoted(step) + " is still waited for";
    auto record = records_.find(step);
    if (record == records_.end() || record->second.undo.empty()) return quoted(step) + " has no undo";
    return std::nullopt;
  }

  const Records& records_;
  std::uint64_t turns_ = 0;
  std::map<std::uint64_t, StepWait*> fresh_;
  std::map<std::string, StepWait*, std::less<>> waiting_;
  std::vector<std::string> let_go_;
  Names names_;
};

StepWait::~StepWait() {
  if (turn_ != 0 || !id_.empty()) run_->forget(*this);
}
bool StepWait::refused() {
  return !run_->begin(*this);
}

void start(PromiseBase& flow, Branches* branch_of) {
  flow.branch_of = branch_of;
  flow.handle.resume();
}

void go_on(PromiseBase& flow) {
  for (auto* p = &flow;;) {
    if (const auto* f = p->on->uncaught()) {
      p->fail(*f);
    } else {
      p->handle.resume();
    }
    auto* above = p->branch_of;
    if (!p->ended() || above == nullptr || !above->branch_ended(*p)) return;
    p = above->owner;
  }
}

}  // namespace detail

// --- what a function asks with ---

namespace {

detail::Request call_request(std::string tool, const Value& with) {
  auto ask = json::object({{"tool", json::text(tool)}, {"with", with}});
  return {.key = "call", .ask = std::move(ask), .name = std::move(tool)};
}
detail::Request op_request(const std::string& module, std::string op, const Value& with) {
  auto ask = json::object({{"module", json::text(module)}, {"op", json::text(op)}, {"with", with}});
  return {.key = "op", .ask = std::move(ask), .name = std::move(op)};
}
detail::Request child_request(std::string director, const Value& with, const std::optional<std::string>& hash) {
  auto ask = value_of([&](json::Writer& w) {
    w.begin_object().key("director").string(director);
    if (hash) w.key("hash").string(*hash);
    w.key("with");
    if (with.empty()) {
      w.null();
    } else {
      w.value(with.value());
    }
    w.end_object();
  });
  return {.key = "child", .ask = std::move(ask), .name = std::move(director)};
}

}  // namespace

Undo::Undo(detail::Request request) : request_(std::move(request)) {
  request_.idempotent = true;
  request_.retry = Retry{.attempts = 10, .backoff_ms = 1000};
}
Undo Undo::call(std::string tool, Value with) {
  return Undo(call_request(std::move(tool), with));
}
Undo Undo::op(std::string module, std::string op, Value with) {
  return Undo(op_request(module, std::move(op), with));
}
Undo Undo::child(std::string director, Value with, std::optional<std::string> hash) {
  return Undo(child_request(std::move(director), with, hash));
}

Step Context::call(std::string tool, Value with) {
  return {run_, call_request(std::move(tool), with)};
}
Step Context::op(std::string module, std::string op, Value with) {
  const auto* carried = find_module(run_.carried.modules, module);
  const auto* spec = carried == nullptr ? nullptr : carried->spec().op(op);
  auto request = op_request(module, std::move(op), with);
  request.idempotent = spec != nullptr && spec->idempotent;
  return {run_, std::move(request)};
}
Step Context::child(std::string director, Value with, std::optional<std::string> hash) {
  return {run_, child_request(std::move(director), with, hash)};
}
Step Context::prompt(Source source, std::string instructions, std::string_view about) {
  auto ask = value_of([&](json::Writer& w) {
    w.begin_object().key("source").begin_object().key("sourceId").string(source.source_id);
    if (source.model) w.key("model").string(*source.model);
    w.end_object().key("instructions").string(instructions).key("about").string(about).end_object();
  });
  return {run_, {.key = "prompt", .ask = std::move(ask), .name = "prompt", .idempotent = true}};
}
Step Context::gate(GateType type, std::optional<Value> request) {
  auto ask = value_of([&](json::Writer& w) {
    w.begin_object().key("type").string(type == GateType::approval ? "approval" : "answer");
    if (request && !request->empty()) w.key("request").value(request->value());
    w.end_object();
  });
  return {run_, {.key = "gate", .ask = std::move(ask), .name = "gate"}};
}
Step Context::signal(std::string name, std::optional<std::string> correlation_id) {
  auto ask = value_of([&](json::Writer& w) {
    w.begin_object().key("name").string(name);
    if (correlation_id) w.key("of").string(*correlation_id);
    w.end_object();
  });
  return {run_, {.key = "signal", .ask = std::move(ask), .name = std::move(name)}};
}
Step Context::message() {
  return {run_, {.key = "message", .ask = json::object({}), .name = "message"}};
}
Step Context::input(std::string kind) {
  return {run_, {.key = "input", .ask = json::object({{"kind", json::text(kind)}}), .name = "input"}};
}
Step Context::sleep(std::int64_t ms) {
  auto ask = value_of([&](json::Writer& w) { w.begin_object().key("ms").integer(ms).end_object(); });
  return {run_, {.key = "sleep", .ask = std::move(ask), .name = "sleep"}};
}
Step Context::until(std::string iso_time) {
  return {run_, {.key = "until", .ask = json::object({{"at", json::text(iso_time)}}), .name = "sleep"}};
}
Step Context::now() {
  return {run_, {.key = "now", .ask = json::object({}), .name = "now"}};
}
Step Context::undo(std::string step) {
  auto ask = json::object({{"step", json::text(step)}});
  return {run_, {.key = "undo", .ask = std::move(ask), .name = "undoing-" + step}};
}
bool Context::mute(bool on) {
  return std::exchange(run_.muted, on);
}

bool approved(const Value& answer) {
  return !answer.empty() && answer.value().find_string("decision") == "approved";
}

// --- the engine ---

namespace {

using log::Attempt;
using log::Record;

const std::vector<const Module*>& own_module() {
  static const std::vector<const Module*> kOwn = {&module()};
  return kOwn;
}

class Engine {
 public:
  Engine(const DirectorOptions& options, Modules modules, const RunState& state, const Cause& cause)
      : options_(options),
        cause_(cause),
        s_(state),
        facts_(log::facts(state)),
        run_(records_, {modules, declared_modules(state), options.children}),
        context_(run_) {
    for (const auto& [id, view] : s_.steps) {
      // One that cannot be read is booked as a step that asks for nothing.
      auto record = log::read_record(id, log::held(view.input)).value_or(Record{});
      if (log::is_functions(id) && !record.key.empty()) steps_.push_back(id);
      if (log::is_functions(id) && (view.phase == StepPhase::completed || view.phase == StepPhase::failed)) {
        settled_.push_back(id);
      }
      if (view.input_id) taken_.insert(*view.input_id);
      records_.emplace(id, std::move(record));
    }
    std::stable_sort(steps_.begin(), steps_.end(),
                     [&](const auto& a, const auto& b) { return record(a).n < record(b).n; });
    std::sort(settled_.begin(), settled_.end(),
              [&](const auto& a, const auto& b) { return view(a).settled_seq < view(b).settled_seq; });
    if (const auto* started = std::get_if<Started>(&cause)) {
      at_ = started->at;
    } else if (const auto* input = std::get_if<InputCause>(&cause)) {
      at_ = input->event.at();
    } else {
      at_ = std::get<OutcomeCause>(cause).event.at();
    }
  }

  Decision decide() {
    decide_on();
    if (broken_) return Thrown{std::move(*broken_)};
    return std::move(commands_);
  }

 private:
  [[nodiscard]] const StepView& view(std::string_view id) const { return s_.steps.find(id)->second; }
  [[nodiscard]] const StepView* find_view(std::string_view id) const {
    auto it = s_.steps.find(id);
    return it == s_.steps.end() ? nullptr : &it->second;
  }
  [[nodiscard]] const Record& record(std::string_view id) const { return records_.find(id)->second; }

  // --- the decision ---

  void decide_on() {
    const auto* input = std::get_if<InputCause>(&cause_);
    if (input != nullptr && input->event.is(Kernel::input_cancel)) return cancel();
    if (std::holds_alternative<Started>(cause_)) return go_on();

    bool over = !facts_.ended.empty();
    bool parked = log::is_parked(s_, facts_);
    auto gate = log::changed_gate(facts_.parks);
    // The settledSeq of the last step the function was handed, 0 for none.
    if (parked) {
      seen_ = facts_.parked->seen;
    } else if (!settled_.empty()) {
      seen_ = view(settled_.back()).settled_seq;
    }
    for (const auto* left : s_.parked_gates()) {
      if (!parked || left->gate_id != gate) others_.emplace_back(left->gate_id);
    }
    if (parked) {
      was_ = came_from(&gate);
    } else {
      was_ = came_from(others_.empty() ? nullptr : &others_.front());
    }
    bool tried = parked && s_.status.director_hash != facts_.parked->hash;

    if (input != nullptr && input->event.kind() == log::kStopKind) {
      // One of a function that is over is not heard, but a log this engine took
      // over may owe nothing more, and its run then ends.
      if (over) {
        clear_others();
        return undo();
      }
      return stop(input->event, *input->event.data().find("data"), "stopped");
    }
    if (input != nullptr && input->event.is(Kernel::input_answer) && !over) {
      auto at = input->event.data().find_string("gateId");
      auto answer = *input->event.data().find("answer");
      auto decision = answer.find_string("decision");
      bool own = parked && at == gate;
      bool other = std::find(others_.begin(), others_.end(), at) != others_.end();
      if (decision == "denied" && (own || other)) return stop(input->event, answer, "durable-changed");
      tried = tried || (own && decision == "approved");
    }
    book();
    // A retry whose answer is there already settles with the cause.
    while (settle_early()) {
    }
    begin_awaited_undos();
    clear_others();
    if (over) return undo();
    if (parked && !tried) return;
    if (parked) clear_gate(gate);
    if (auto problem = hold()) return park(*problem);
    go_on();
  }

  // The hash the run last went on under, none where that is the one it is
  // under now. Under the version that parked it, it never went on, so a park
  // that ends hands on what it said, and two bad deploys do not hide the good
  // one. The gate it is parked at says so, and not the record of the park,
  // which can be erased.
  std::optional<std::string> came_from(const std::string* gate) const {
    std::optional<std::string> hash;
    if (gate != nullptr) {
      if (auto park = s_.gate(*gate)->park()) hash = std::string(park->went_on);
    } else if (auto replaced = s_.replaced_hash()) {
      hash = std::string(*replaced);
    }
    return hash == s_.status.director_hash ? std::nullopt : hash;
  }

  // Another director left the run parked, such as a workflow document: its
  // answers would mean nothing to a function, and nobody else clears its gate.
  void clear_others() {
    for (const auto& gate : others_) clear_gate(gate);
  }

  void cancel() {
    for (const auto& id : open_steps(true)) {
      emit("cancel.propagated", [&](json::Writer& w) { w.key("stepId").string(id); });
    }
  }

  // The open steps in the order begun; then, where asked for, the undos, that
  // of the step begun last first, and those of steps that cannot be read by
  // their ids; and after all others the steps that cannot be read, by their
  // ids, undos of the kind too.
  std::vector<std::string> open_steps(bool undos) const {
    std::vector<std::string> out, undoing, unread;
    for (const auto& id : steps_) {
      if (log::open(view(id))) out.push_back(id);
      if (undos && is_open_undo(log::undo_id(id))) undoing.push_back(log::undo_id(id));
    }
    std::reverse(undoing.begin(), undoing.end());
    std::set<std::string_view> known(undoing.begin(), undoing.end());
    std::vector<std::string> others;
    for (const auto& [id, record] : records_) {
      if (record.key.empty()) {
        if (log::open(view(id))) unread.push_back(id);
      } else if (undos && !log::is_functions(id) && log::open(view(id)) && !known.contains(id)) {
        others.push_back(id);
      }
    }
    for (const auto* more : {&undoing, &others, &unread}) out.insert(out.end(), more->begin(), more->end());
    return out;
  }
  // Whether an undo that can be read is at work.
  bool is_open_undo(std::string_view id) const {
    const auto* v = log::is_undo(id) ? find_view(id) : nullptr;
    return v != nullptr && log::open(*v) && !record(id).key.empty();
  }

  // A stop, or a denial of the changed code, ends the function by a step of
  // its own: only a step that settled may let others go.
  void stop(const Event& event, json::Value given, std::string_view code) {
    if (log::is_parked(s_, facts_)) clear_gate(log::changed_gate(facts_.parks));
    clear_others();
    std::string id(log::kStopStep);
    begin(id, *json::parse_shared(R"({"stop":{}})"), 1);
    complete(id, given, event.input_id());
    last_ = id;
    auto reason = given.find_string("reason");
    end(failure(std::string(code),
                std::string(reason.value_or(code == "stopped" ? "the run was asked to stop" : "its function changed"))),
        reason ? std::optional<std::string>(*reason) : std::nullopt);
  }

  void park(const Problem& problem) {
    auto under = s_.status.director_hash.value_or("");
    auto write = [&](json::Writer& w) {
      w.key("problem").begin_object().key("why").string(problem.why);
      if (problem.step) w.key("step").string(*problem.step);
      w.end_object();
    };
    fact("parked", [&](json::Writer& w) {
      write(w);
      w.key("directorHash").string(under);
      if (was_) w.key("was").string(*was_);
      w.key("seen").integer(seen_);
    });
    // A gate for each park, so that an answer meant for an earlier problem
    // finds its gate closed.
    emit("gate.opened", [&](json::Writer& w) {
      w.key("gateId").string(log::changed_gate(facts_.parks)).key("type").string("approval");
      write(w.key("request").begin_object());
      w.end_object().key("parked").begin_object().key("directorHash").string(under);
      w.key("wentOnHash").string(was_.value_or(under)).end_object();
    });
  }

  // --- the function against its log ---

  // Runs the function over every step it was handed before, and says where it
  // no longer does what the log says it did.
  std::optional<Problem> hold() {
    for (const auto& [id, record] : records_) {
      if (record.key.empty() || (log::is_functions(id) && log::erased(view(id)))) return Problem{"unread", id};
    }
    // A run with no step has nothing it could do twice or skip.
    if (steps_.empty()) return std::nullopt;
    begin_function();
    for (; handed_ < settled_.size(); ++handed_) {
      const auto& step = view(settled_[handed_]);
      if (step.settled_seq > seen_) break;
      if (auto problem = strays()) return problem;
      auto* wait = run_.take(step.step_id);
      // One it began and has let go is handed to nobody.
      if (wait == nullptr && run_.began(step.step_id)) continue;
      if (wait == nullptr) return Problem{"gone", step.step_id};
      hand(*wait, step);
    }
    if (auto problem = strays()) return problem;
    // It stands where it stood.
    for (const auto& id : steps_) {
      if (!run_.began(id)) return Problem{"gone", id};
      if (view(id).phase == StepPhase::cancelled && run_.waits_for(id)) return Problem{"waits", id};
    }
    return std::nullopt;
  }

  // What the function did since it was last handed a step, against the log.
  std::optional<Problem> strays() {
    if (ended()) return Problem{"ends"};
    for (const auto& id : run_.take_let_go()) {
      // One that settled while the run was parked is only passed over.
      if (const auto* v = find_view(id); v != nullptr && log::open(*v)) return Problem{"lets-go", id};
    }
    for (auto* wait : run_.take_fresh()) {
      const auto& id = run_.place(*wait);
      auto held = records_.find(id);
      if (held == records_.end()) return Problem{"begins", id};
      if (!same(wait->request(), held->second)) return Problem{"asks", id};
    }
    return std::nullopt;
  }

  // Goes on from where the function stands: records what it does, and hands
  // it what settled, one step at a time, until it waits for the world.
  void go_on() {
    if (!function_) begin_function();
    for (;;) {
      if (ended()) return finish();
      write_down();
      if (const auto* step = next_settled()) {
        hand(*run_.take(step->step_id), *step);
      } else if (!settle_early()) {
        return;
      }
    }
  }

  void write_down() {
    for (const auto& id : run_.take_let_go()) {
      if (log::open(view(id))) let_go(id);
    }
    for (auto* wait : run_.take_fresh()) {
      const auto& id = run_.place(*wait);
      auto n = static_cast<std::int64_t>(run_.count());
      steps_.push_back(id);
      begin(id, value_of([&](json::Writer& w) {
              w.begin_object().key("n").integer(n);
              write_request(w, wait->request());
              w.end_object();
            }),
            1);
    }
  }

  void begin_function() {
    auto trigger = s_.status.trigger;
    auto payload = trigger.empty() ? std::nullopt : trigger.value().find("payload");
    auto given = payload ? trigger.at(*payload) : json::null();
    // A child is given what its parent gave it, not the wrapper its node
    // starts it with.
    if (s_.parent_run_id()) given = log::held(given.at(*given.value().find("input")));
    function_.emplace(options_.function(context_, std::move(given)));
    detail::start(function_->promise(), nullptr);
  }

  // One that waits for no step can never go on.
  bool ended() {
    auto& flow = function_->promise();
    if (!flow.ended() && !run_.waits())
      flow.fail(failure("not-a-step", "the function waits for something that is no step"));
    return flow.ended();
  }

  void hand(detail::StepWait& wait, const StepView& step) {
    last_ = step.step_id;
    if (step.phase == StepPhase::completed) {
      wait.settle(log::held(step.output));
    } else {
      wait.settle(Err{failure_from(step.error)});
    }
    detail::go_on(*wait.owner);
  }

  // The next settled step the function waits for. One it does not wait for by
  // now it let go, and never will.
  const StepView* next_settled() {
    while (handed_ < settled_.size()) {
      const auto& id = settled_[handed_++];
      if (run_.waits_for(id)) return &view(id);
    }
    return nullptr;
  }

  void finish() {
    auto result = function_->promise().result();
    if (!result) return end(std::move(result).error());
    for (const auto& id : open_steps(true)) let_go(id);
    auto output = result->empty() ? json::null() : *result;
    auto ref = json_ref(output.value());
    apply("run.completed",
          written([&](json::Writer& w) { w.begin_object().key("output").value(ref.value()).end_object(); }));
    commands_.emplace_back(Complete{std::move(ref)});
  }

  // The function is over: it is never run again, and what it did is undone.
  // Its children are asked to stop, and each is given the time of an attempt
  // to undo what it did. They are told the reason that came with the stop, or
  // else the code: an engine's own words are no other run's data.
  void end(Failure why, std::optional<std::string> reason = std::nullopt) {
    if (!why.code) why.code = "threw";
    // A child the node failed may give its code to the function, and an
    // executor may not write it.
    if (is_node_code(*why.code)) why.code = "child-failed";
    stopping_ = reason ? std::move(reason) : why.code;
    for (const auto& id : open_steps(false)) let_go(id);
    fact("ended", [&](json::Writer& w) { write_failure(w.key("error"), why); });
    for (const auto& id : steps_) {
      const auto* child = child_of(id);
      const auto& limit = record(id).timeout_ms;
      if (child != nullptr && is_stopping(*child) && limit) set_timer(log::quiet_id(id), *limit);
    }
    undo();
  }

  // --- undoing ---

  // Begins the undo whose turn it is, or ends the run. One at a time, the last
  // step begun first, once no child is stopping and no undo is at work. One
  // that the code does not carry fails as it begins, and the next has its turn.
  void undo() {
    let_go_unread();
    while (undo_next()) {
    }
  }
  // Lets go of the steps still open that cannot be read, which nothing may ever
  // settle, in a log whose function ended before they could be told so.
  void let_go_unread() {
    std::vector<std::string> unread;
    for (const auto& [id, record] : records_) {
      if (record.key.empty() && log::open(view(id))) unread.push_back(id);
    }
    if (unread.empty()) return;
    const auto* stopped = find_view(log::kStopStep);
    last_ = stopped != nullptr ? stopped->step_id : settled_.empty() ? std::string() : settled_.back();
    auto told = stopped == nullptr ? Value{} : log::held(stopped->output);
    auto why = told.empty() ? std::nullopt : told.value().find_string("reason");
    if (!why) why = facts_.ended.value().find_string("code");
    if (why) stopping_ = std::string(*why);
    for (const auto& id : unread) let_go(id);
  }
  // Whether an undo was begun.
  bool undo_next() {
    if (std::any_of(s_.children.begin(), s_.children.end(), [](const auto& c) { return is_stopping(c.second); })) {
      return false;
    }
    auto at_work = [](const auto& step) { return log::is_undo(step.first) && log::open(step.second); };
    if (std::any_of(s_.steps.begin(), s_.steps.end(), at_work)) return false;
    for (auto id = steps_.rbegin(); id != steps_.rend(); ++id) {
      if (!log::owes_undo(record(*id), view(*id), facts_)) continue;
      if (find_view(log::undo_id(*id)) == nullptr) return begin_undo(*id);
    }
    // That an undo was begun says that it was owed, though the doubt or the
    // record that said so cannot be read.
    std::string left;
    for (const auto& [id, undone] : s_.steps) {
      if (log::is_undo(id) && undone.phase != StepPhase::completed) {
        left += (left.empty() ? "" : ", ") + id.substr(log::undo_id("").size());
      }
    }
    auto error = facts_.ended;
    if (!left.empty()) {
      auto why = std::string(error.value().find_string("message").value_or(""));
      error = failure_value("not-undone", why + "; not undone: " + left);
    }
    apply("run.failed",
          written([&](json::Writer& w) { w.begin_object().key("error").value(error.value()).end_object(); }));
    commands_.emplace_back(Fail{std::move(error)});
    return false;
  }

  // Begins the undo of a step, once it need wait no longer; whether it did.
  bool begin_undo(const std::string& id) {
    if (!is_quiet(id)) return false;
    const auto& whole = record(id).undo;
    begin(log::undo_id(id), undo_record(*log::read_undo(whole), whole, known_output(id)), 1);
    return !broken_;
  }

  // Whether nothing the step began can still have its effect, or it was
  // waited for as long as one attempt may take.
  bool is_quiet(const std::string& id) {
    auto quiet = log::quiet_id(id);
    const auto* timer = s_.timer(quiet);
    if (log::unanswered(s_, view(id))) {
      if (timer != nullptr && timer->fired) return true;
      if (timer == nullptr && record(id).timeout_ms) set_timer(quiet, *record(id).timeout_ms);
      return false;
    }
    clear_unfired(quiet);
    return true;
  }

  // What the step's attempts gave, when it is all one value and an undo's
  // `with` may hold it.
  std::optional<Value> known_output(const std::string& id) const {
    const auto& v = view(id);
    if (log::erased(v)) return std::nullopt;
    std::vector<Value> given;
    if (v.phase == StepPhase::completed) given.push_back(log::held(v.output));
    for (const auto& late : facts_.late) {
      if (late.step != id) continue;
      if (late.output.empty()) return std::nullopt;
      given.push_back(late.output);
    }
    if (given.empty() || json::depth(given.front().value()) + 1 > kDeepest) return std::nullopt;
    for (const auto& other : given) {
      if (!json::equal(other.value(), given.front().value())) return std::nullopt;
    }
    return given.front();
  }

  // The step whose undo a step at work awaits, or none.
  std::optional<std::string> awaited_undo(std::string_view id) const {
    const auto& r = record(id);
    if (r.key != "undo" || view(id).phase != StepPhase::running) return std::nullopt;
    auto step = std::string(r.ask.value().find_string("step").value_or(""));
    return records_.contains(step) ? std::optional(std::move(step)) : std::nullopt;
  }
  bool may_begin_undo(const std::string& step) const {
    return find_view(log::undo_id(step)) == nullptr && log::owes_undo(record(step), view(step), facts_);
  }
  // Those that could not begin when they were asked for, and now may. Each was
  // owed then, though the doubt that said so may be one that cannot be read.
  void begin_awaited_undos() {
    for (const auto& id : steps_) {
      auto step = awaited_undo(id);
      if (step && find_view(log::undo_id(*step)) == nullptr && !record(*step).undo.empty()) begin_undo(*step);
    }
  }
  // An undo that settled for good settles every step that awaits it.
  void settle_awaiting(std::string_view undo) {
    for (const auto& id : steps_) {
      auto step = awaited_undo(id);
      if (step && log::undo_id(*step) == undo) settle_as(id, view(undo));
    }
  }
  void settle_as(const std::string& id, const StepView& undone) {
    if (log::erased(undone)) {
      return attempt_failed({id, view(id).attempt},
                            failure_value("unread", "what " + undone.step_id + " gave was erased"));
    }
    if (undone.phase == StepPhase::completed) return complete(id, log::held(undone.output).value());
    attempt_failed({id, view(id).attempt}, undone.error);
  }

  // --- the children of a function that is over ---

  // The child of the step's last attempt.
  const ChildView* child_of(std::string_view id) const {
    auto it = s_.children.find(log::child_run_id(s_.status.run_id.value_or(""), id, view(id).attempt));
    return it == s_.children.end() ? nullptr : &it->second;
  }
  // Whether it was asked to stop, and neither has ended nor was cancelled.
  static bool is_stopping(const ChildView& child) { return !child.cancel_input.empty() && child.end.empty(); }

  // --- what a cause means for the steps ---

  template <class Id>
  std::optional<Attempt> attempt_of(std::string_view id, Id make) const {
    return log::attempt_of(s_, id, make);
  }
  bool waits(const Attempt& a) const { return view(a.step).phase == StepPhase::running && view(a.step).attempt == a.k; }

  void book() {
    if (const auto* outcome = std::get_if<OutcomeCause>(&cause_)) return book_outcome(outcome->event, outcome->intent);
    const auto& event = std::get<InputCause>(cause_).event;
    auto data = event.data();
    if (event.is_module()) {
      auto held = data.find("data");
      return book_input(event, held ? event.shared(*held) : json::null());
    }
    switch (event.kernel()->id) {
      case Kernel::input_message: {
        auto message = *data.find("message");
        auto given = message.find("content");
        if (!given) given = message.find("payload");
        return book_input(event, given ? event.shared(*given) : json::null());
      }
      case Kernel::input_timer: return book_timer(data.find_string("timerId").value_or(""));
      case Kernel::input_signal: return book_signal(*data.find("payload"));
      case Kernel::input_answer: {
        const auto* step = find_view(data.find_string("gateId").value_or(""));
        if (step != nullptr && step->phase == StepPhase::running) {
          complete(std::string(step->step_id), *data.find("answer"), event.input_id());
        }
        return;
      }
      case Kernel::input_child_ended: return book_child(event);
      default: return;
    }
  }

  void book_outcome(const Event& event, const Event& intent) {
    auto attempt = attempt_of(event.intent_id().value_or(""), log::call_id);
    if (!attempt) return;
    auto output = event.data().find("result")->find("output");
    if (output && event.is(Kernel::outcome_inference_complete)) {
      auto served = output->find("served");
      emit("usage.recorded", [&](json::Writer& w) {
        w.key("usage").value(*output->find("usage"));
        w.key("source").value(served ? *served : *intent.data().find("input")->find("source"));
      });
    }
    attempt_ended(*attempt, event);
  }

  void book_child(const Event& event) {
    auto id = event.data().find_string("childRunId").value_or("");
    auto run_id = s_.status.run_id.value_or("");
    auto attempt =
        attempt_of(id, [&](std::string_view step, std::int64_t k) { return log::child_run_id(run_id, step, k); });
    if (!attempt) return;
    attempt_ended(*attempt, event);
    if (!s_.children.find(id)->second.cancel_input.empty()) clear_unfired(log::quiet_id(attempt->step));
  }

  void book_timer(std::string_view timer_id) {
    if (auto a = attempt_of(timer_id, log::timeout_id)) {
      if (waits(*a)) attempt_failed(*a, failure_value("timeout", a->step + " took too long"));
      return;
    }
    if (auto a = attempt_of(timer_id, log::retry_id)) {
      const auto& v = view(a->step);
      bool again = !record(a->step).key.empty();  // what to ask for is known
      if (again && v.phase == StepPhase::pending && v.attempt == a->k) begin(a->step, log::held(v.input), a->k);
      return;
    }
    auto of_step = [](auto make) { return [make](std::string_view step, std::int64_t) { return make(step); }; };
    if (auto a = attempt_of(timer_id, of_step(log::sleep_id))) {
      if (waits(*a)) complete(a->step, json::null().value());
      return;
    }
    if (auto a = attempt_of(timer_id, of_step(log::quiet_id))) {
      const auto* child = child_of(a->step);
      if (child != nullptr && is_stopping(*child)) cancel_child(child->child_run_id);
    }
  }

  // The state has paired the signal already: the step it was for is the one
  // that waits for a signal and awaits none.
  void book_signal(json::Value payload) {
    for (const auto& id : steps_) {
      if (view(id).phase == StepPhase::running && record(id).key == "signal" && !awaits(id)) {
        return complete(id, payload);
      }
    }
  }

  // A message, or a module's input: for the first step that waits for its
  // kind, and kept when none does. One too deep to keep is kept as nothing:
  // the input itself stands in the log.
  void book_input(const Event& event, const Value& given) {
    for (const auto& id : steps_) {
      if (view(id).phase != StepPhase::running || taken_kind(record(id)) != event.kind()) continue;
      return complete(id, given.value(), event.input_id());
    }
    fact("kept", [&](json::Writer& w) {
      w.key("inputId").string(event.input_id().value_or("")).key("kind").string(event.kind());
      if (json::depth(given.value()) <= kDeepestNoted) w.key("data").value(given.value());
    });
  }

  // The kind of input a step takes, or none.
  static std::string_view taken_kind(const Record& r) {
    if (r.key == "message") return "input.message";
    return r.key == "input" ? r.ask.value().find_string("kind").value_or("") : std::string_view{};
  }

  // --- how an attempt ends ---

  void attempt_ended(const Attempt& a, const Event& event) {
    auto given = log::given(event);
    if (!given) return attempt_failed(a, given.error(), cut_off(event, given.error()));
    if (waits(a)) return complete(a.step, given->value());
    auto undo = record(a.step).undo.empty() ? std::nullopt : log::read_undo(record(a.step).undo);
    if (!undo || !undo->output_as) return;
    fact("late", [&](json::Writer& w) {
      w.key("step").string(a.step);
      if (json::depth(given->value()) <= kDeepestNoted) w.key("output").value(given->value());
    });
  }

  // Whether a child ended with effects of its own left: cancelled, though this
  // run did not ask for that, or with undos that failed.
  bool cut_off(const Event& event, const Value& error) const {
    if (!event.is(Kernel::input_child_ended)) return false;
    if (log::code_of(error) == "not-undone") return true;
    auto child = s_.children.find(event.data().find_string("childRunId").value_or(""));
    bool asked = child != s_.children.end() && child->second.cancel_requested;
    return !asked && event.data().find("end")->find_string("status") == "cancelled";
  }

  void complete(const std::string& id, json::Value output, std::optional<std::string_view> input_id = std::nullopt) {
    auto ref = json_ref(output);
    auto attempt = view(id).attempt;
    release(id);
    emit("step.completed", [&](json::Writer& w) {
      w.key("stepId").string(id).key("attempt").integer(attempt).key("output").value(ref.value());
      if (input_id) w.key("inputId").string(*input_id);
    });
    if (input_id) taken_.emplace(*input_id);
    settled(id);
  }

  void attempt_failed(const Attempt& a, const Value& error, bool cut_off = false) {
    if (!waits(a)) return;
    const auto& r = record(a.step);
    bool doubted = log::in_doubt(r.key, log::code_of(error)) || (cut_off && r.key == "child");
    bool again = tried_again(r, a.k, error, doubted);
    release(a.step);
    emit("step.failed", [&](json::Writer& w) {
      w.key("stepId").string(a.step).key("attempt").integer(a.k).key("error").value(error.value());
      w.key("retriesExhausted").boolean(!again);
    });
    if (doubted && !facts_.doubts(a.step)) fact("doubted", [&](json::Writer& w) { w.key("step").string(a.step); });
    if (!again) return settled(a.step);
    auto timer = log::retry_id(a.step, a.k + 1);
    auto at = set_timer(timer, retry_wait(*r.retry, a.k + 1, error));
    emit("step.attemptScheduled", [&](json::Writer& w) {
      w.key("stepId").string(a.step).key("nextAttempt").integer(a.k + 1);
      w.key("timerId").string(timer).key("fireAt").string(at);
    });
  }

  // A step has completed or failed for good.
  void settled(const std::string& id) {
    if (log::is_functions(id)) {
      settled_.push_back(id);
    } else {
      settle_awaiting(id);
    }
  }

  static bool tried_again(const Record& record, std::int64_t attempt, const Value& error, bool doubted) {
    if (!record.retry || attempt >= record.retry->attempts) return false;
    auto names = [code = log::code_of(error)](const std::vector<std::string>& list) {
      return std::find(list.begin(), list.end(), code) != list.end();
    };
    if (names(record.retry->unless)) return false;
    if (!record.retry->only.empty() && !names(record.retry->only)) return false;
    if (doubted) return record.idempotent;
    auto retryable = error.value().find("retryable");
    return !(retryable && !retryable->boolean());
  }

  // How long attempt `k`, from 2, waits.
  static std::int64_t retry_wait(const Retry& retry, std::int64_t k, const Value& error) {
    auto longest = std::min(retry.max_backoff_ms.value_or(kDayMs), kDayMs);
    auto wait = std::min(retry.backoff_ms, longest);
    for (auto i = k; i > 2 && wait > 0 && wait < longest; --i) wait = std::min(wait * 2, longest);
    auto after = error.value().find("retryAfterMs");
    if (!after) return wait;
    auto asked = std::min(std::ceil(after->number()), static_cast<double>(kDayMs));
    return std::max(wait, static_cast<std::int64_t>(asked));
  }

  // Gives up what the step waits for, but for a call, which is left to answer.
  void release(const std::string& id) {
    auto attempt = view(id).attempt;
    for (const auto& timer : {log::timeout_id(id, attempt), log::retry_id(id, attempt), log::sleep_id(id)}) {
      clear_unfired(timer);
    }
    if (auto step = awaited_undo(id)) {
      bool others = std::any_of(steps_.begin(), steps_.end(),
                                [&](const auto& other) { return other != id && awaited_undo(other) == step; });
      if (!others) clear_unfired(log::quiet_id(*step));
    }
    if (s_.gate(id) != nullptr) clear_gate(id);
    abandon_signal(id);
    const auto* child = child_of(id);
    if (child != nullptr && child->end.empty() && !child->cancel_requested)
      cancel_child(child->child_run_id, stopping_);
  }

  // Asks a child to end: by a stop where there is a reason, which lets it undo
  // what it did, else by a cancel.
  void cancel_child(std::string child_id, const std::optional<std::string>& reason = std::nullopt) {
    emit("child.cancelRequested", [&](json::Writer& w) {
      w.key("childRunId").string(child_id);
      if (!reason) return;
      w.key("input").begin_object().key("kind").string(log::kStopKind);
      w.key("data").begin_object().key("reason").string(*reason).end_object().end_object();
    });
  }

  void let_go(const std::string& id) {
    release(id);
    emit("cancel.propagated", [&](json::Writer& w) {
      w.key("stepId").string(id);
      if (!last_.empty()) w.key("by").string(last_);
    });
  }

  // --- how an attempt begins ---

  void begin(const std::string& id, const Value& record, std::int64_t attempt) {
    auto ref = json_ref(record.value());
    emit("step.started", [&](json::Writer& w) {
      w.key("stepId").string(id).key("attempt").integer(attempt).key("input").value(ref.value());
    });
    auto r = log::read_record(id, record);
    if (!r) return broke("step " + id + " has a record that cannot be read");
    const auto& held = records_.insert_or_assign(id, std::move(*r)).first->second;
    // Code that took the run over may lack what a record names.
    Asked undo;
    auto its_undo = held.undo.empty() ? std::nullopt : log::read_undo(held.undo);
    if (its_undo) undo = {its_undo->key, its_undo->ask.value(), its_undo->output_as.has_value()};
    if (auto why = run_.carried.judge({held.key, held.ask.value()}, undo)) {
      return attempt_failed({id, attempt}, failure_value("not-carried", std::move(why->message)));
    }
    auto expires =
        held.timeout_ms ? std::optional(set_timer(log::timeout_id(id, attempt), *held.timeout_ms)) : std::nullopt;
    ask(id, held, attempt, expires);
  }

  void ask(const std::string& id, const Record& r, std::int64_t attempt, const std::optional<std::string>& expires) {
    auto asked = r.ask.value();
    auto text = [&](std::string_view key) { return std::string(asked.find_string(key).value_or("")); };
    auto with = asked.find("with") ? r.ask.at(*asked.find("with")) : json::null();
    auto call = log::call_id(id, attempt);
    if (r.key == "call") {
      issue("tools", "run", call, value_of([&](json::Writer& w) {
              w.begin_object().key("call").begin_object().key("id").string(call).key("name").string(text("tool"));
              w.key("arguments").value(with.value()).end_object();
              w.key("grants").begin_array().end_array().end_object();
            }));
    } else if (r.key == "op") {
      auto kind = "intent." + text("module") + ":" + text("op");
      auto key = s_.status.run_id.value_or("") + "/call-" + id;
      apply(kind, written([&](json::Writer& w) {
              w.begin_object().key("intentId").string(call).key("key").string(key);
              w.key("input").value(with.value()).end_object();
            }));
      commands_.emplace_back(ModuleCommand{std::move(kind), std::move(with), std::move(key), std::move(call)});
    } else if (r.key == "child") {
      auto child = log::child_run_id(s_.status.run_id.value_or(""), id, attempt);
      auto input = json_ref(with.value());
      emit("child.spawned", [&](json::Writer& w) {
        w.key("stepId").string(id).key("childRunId").string(child).key("directorRef").string(text("director"));
        if (auto hash = asked.find_string("hash")) w.key("directorHash").string(*hash);
        w.key("input").value(input.value());
      });
    } else if (r.key == "prompt") {
      issue("inference", "complete", call, value_of([&](json::Writer& w) {
              w.begin_object();
              if (auto source = asked.find("source")) w.key("source").value(*source);
              w.key("turns").begin_array();
              w.begin_object().key("role").string("user").key("content").begin_array().begin_object();
              w.key("type").string("text").key("text").string(text("about")).end_object().end_array();
              w.key("at").string(at_).end_object().end_array();
              w.key("tools").begin_array().end_array().key("options").begin_object();
              w.key("systemPrompt").string(text("instructions")).end_object().end_object();
            }));
    } else if (r.key == "gate") {
      emit("gate.opened", [&](json::Writer& w) {
        w.key("gateId").string(id).key("type").string(text("type")).key("stepId").string(id);
        if (auto request = asked.find("request")) w.key("request").value(*request);
        if (expires) w.key("expiresAt").string(*expires);
      });
    } else if (r.key == "sleep") {
      auto ms = asked.find("ms");
      set_timer(log::sleep_id(id), ms ? json::safe_integer(*ms).value_or(0) : 0);
    } else if (r.key == "until") {
      set_timer_at(log::sleep_id(id), text("at"));
    } else if (early(r)) {
      waiting_turn_.push_back(id);
    } else if (!signal_name(r).empty()) {
      await_signal(id);
    } else if (auto step = awaited_undo(id); step && may_begin_undo(*step)) {
      begin_undo(*step);
    }
  }

  // --- answers that are there before they are asked for ---

  struct Early {
    Value output{};
    std::optional<std::string> input_id{};
    const StepView* undone = nullptr;  // an undo that settled, whose output or error it is
  };
  std::optional<Early> early(const Record& r) const {
    if (r.key == "now") return Early{json::text(at_)};
    if (r.key == "undo") {
      auto step = r.ask.value().find_string("step").value_or("");
      if (const auto* undone = find_view(log::undo_id(step))) {
        return log::open(*undone) ? std::nullopt : std::optional(Early{.undone = undone});
      }
      bool owed = records_.contains(step) && log::owes_undo(record(step), view(step), facts_);
      return owed ? std::nullopt : std::optional(Early{json::null()});
    }
    if (r.key == "signal") {
      auto name = r.ask.value().find_string("name");
      auto of = r.ask.value().find_string("of");
      for (const auto& signal : s_.signals.unmatched) {
        if (signal.signal_name != name || signal.correlation_id.has_value() != of.has_value()) continue;
        if (of && *signal.correlation_id != *of) continue;
        auto payload = signal.data.value().find("payload");
        return Early{payload ? signal.data.at(*payload) : json::null()};
      }
      return std::nullopt;
    }
    auto kind = taken_kind(r);
    if (kind.empty()) return std::nullopt;
    for (const auto& kept : facts_.kept) {
      if (kept.kind == kind && !taken_.contains(kept.input_id)) return Early{kept.data, kept.input_id};
    }
    return std::nullopt;
  }

  // Settles the first step begun whose answer was there; false when none was.
  // One whose answer another took meanwhile waits like any other.
  bool settle_early() {
    while (!waiting_turn_.empty()) {
      auto id = waiting_turn_.front();
      waiting_turn_.pop_front();
      if (view(id).phase != StepPhase::running) continue;  // let go before its turn
      const auto& r = record(id);
      auto answer = early(r);
      if (r.key == "signal" || (!answer && !signal_name(r).empty())) await_signal(id);
      if (!answer) continue;
      if (answer->undone != nullptr) {
        settle_as(id, *answer->undone);
      } else {
        complete(id, answer->output.value(), answer->input_id);
      }
      return true;
    }
    return false;
  }

  bool awaits(std::string_view id) const {
    const auto& all = s_.signals.awaited;
    return std::any_of(all.begin(), all.end(), [&](const Await& a) { return a.step_id == id; });
  }
  // The name of the signal a step awaits, or none. A message and a module's
  // input are awaited so too, for whoever reads what a run waits for.
  static std::string_view signal_name(const Record& r) {
    return r.key == "signal" ? r.ask.value().find_string("name").value_or("") : taken_kind(r);
  }
  void await_signal(const std::string& id) {
    const auto& r = record(id);
    emit("signal.awaited", [&](json::Writer& w) {
      w.key("stepId").string(id).key("signalName").string(signal_name(r));
      if (auto of = r.ask.value().find_string("of")) w.key("correlationId").string(*of);
    });
  }
  // Gives up what the state says the step awaits, whose record may be one
  // that cannot be read.
  void abandon_signal(const std::string& id) {
    const auto& all = s_.signals.awaited;
    auto it = std::find_if(all.begin(), all.end(), [&](const Await& a) { return a.step_id == id; });
    if (it == all.end()) return;
    auto held = *it;
    emit("signal.abandoned", [&](json::Writer& w) {
      w.key("stepId").string(id).key("signalName").string(held.signal_name);
      if (held.correlation_id) w.key("correlationId").string(*held.correlation_id);
    });
  }

  // --- timers and gates ---

  std::string set_timer(const std::string& id, std::int64_t after_ms) {
    auto at = iso_time(instant_ms(at_).value_or(0) + after_ms);
    set_timer_at(id, at);
    return at;
  }
  void set_timer_at(const std::string& id, std::string_view at) {
    emit("timer.set", [&](json::Writer& w) { w.key("timerId").string(id).key("at").string(at); });
  }
  void clear_unfired(const std::string& id) {
    const auto* timer = s_.timer(id);
    if (timer == nullptr || timer->fired) return;
    emit("timer.cleared", [&](json::Writer& w) { w.key("timerId").string(id); });
  }
  void clear_gate(std::string_view id) {
    emit("gate.cleared", [&](json::Writer& w) { w.key("gateId").string(id); });
  }

  // --- commands ---

  template <class Write>
  void emit(std::string_view kind, Write write) {
    auto data = written([&](json::Writer& w) {
      w.begin_object();
      write(w);
      w.end_object();
    });
    commands_.emplace_back(Append{std::string(kind), *json::parse_shared(data)});
    apply(kind, data);
  }
  // An event of the module `durable`.
  template <class Write>
  void fact(std::string_view name, Write write) {
    auto data = value_of([&](json::Writer& w) {
      w.begin_object();
      write(w);
      w.end_object();
    });
    auto kind = std::string(log::kModule) + ":" + std::string(name);
    apply(kind, written([&](json::Writer& w) { w.begin_object().key("data").value(data.value()).end_object(); }));
    commands_.emplace_back(ModuleCommand{std::move(kind), std::move(data), std::nullopt, std::nullopt});
    facts_ = log::facts(s_);
  }
  void issue(std::string port, std::string op, std::string id, Value input) {
    apply("intent." + port + "." + op, written([&](json::Writer& w) {
            w.begin_object().key("intentId").string(id).key("input").value(input.value()).end_object();
          }));
    commands_.emplace_back(Issue{std::move(port), std::move(op), std::move(input), std::move(id)});
  }

  // Folds what a command will append. Its id and lease are the executor's to
  // give, and nothing here reads them.
  void apply(std::string_view kind, std::string_view data) {
    if (broken_) return;
    auto run_id = s_.status.run_id.value_or("");
    // An intent's batch says what it follows; only a decision names its cause.
    auto cause = kind.starts_with("intent.") ? std::nullopt : std::optional<std::string_view>("cause");
    auto event = make_event({run_id, s_.head + 1, "pending", at_, cause, {"pending", 1}}, kind, data);
    if (!event) return broke(std::string(kind) + ": " + corbits::joined(event.error().issues));
    if (auto why = reduce_with(s_, own_module(), *event)) broke(std::move(*why));
  }
  void broke(std::string why) {
    if (!broken_) broken_ = std::move(why);
  }

  const DirectorOptions& options_;
  const Cause& cause_;
  RunState s_;
  log::Facts facts_;
  std::string at_;                            // the cause's
  detail::Run::Records records_;              // by step, with no key for one that cannot be read
  std::vector<std::string> steps_;            // the function's, by `n`
  std::vector<std::string> settled_;          // those of them that completed or failed for good, in the order they did
  std::size_t handed_ = 0;                    // how many of those the function was handed, or has let go
  std::set<std::string, std::less<>> taken_;  // the inputs some step took
  std::deque<std::string> waiting_turn_;      // steps begun whose answer was there, in the order begun
  std::vector<Command> commands_;
  std::optional<std::string> broken_;

  std::optional<std::string> was_;       // what a park of this decision says the run came from
  std::vector<std::string> others_;      // the gates another director left the run parked at
  std::int64_t seen_ = 0;                // the settledSeq of the last step handed in an earlier decision
  std::string last_;                     // the step the function was last handed
  std::optional<std::string> stopping_;  // why, while the function's failure or a stop lets go of its steps
  // Destroyed first, since the function's frames speak to `run_` as they go.
  detail::Run run_;
  Context context_;
  std::optional<Flow<Value>> function_;
};

}  // namespace

DurableDirector::DurableDirector(DirectorOptions options) : options_(std::move(options)) {
  modules_.push_back(&module());
  modules_.insert(modules_.end(), options_.modules.begin(), options_.modules.end());
}

Decision DurableDirector::decide(const RunState& state, const Cause& cause) {
  return Engine(options_, modules_, state, cause).decide();
}

}  // namespace corbits::durable
