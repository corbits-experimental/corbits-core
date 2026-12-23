#include "corbits/event.hpp"

#include <algorithm>
#include <array>

#include "corbits/shapes.hpp"

namespace corbits {
namespace {

using shape::Field;

constexpr shape::Shape kSeq = shape::integer(1);
constexpr Field kActorFields[] = {{"executorId", &shapes::kName, true}, {"lease", &kSeq, true}};
constexpr shape::Shape kActor = shape::object(kActorFields, "an actor, { executorId, lease }");

// §2.1: an outcome names its intent and a decision its cause, but
// run.started and the node's values.erased; those two, intents and inputs
// take no causationId.
enum class Causation { refused, optional, required };

Causation causation_of(EventClass cls, const KindOf& kind) {
  if (cls == EventClass::outcome) return Causation::required;
  if (cls == EventClass::decision) {
    const auto* const* k = std::get_if<const KernelKind*>(&kind);
    bool uncaused = k != nullptr && ((*k)->id == Kernel::run_started || (*k)->id == Kernel::values_erased);
    return uncaused ? Causation::refused : Causation::optional;
  }
  return Causation::refused;
}

void check_data(json::Value data, const KindOf& kind, Issues& issues) {
  if (const auto* module = std::get_if<ModuleKind>(&kind)) {
    switch (module->cls) {
      case EventClass::decision: return shape::check(data, shapes::data::module_decision, "data", issues);
      case EventClass::intent: return shape::check(data, shapes::data::module_intent, "data", issues);
      case EventClass::outcome: return shape::check(data, shapes::data::module_outcome, "data", issues);
      case EventClass::input: return shape::check(data, shapes::data::module_input, "data", issues);
    }
  }
  const auto& k = *std::get<const KernelKind*>(kind);
  if (k.data != nullptr) return shape::check(data, *k.data, "data", issues);
  // An intent records its op's issued input, an outcome its recorded result.
  if (k.cls == EventClass::intent) {
    const Field fields[] = {{"intentId", &shapes::kId, true}, {"input", k.op->issued, true}};
    return shape::check(data, shape::object(fields), "data", issues);
  }
  const shape::Shape result = shape::result(k.op->recorded);
  const Field fields[] = {{"intentId", &shapes::kId, true}, {"result", &result, true}};
  shape::check(data, shape::object(fields), "data", issues);
}

ParseError shape_error(Issues issues) {
  return {Refusal::shape, std::move(issues)};
}

}  // namespace

const KernelKind* Event::kernel() const {
  const auto* const* k = std::get_if<const KernelKind*>(&kind_of_);
  return k == nullptr ? nullptr : *k;
}

bool Event::is(Kernel k) const {
  const auto* row = kernel();
  return row != nullptr && row->id == k;
}

Result<Event, ParseError> parse_event(json::Shared value) {
  auto v = value.value();
  if (!v.is_object()) return Err{shape_error({"an event must be an object (was " + json::to_string(v) + ")"})};
  if (json::depth(v) > json::Document::kMaxDepth) {
    return Err{shape_error({"nests deeper than " + std::to_string(json::Document::kMaxDepth) + " arrays and objects"})};
  }

  // The format first: a reader computes nothing from a format it does not
  // know.
  auto seq = v.find("seq");
  auto format = v.find("v");
  if (!format || json::safe_integer(*format) != kFormat) {
    std::string at = seq && seq->is_number() ? std::string(seq->spelling()) : "?";
    std::string got = format ? json::to_string(*format) : "missing";
    return Err{
        ParseError{Refusal::format,
                   {"seq " + at + ": format " + got + ", and this reader reads up to " + std::to_string(kFormat)}}};
  }

  auto kind = v.find("kind");
  if (!kind || !kind->is_string()) {
    return Err{shape_error({"kind must be a string (was " + (kind ? json::to_string(*kind) : "missing") + ")"})};
  }
  auto kind_of = classify_kind(kind->string());
  if (std::holds_alternative<UnknownKind>(kind_of)) {
    return Err{ParseError{Refusal::kind,
                          {"kind " + json::to_string(*kind) + " is neither a kernel kind nor spelled as a module's"}}};
  }
  EventClass cls = std::visit(
      [](const auto& k) {
        using T = std::decay_t<decltype(k)>;
        if constexpr (std::is_same_v<T, const KernelKind*>) {
          return k->cls;
        } else if constexpr (std::is_same_v<T, ModuleKind>) {
          return k.cls;
        } else {
          return EventClass::decision;
        }
      },
      kind_of);
  auto causation = causation_of(cls, kind_of);

  Issues issues;
  for (auto m : v.members()) {
    const auto& key = m.key;
    if (key == "v" || key == "kind") continue;
    if (key == "runId" || key == "id") {
      shape::check(m.value, shapes::kId, key, issues);
    } else if (key == "seq") {
      shape::check(m.value, kSeq, key, issues);
    } else if (key == "at") {
      shape::check(m.value, shapes::kTime, key, issues);
    } else if (key == "actor") {
      shape::check(m.value, kActor, key, issues);
    } else if (key == "data") {
      check_data(m.value, kind_of, issues);
    } else if (key == "causationId" && causation != Causation::refused) {
      shape::check(m.value, shapes::kId, key, issues);
    } else if (key == "prev") {
      shape::check(m.value, shapes::kNonEmpty, key, issues);
    } else if (key == "proof") {
      shape::check(m.value, shapes::kProof, key, issues);
    } else if (key == "blobs") {
      shape::check(m.value, shapes::kBlobs, key, issues);
    } else {
      issues.push_back(std::string(key) + " must be removed");
    }
  }
  constexpr std::array kRequired = {"runId", "seq", "id", "at", "actor", "data"};
  for (const char* key : kRequired) {
    if (!v.find(key)) issues.push_back(std::string(key) + " must be present");
  }
  if (causation == Causation::required && !v.find("causationId")) {
    issues.push_back("causationId must be present: an outcome names its intent");
  }
  if (!issues.empty()) return Err{shape_error(std::move(issues))};

  Event e;
  e.json_ = value;
  e.data_ = value.at(*v.find("data"));
  e.seq_ = *json::safe_integer(*seq);
  e.run_id_ = *v.find_string("runId");
  e.id_ = *v.find_string("id");
  e.at_ = *v.find_string("at");
  e.kind_ = kind->string();
  e.causation_id_ = v.find_string("causationId");
  auto actor = *v.find("actor");
  e.actor_ = {*actor.find_string("executorId"), *json::safe_integer(*actor.find("lease"))};
  e.cls_ = cls;
  e.kind_of_ = kind_of;
  return e;
}

Result<Event, ParseError> parse_event(std::string text) {
  auto doc = json::parse_shared(std::move(text));
  if (!doc) return Err{shape_error({"not JSON: " + doc.error()})};
  return parse_event(std::move(doc).value());
}

void write_event(json::Writer& w, const Event& e) {
  auto root = e.root();
  w.begin_object();
  w.key("v").integer(kFormat);
  w.key("runId").string(e.run_id());
  w.key("seq").integer(e.seq());
  w.key("id").string(e.id());
  w.key("at").string(e.at());
  if (auto c = e.causation_id()) w.key("causationId").string(*c);
  w.key("actor").begin_object();
  w.key("executorId").string(e.actor().executor_id);
  w.key("lease").integer(e.actor().lease);
  w.end_object();
  w.key("kind").string(e.kind());
  w.key("data").value(e.data());
  // In the order the event holds them: a node seals after it spills, so a
  // sealed event's blobs come before its prev.
  for (auto m : root.members()) {
    if (m.key == "prev" || m.key == "proof" || m.key == "blobs") w.key(m.key).value(m.value);
  }
  w.end_object();
}

std::string to_json(const Event& e) {
  std::string out;
  json::Writer w(out);
  write_event(w, e);
  return out;
}

namespace {

std::string envelope_text(const Envelope& env, std::string_view kind) {
  std::string out;
  json::Writer w(out);
  w.begin_object();
  w.key("v").integer(kFormat);
  w.key("runId").string(env.run_id);
  w.key("seq").integer(env.seq);
  w.key("id").string(env.id);
  w.key("at").string(env.at);
  if (env.causation_id) w.key("causationId").string(*env.causation_id);
  w.key("actor").begin_object();
  w.key("executorId").string(env.actor.executor_id);
  w.key("lease").integer(env.actor.lease);
  w.end_object();
  w.key("kind").string(kind);
  w.key("data");
  return out;
}

}  // namespace

Result<Event, ParseError> make_event(const Envelope& env, std::string_view kind, json::Value data) {
  return make_event(env, kind, json::to_string(data));
}

Result<Event, ParseError> make_event(const Envelope& env, std::string_view kind, std::string_view data_json) {
  auto text = envelope_text(env, kind);
  text += data_json;
  if (env.blobs) {
    text += R"(,"blobs":)";
    text += *env.blobs;
  }
  text += '}';
  return parse_event(std::move(text));
}

}  // namespace corbits
