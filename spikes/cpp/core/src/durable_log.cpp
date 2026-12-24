#include "durable_log.hpp"

#include <algorithm>
#include <map>
#include <set>

#include "corbits/executor.hpp"
#include "corbits/refs.hpp"
#include "corbits/shapes.hpp"
#include "corbits/values.hpp"

namespace corbits::durable {
namespace {

using shape::Field;

// --- the module's shapes ---

constexpr shape::Shape kAny = shape::any();
constexpr shape::Shape kString = shape::string();
constexpr shape::Shape kSeen = shape::integer(0);
constexpr Field kLateFields[] = {{"step", &kString, true}, {"output", &kAny, false}};
constexpr Field kDoubtedFields[] = {{"step", &kString, true}};
constexpr Field kKeptFields[] = {{"inputId", &kString, true}, {"kind", &kString, true}, {"data", &kAny, false}};
constexpr Field kProblemFields[] = {{"why", &kString, true}, {"step", &kString, false}};
constexpr shape::Shape kProblem = shape::open_object(kProblemFields);
constexpr Field kParkedFields[] = {
    {"problem", &kProblem, true}, {"seen", &kSeen, true}, {"directorHash", &kString, true}, {"was", &kString, false}};
constexpr Field kEndedFields[] = {{"error", &shapes::kFailure, true}};
constexpr Field kStopFields[] = {{"reason", &kString, false}};
constexpr shape::Shape kLate = shape::open_object(kLateFields);
constexpr shape::Shape kDoubted = shape::open_object(kDoubtedFields);
constexpr shape::Shape kKept = shape::open_object(kKeptFields);
constexpr shape::Shape kParked = shape::open_object(kParkedFields);
constexpr shape::Shape kEnded = shape::open_object(kEndedFields);
constexpr shape::Shape kStop = shape::open_object(kStopFields);
constexpr ModuleKindSpec kEvents[] = {
    {"late", &kLate}, {"doubted", &kDoubted}, {"kept", &kKept}, {"parked", &kParked}, {"ended", &kEnded}};
constexpr ModuleKindSpec kInputs[] = {{"stop", &kStop}};
constexpr ModuleSpec kSpec = {.name = log::kModule, .version = 1, .events = kEvents, .inputs = kInputs};

// Its state: what each event carried, a list for each name, in log order.
class DurableModule final : public Module {
 public:
  const ModuleSpec& spec() const override { return kSpec; }
  State init() const override { return *json::parse_shared("{}"); }
  State reduce(const Value& state, const ModuleEvent& event, const RunState&) const override {
    if (event.cls != EventClass::decision) return state;
    auto data = event.data.find("data");
    if (!data) return state;
    std::string out;
    json::Writer w(out);
    w.begin_object();
    auto held = state.value().find(event.name);
    for (auto m : state.value().members()) {
      if (m.key != event.name) w.key(m.key).value(m.value);
    }
    w.key(event.name).begin_array();
    if (held) {
      for (auto item : held->items()) w.value(item);
    }
    w.value(*data).end_array().end_object();
    auto next = json::parse_shared(std::move(out));
    if (!next) return Err{std::move(next).error()};
    return std::move(*next);
  }
};

// The name with U+FFFD for each surrogate that has no pair, which UTF-8 has
// no bytes for and a name's text here holds as WTF-8.
std::string paired(std::string_view name) {
  std::string out(name);
  for (std::size_t i = 0; i + 2 < out.size(); ++i) {
    if (out[i] == '\xED' && static_cast<unsigned char>(out[i + 1]) >= 0xA0) out.replace(i, 3, "\xEF\xBF\xBD");
  }
  return out;
}

Value failure_value(std::string_view code, std::string_view message) {
  return json::object({{"code", json::text(code)}, {"message", json::text(message)}});
}

// --- the records' shapes, but for what a step is refused for ---

constexpr Field kCallFields[] = {{"tool", &kString, true}, {"with", &kAny, true}};
constexpr Field kOpFields[] = {{"module", &kString, true}, {"op", &kString, true}};
constexpr Field kChildFields[] = {{"director", &kString, true}, {"hash", &kString, false}};
constexpr Field kSourceFields[] = {{"sourceId", &kString, true}, {"model", &kString, false}};
constexpr shape::Shape kSource = shape::open_object(kSourceFields);
constexpr Field kPromptFields[] = {
    {"source", &kSource, true}, {"instructions", &kString, true}, {"about", &kString, true}};
constexpr std::string_view kGateTypes[] = {"approval", "answer"};
constexpr shape::Shape kGateType = shape::one_of(kGateTypes, "a gate's type");
constexpr Field kGateFields[] = {{"type", &kGateType, true}};
constexpr Field kSignalFields[] = {{"name", &kString, true}, {"of", &kString, false}};
constexpr Field kInputFields[] = {{"kind", &kString, true}};
constexpr shape::Shape kSleepMs = shape::integer(0, log::kLongestMs);
constexpr Field kSleepFields[] = {{"ms", &kSleepMs, true}};
constexpr Field kUntilFields[] = {{"at", &kString, true}};
constexpr Field kUndoFields[] = {{"step", &kString, true}};
constexpr shape::Shape kUndo = shape::open_object(kUndoFields);

struct Ask {
  std::string_view key;
  shape::Shape shape;
};
// Every kind of step but `undo`, those with an effect first.
constexpr Ask kAsks[] = {{"call", shape::open_object(kCallFields)},
                         {"op", shape::open_object(kOpFields)},
                         {"child", shape::open_object(kChildFields)},
                         {"prompt", shape::open_object(kPromptFields)},
                         {"gate", shape::open_object(kGateFields)},
                         {"signal", shape::open_object(kSignalFields)},
                         {"message", shape::open_object({})},
                         {"input", shape::open_object(kInputFields)},
                         {"sleep", shape::open_object(kSleepFields)},
                         {"until", shape::open_object(kUntilFields)},
                         {"now", shape::open_object({})},
                         {"stop", shape::open_object({})}};
constexpr std::size_t kEffects = 4;

constexpr shape::Shape kAttempts = shape::integer(1, log::kMostAttempts);
constexpr shape::Shape kBackoff = shape::integer(0, log::kDayMs);
constexpr shape::Shape kCodes = shape::array(&kString);
constexpr Field kRetryFields[] = {{"attempts", &kAttempts, true},
                                  {"backoffMs", &kBackoff, true},
                                  {"maxBackoffMs", &kBackoff, false},
                                  {"only", &kCodes, false},
                                  {"unless", &kCodes, false}};
constexpr shape::Shape kRetry = shape::open_object(kRetryFields);
constexpr shape::Shape kTimeoutMs = shape::integer(1, log::kLongestMs);
constexpr shape::Shape kBoolean = shape::of(shape::Kind::boolean, "a boolean");
constexpr shape::Shape kPlace = shape::integer(1);
constexpr Field kRecordFields[] = {{"n", &kPlace, false},
                                   {"retry", &kRetry, false},
                                   {"timeoutMs", &kTimeoutMs, false},
                                   {"idempotent", &kBoolean, false}};
constexpr shape::Shape kRecord = shape::open_object(kRecordFields);

bool fits(json::Value v, const shape::Shape& s) {
  return shape::check(v, s, "").empty();
}

// Whether an IsoTime is one there is: 30 February has the form of one, and
// names no instant a timer could fire at.
bool is_a_time(std::string_view iso) {
  if (!shape::is_time(iso)) return false;
  auto two = [&](std::size_t at) { return (iso[at] - '0') * 10 + (iso[at + 1] - '0'); };
  auto year = two(0) * 100 + two(2), month = two(5), day = two(8);
  constexpr int kDays[] = {31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31};
  if (month < 1 || month > 12) return false;
  bool leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
  auto days = kDays[month - 1] + (month == 2 && leap ? 1 : 0);
  return day >= 1 && day <= days && two(11) < 24 && two(14) < 60 && two(17) < 60;
}

}  // namespace

const Module& module() {
  static const DurableModule kDurable;
  return kDurable;
}

std::string step_id(std::string_view name) {
  auto letter = [](char c) { return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'); };
  auto fits = [&](char c) { return letter(c) || (c >= '0' && c <= '9') || c == '_' || c == '-'; };
  if (!name.empty() && name.size() <= 80 && letter(name[0]) && std::all_of(name.begin(), name.end(), fits) &&
      !name.starts_with("undo-") && !name.starts_with("durable-")) {
    return std::string(name);
  }
  std::string id = "x-";
  std::size_t taken = 0;
  for (auto c : name) {
    if ((static_cast<unsigned char>(c) & 0xC0U) == 0x80U) continue;  // inside a code point
    if (taken++ == 61) break;
    id += fits(c) ? c : '_';
  }
  return id + "_" + fnv1a64_hex(paired(name));
}

namespace log {
namespace {

std::string joined(std::string_view prefix, std::string_view step, std::int64_t attempt) {
  return std::string(prefix) + std::string(step) + "-" + std::to_string(attempt);
}

std::optional<std::int64_t> integer(json::Value v, std::string_view key) {
  auto m = v.find(key);
  return m ? json::safe_integer(*m) : std::nullopt;
}

std::vector<std::string> strings(std::optional<json::Value> list) {
  std::vector<std::string> out;
  if (!list) return out;
  for (auto s : list->items()) {
    if (s.is_string()) out.emplace_back(s.string());
  }
  return out;
}

// The parts of a record that a step's and an undo's have alike.
std::optional<Record> read_common(const Value& record) {
  auto v = record.value();
  if (!fits(v, kRecord)) return std::nullopt;
  Record r;
  for (const auto& [key, shape] : kAsks) {
    auto ask = v.find(key);
    if (!ask) continue;
    if (!r.key.empty() || !fits(*ask, shape) || ask_refusal(key, *ask)) return std::nullopt;
    r.key = key;
    r.ask = record.at(*ask);
  }
  if (auto retry = v.find("retry")) {
    r.retry = Retry{integer(*retry, "attempts").value_or(1), integer(*retry, "backoffMs").value_or(0),
                    integer(*retry, "maxBackoffMs"), strings(retry->find("only")), strings(retry->find("unless"))};
  }
  r.timeout_ms = integer(v, "timeoutMs");
  if (auto idempotent = v.find("idempotent")) {
    if (!idempotent->boolean()) return std::nullopt;
    r.idempotent = true;
  }
  r.n = integer(v, "n").value_or(0);
  return r;
}

}  // namespace

std::optional<std::string> ask_refusal(std::string_view key, json::Value ask) {
  auto text = [&](std::string_view of) { return ask.find_string(of).value_or(""); };
  auto quoted = [](std::string_view what) { return '"' + std::string(what) + '"'; };
  if (key == "call") {
    auto with = ask.find("with");
    if (!with || !with->is_object()) return "the tool " + quoted(text("tool")) + " takes an object";
  }
  if (key == "until" && !is_a_time(text("at"))) return quoted(text("at")) + " is no time";
  if (key == "input" && (!shape::is_input_kind(text("kind")) || text("kind") == kStopKind)) {
    return quoted(text("kind")) + " is no module's input a step can take";
  }
  if (key == "signal" && (text("name") == "input.message" || shape::is_input_kind(text("name")))) {
    return quoted(text("name")) + " is an input's name, and no signal's";
  }
  if (key == "sleep" && !fits(ask, shape::open_object(kSleepFields))) return "a step waits for at most 100 years";
  bool sends = key == "call" || key == "op" || key == "child";
  auto given = sends ? ask.find("with") : key == "gate" ? ask.find("request") : std::nullopt;
  if (given && json::depth(*given) > kDeepest) return "a step's value nests at most 32 deep";
  return std::nullopt;
}

std::optional<std::string> output_refusal(json::Value ask, std::string_view output_as) {
  auto with = ask.find("with");
  if (output_as.empty()) return "an undo is given an output under a name";
  auto name = '"' + std::string(output_as) + '"';
  if (!with || !with->is_object()) return "an undo given " + name + " takes an object";
  if (with->find(output_as)) return "the undo's arguments hold " + name + " already";
  return std::nullopt;
}

std::string call_id(std::string_view step, std::int64_t attempt) {
  return joined("", step, attempt);
}
std::string timeout_id(std::string_view step, std::int64_t attempt) {
  return joined("timeout-", step, attempt);
}
std::string retry_id(std::string_view step, std::int64_t attempt) {
  return joined("retry-", step, attempt);
}
std::string sleep_id(std::string_view step) {
  return "sleep-" + std::string(step);
}
std::string quiet_id(std::string_view step) {
  return "quiet-" + std::string(step);
}
std::string undo_id(std::string_view step) {
  return "undo-" + std::string(step);
}

std::string child_run_id(std::string_view run_id, std::string_view step, std::int64_t attempt) {
  constexpr std::size_t kIdCharacters = 128;
  std::string id(run_id);
  id += '-';
  for (auto c : step) {
    if (c == '_') {
      id += "__";
    } else if (c == '-') {
      id += "_h";
    } else {
      id += c;
    }
  }
  id += "-" + std::to_string(attempt);
  if (id.size() <= kIdCharacters) return id;
  auto hash = fnv1a64_hex(id);
  return id.substr(0, kIdCharacters - 1 - hash.size()) + "_" + hash;
}

std::string changed_gate(std::int64_t k) {
  return "durable-changed-" + std::to_string(k);
}

bool is_undo(std::string_view id) {
  return id.starts_with("undo-");
}
bool is_functions(std::string_view id) {
  return id != kStopStep && !is_undo(id);
}

std::optional<Record> read_undo(const Value& record) {
  auto r = read_common(record);
  if (!r || (r->key != "call" && r->key != "op" && r->key != "child")) return std::nullopt;
  auto v = record.value();
  if (v.find("undo") || v.find("n")) return std::nullopt;
  if (auto key = v.find("outputAs")) {
    if (!key->is_string() || output_refusal(r->ask.value(), key->string())) return std::nullopt;
    r->output_as = std::string(key->string());
  }
  return r;
}

std::optional<Record> read_record(std::string_view id, const Value& record) {
  auto r = read_common(record);
  if (!r) return std::nullopt;
  auto v = record.value();
  auto undo = v.find("undo");
  if (r->key.empty()) {
    // Beside no other kind, `undo` is what the step asks for.
    if (!undo || !fits(*undo, kUndo)) return std::nullopt;
    r->key = "undo";
    r->ask = record.at(*undo);
  } else if (undo) {
    r->undo = record.at(*undo);
    if (!read_undo(r->undo)) return std::nullopt;
  }
  if (r->n == 0 && is_functions(id)) return std::nullopt;
  return r;
}

Value held(const Value& ref) {
  auto named = ref.empty() ? std::nullopt : ref.value().find_string("ref");
  return named ? ref_value(*named) : *json::parse_shared("null");
}

bool erased(const StepView& v) {
  return !v.output.empty() && v.output.value().find_string("ref") == "";
}

std::vector<FunctionStep> function_steps(const RunState& state) {
  std::vector<FunctionStep> out;
  for (const auto& [id, view] : state.steps) {
    if (!is_functions(id)) continue;
    auto record = read_record(id, held(view.input));
    if (record) out.push_back({&view, std::move(*record)});
  }
  std::stable_sort(out.begin(), out.end(),
                   [](const FunctionStep& a, const FunctionStep& b) { return a.record.n < b.record.n; });
  return out;
}

bool Facts::doubts(std::string_view step) const {
  return std::find(doubted.begin(), doubted.end(), step) != doubted.end();
}

// The members of an object that a shape names: what a later version adds is let
// be, and handed on by nobody.
static Value named_only(json::Value v, const shape::Shape& shape) {
  std::string out;
  json::Writer w(out);
  w.begin_object();
  for (const auto& field : shape.fields) {
    if (auto member = v.find(field.name)) w.key(field.name).value(*member);
  }
  w.end_object();
  return *json::parse_shared(std::move(out));
}

Facts facts(const RunState& state) {
  Facts f;
  auto folded = state.modules.find(kModule);
  if (folded == state.modules.end() || folded->second.state.empty()) return f;
  const auto& all = folded->second.state;
  auto each = [&](std::string_view name, auto take) {
    if (auto list = all.value().find(name)) {
      for (auto item : list->items()) take(item);
    }
  };
  auto text = [](json::Value v, std::string_view key) { return std::string(v.find_string(key).value_or("")); };
  auto member = [&](json::Value v, std::string_view key) {
    auto m = v.find(key);
    return m ? all.at(*m) : Value{};
  };
  each("late", [&](json::Value v) {
    if (fits(v, kLate)) f.late.push_back({text(v, "step"), member(v, "output")});
  });
  each("doubted", [&](json::Value v) {
    if (!fits(v, kDoubted)) return void(f.unread = true);
    f.doubted.push_back(text(v, "step"));
  });
  each("kept", [&](json::Value v) {
    if (!fits(v, kKept)) return;
    auto data = member(v, "data");
    f.kept.push_back({text(v, "inputId"), text(v, "kind"), data.empty() ? json::null() : std::move(data)});
  });
  each("parked", [&](json::Value v) {
    Parked p;
    auto problem = v.find("problem");
    if (problem && fits(*problem, kProblem)) {
      p.problem.why = text(*problem, "why");
      if (auto step = problem->find_string("step")) p.problem.step = std::string(*step);
    } else {
      f.unread = true;
    }
    if (fits(v, kParked)) {
      p.seen = integer(v, "seen").value_or(0);
      p.hash = text(v, "directorHash");
    }
    f.parked = std::move(p);
    ++f.parks;
  });
  each("ended", [&](json::Value v) {
    auto error = v.find("error");
    auto known = error ? named_only(*error, shapes::kFailure) : Value{};
    bool whole = !known.empty() && fits(known.value(), shapes::kFailure);
    f.unread = f.unread || !whole;
    if (f.ended.empty()) {
      f.ended = whole ? std::move(known) : failure_value("unread", "how its function ended is unread");
    }
  });
  return f;
}

bool open(const StepView& v) {
  return !settled(v.phase);
}

bool has_effect(std::string_view key) {
  return std::any_of(kAsks, kAsks + kEffects, [&](const Ask& ask) { return ask.key == key; });
}

bool in_doubt(std::string_view key, std::string_view code) {
  if (!has_effect(key)) return false;
  return code == "timeout" || code == "interrupted" || code == "aborted" || code == "port-error";
}

std::string_view code_of(const Value& failure) {
  return failure.empty() ? std::string_view{} : failure.value().find_string("code").value_or("");
}

bool is_parked(const RunState& state, const Facts& facts) {
  return facts.parks > 0 && state.gate(changed_gate(facts.parks)) != nullptr;
}

bool owes_undo(const Record& r, const StepView& v, const Facts& facts) {
  if (r.undo.empty()) return false;
  return v.phase == StepPhase::completed || (v.phase == StepPhase::cancelled && has_effect(r.key)) ||
         facts.doubts(v.step_id);
}

Result<Value, Value> given(const Event& event) {
  auto data = event.data();
  if (event.is(Kernel::input_child_ended)) {
    auto end = *data.find("end");
    auto status = std::string(end.find_string("status").value_or(""));
    if (status == "completed") {
      auto output = end.find("output");
      return output ? held(event.shared(*output)) : json::null();
    }
    if (auto error = end.find("error")) return Err{event.shared(*error)};
    return Err{failure_value("child-" + status, "the child " + status)};
  }
  auto result = *data.find("result");
  auto output = result.find("output");
  if (!output) {
    auto error = result.find("error");
    return Err{error ? event.shared(*error) : failure_value("port-error", "the call gave nothing")};
  }
  if (event.is(Kernel::outcome_tools_run)) {
    auto answer = *output->find("result");
    if (auto error = answer.find("error")) return Err{event.shared(*error)};
    if (auto is_error = answer.find("isError"); is_error && is_error->boolean()) {
      return Err{failure_value("tool-error", text_of_result(*answer.find("content")))};
    }
    if (answer.find("pending"))
      return Err{failure_value("pending", "a durable function asks a person at a gate, not in a tool")};
    return event.shared(*answer.find("content"));
  }
  if (event.is(Kernel::outcome_inference_complete)) {
    auto content = *output->find("turn")->find("content");
    auto said = text_of(content);
    for (auto block : content.items()) {
      auto type = block.find_string("type");
      if (type == "refusal" || type == "safety_rating") return Err{failure_value("refused", said)};
    }
    return json::text(said);
  }
  return event.shared(*output);
}

bool unanswered(const RunState& state, const StepView& v) {
  auto run_id = state.status.run_id.value_or("");
  for (std::int64_t k = 1; k <= v.attempt; ++k) {
    if (state.in_flight_intent(call_id(v.step_id, k)) != nullptr) return true;
    auto child = state.children.find(child_run_id(run_id, v.step_id, k));
    if (child != state.children.end() && child->second.end.empty()) return true;
  }
  return false;
}

}  // namespace log

// --- the reader ---

std::string_view to_string(Phase p) {
  constexpr std::string_view kNames[] = {"running", "parked", "undoing", "ended"};
  return kNames[static_cast<std::size_t>(p)];
}

namespace {

// The steps whose call or child gave an output after their undo was begun:
// the state keeps no such thing, only the log does.
std::set<std::string, std::less<>> given_after_undo(std::span<const Event> log, const RunState& state) {
  std::set<std::string, std::less<>> out;
  std::map<std::string, std::string, std::less<>> undoing;  // the step by its undo's id
  for (const auto& [id, _] : state.steps) undoing.emplace(log::undo_id(id), id);
  std::map<std::string, std::string, std::less<>> undone;  // the step by the id of each of its attempts
  auto run_id = state.status.run_id.value_or("");
  for (const auto& event : log) {
    if (event.is(Kernel::step_started)) {
      auto step = undoing.find(event.data().find_string("stepId").value_or(""));
      if (step == undoing.end()) continue;
      for (std::int64_t k = 1; k <= state.steps.find(step->second)->second.attempt; ++k) {
        undone.emplace(log::call_id(step->second, k), step->second);
        undone.emplace(log::child_run_id(run_id, step->second, k), step->second);
      }
      continue;
    }
    if (undone.empty()) continue;
    auto id = event.is(Kernel::input_child_ended)  ? event.data().find_string("childRunId")
              : event.cls() == EventClass::outcome ? event.intent_id()
                                                   : std::nullopt;
    auto step = id ? undone.find(*id) : undone.end();
    if (step != undone.end() && log::given(event)) out.insert(step->second);
  }
  return out;
}

}  // namespace

Result<Reading, Failure> read(std::span<const Event> log) {
  RunState state;
  const Module* const kOwn[] = {&module()};
  for (const auto& event : log) {
    // The module's input is none of its events: the step that took a stop holds
    // what it said, so one that was erased takes nothing from the answer.
    const auto* kind = std::get_if<ModuleKind>(&event.kind_of());
    if (kind != nullptr && kind->module == log::kModule && kind->cls == EventClass::input) continue;
    if (auto why = reduce_with(state, kOwn, event)) return Err{failure("unread", std::move(*why))};
  }
  auto declared = declared_modules(state);
  auto ref = std::find_if(declared.begin(), declared.end(), [](const auto& m) { return m.name == log::kModule; });
  if (ref == declared.end()) {
    return Err{failure("no-durable-module", "the run's director declares no module durable")};
  }
  auto folded = state.modules.find(log::kModule);
  if (!kSpec.reads_version(ref->version) || (folded != state.modules.end() && folded->second.unread)) {
    return Err{failure("module-version", "the run was written by another version of durable functions than 1")};
  }
  if (folded != state.modules.end() && folded->second.absent) {
    return Err{failure("unread", "an event of the module durable is absent")};
  }

  auto facts = log::facts(state);
  if (facts.unread) return Err{failure("unread", "an event of the module durable lacks what is read from it")};
  auto steps = log::function_steps(state);
  auto late = given_after_undo(log, state);
  Reading r;
  r.error = facts.ended;
  r.doubted = facts.doubted;
  if (state.status.status != RunStatus::running) {
    r.phase = Phase::ended;
  } else if (!facts.ended.empty()) {
    r.phase = Phase::undoing;
  } else if (log::is_parked(state, facts)) {
    r.phase = Phase::parked;
    r.problem = facts.parked->problem;
  }
  bool ended = r.phase == Phase::ended;
  bool completed = state.status.status == RunStatus::completed;

  std::vector<const StepView*> unread;
  for (const auto& [id, view] : state.steps) {
    if (!log::read_record(id, log::held(view.input))) unread.push_back(&view);
  }
  std::sort(unread.begin(), unread.end(), [](const auto* a, const auto* b) { return a->first_seq < b->first_seq; });
  for (const auto* view : unread) r.unread.push_back(view->step_id);

  auto undo_of = [&](const StepView& v) -> const StepView* {
    auto it = state.steps.find(log::undo_id(v.step_id));
    return it == state.steps.end() ? nullptr : &it->second;
  };
  auto is_unread = [&](const StepView& v) { return std::find(unread.begin(), unread.end(), &v) != unread.end(); };
  auto name = [&](const StepView& v) {
    if (!ended && log::open(v)) r.waiting.push_back(v.step_id);
    if (!log::open(v) && log::unanswered(state, v)) r.unanswered.push_back(v.step_id);
  };
  // Undos run from the last step begun to the first.
  for (const auto& s : steps) name(*s.view);
  for (auto s = steps.rbegin(); s != steps.rend(); ++s) {
    const auto& v = *s->view;
    const auto* undo = undo_of(v);
    if (undo != nullptr && !is_unread(*undo)) name(*undo);
    bool owed = log::owes_undo(s->record, v, facts);
    // One still open counts as let go by the end of the run, and what the
    // function was handed and kept is accepted once it completed.
    if (ended && log::open(v)) owed = owed || (!s->record.undo.empty() && log::has_effect(s->record.key));
    // An undo it asked for and did not get it has not accepted.
    if (completed && v.phase == StepPhase::completed) owed = owed && (facts.doubts(v.step_id) || undo != nullptr);
    if (undo != nullptr && undo->phase == StepPhase::completed) owed = false;
    if (owed || late.contains(v.step_id)) r.owed.push_back(v.step_id);
  }
  // The undos of steps that cannot be read come last.
  std::set<std::string, std::less<>> known;
  for (const auto& s : steps) known.insert(log::undo_id(s.view->step_id));
  for (const auto& [id, view] : state.steps) {
    if (!log::is_functions(id) && !known.contains(id) && !is_unread(view)) name(view);
  }
  return r;
}

}  // namespace corbits::durable
