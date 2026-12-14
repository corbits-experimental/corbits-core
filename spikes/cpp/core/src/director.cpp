#include "intx/director.hpp"

#include "intx/shapes.hpp"

namespace intx {
namespace {

template <class... F>
struct overloaded : F... {
  using F::operator()...;
};

std::string joined(const Issues& issues) {
  std::string out;
  for (const auto& i : issues) {
    if (!out.empty()) out += "; ";
    out += i;
  }
  return out;
}

constexpr shape::Field kRefFields[] = {{"ref", &shapes::kNonEmpty, true}};
constexpr shape::Shape kOutputRef = shape::object(kRefFields, "an output ref, { ref }");

std::optional<std::string> check_append(const Append& a) {
  auto kind = classify_kind(a.kind);
  if (std::holds_alternative<UnknownKind>(kind)) return "append of " + a.kind + ": no such kind";
  Issues issues;
  if (const auto* const* k = std::get_if<const KernelKind*>(&kind)) {
    if ((*k)->cls != EventClass::decision) return "append of " + a.kind + ": not a decision";
    if (executor_appends((*k)->id)) return "append of " + a.kind + ": the executor appends it itself";
    shape::check(a.data.value(), *(*k)->data, "data", issues);
  } else {
    const auto& m = std::get<ModuleKind>(kind);
    if (m.cls != EventClass::decision) return "append of " + a.kind + ": not a decision";
    shape::check(a.data.value(), shapes::data::module_decision, "data", issues);
  }
  if (!issues.empty()) return "append of " + a.kind + ": " + joined(issues);
  return std::nullopt;
}

std::optional<std::string> check_issue(const Issue& i) {
  auto name = i.port + "." + i.op;
  const auto* op = find_op(i.port, i.op);
  if (op == nullptr) return "issue of " + name + ": no such op in PORT_OPS";
  Issues issues;
  shape::check(i.input.value(), *op->issued, "input", issues);
  if (i.intent_id && !shape::is_id(*i.intent_id)) issues.push_back("intentId must be an id");
  if (!issues.empty()) return "issue of " + name + ": " + joined(issues);
  return std::nullopt;
}

}  // namespace

void write_cause(json::Writer& w, const Cause& cause) {
  w.begin_object();
  std::visit(overloaded{
                 [&](const Started& s) { w.key("type").string("started").key("at").string(s.at); },
                 [&](const InputCause& c) {
                   w.key("type").string("input").key("event");
                   write_event(w, c.event);
                 },
                 [&](const OutcomeCause& c) {
                   w.key("type").string("outcome").key("event");
                   write_event(w, c.event);
                   w.key("intent");
                   write_event(w, c.intent);
                 },
             },
             cause);
  w.end_object();
}

std::string_view cause_name(const Cause& cause) {
  return std::visit(overloaded{
                        [](const Started&) { return std::string_view("started"); },
                        [](const InputCause& c) { return c.event.kind(); },
                        [](const OutcomeCause& c) { return c.event.kind(); },
                    },
                    cause);
}

Result<std::vector<Command>, std::string> parse_commands(json::Shared list) {
  auto v = list.value();
  if (!v.is_array()) return Err{std::string("commands must be an array")};
  std::vector<Command> out;
  out.reserve(v.size());
  std::size_t n = 0;
  for (auto c : v.items()) {
    auto where = "command " + std::to_string(n++);
    auto type = c.find_string("type");
    if (!type) return Err{where + ": type must be a string"};
    auto member = [&](std::string_view key) {
      auto m = c.find(key);
      return m ? list.at(*m) : json::Shared{};
    };
    if (*type == "append") {
      auto event = c.find("event");
      auto kind = event ? event->find_string("kind") : std::nullopt;
      auto data = event ? event->find("data") : std::nullopt;
      if (!kind || !data) return Err{where + ": an append takes event { kind, data }"};
      out.emplace_back(Append{std::string(*kind), list.at(*data)});
    } else if (*type == "issue") {
      auto port = c.find_string("port"), op = c.find_string("op");
      auto input = c.find("input");
      if (!port || !op || !input) return Err{where + ": an issue takes port, op and input"};
      auto id = c.find_string("intentId");
      out.emplace_back(Issue{std::string(*port), std::string(*op), list.at(*input),
                             id ? std::optional<std::string>(*id) : std::nullopt});
    } else if (*type == "complete") {
      out.emplace_back(Complete{member("output")});
    } else if (*type == "fail") {
      out.emplace_back(Fail{member("error")});
    } else {
      return Err{where + ": no command of type " + std::string(*type)};
    }
  }
  return out;
}

std::optional<std::string> check_commands(const std::vector<Command>& commands) {
  int terminals = 0;
  for (const auto& c : commands) {
    auto why = std::visit(overloaded{
                              [](const Append& a) { return check_append(a); },
                              [](const Issue& i) { return check_issue(i); },
                              [&](const Complete& c) -> std::optional<std::string> {
                                ++terminals;
                                if (c.output.empty()) return std::nullopt;
                                Issues issues;
                                shape::check(c.output.value(), kOutputRef, "output", issues);
                                if (issues.empty()) return std::nullopt;
                                return "complete: " + joined(issues);
                              },
                              [&](const Fail& f) -> std::optional<std::string> {
                                ++terminals;
                                Issues issues;
                                if (f.error.empty()) return "fail: error must be a Failure";
                                shape::check(f.error.value(), shapes::kFailure, "error", issues);
                                if (!issues.empty()) return "fail: " + joined(issues);
                                // The node alone fails a run no executor served.
                                auto code = f.error.value().find_string("code");
                                if (code == "schedule-to-start-exceeded" || code == "unserved-after-start") {
                                  return "fail with code " + std::string(*code) + ", which the node gives";
                                }
                                return std::nullopt;
                              },
                          },
                          c);
    if (why) return why;
  }
  if (terminals > 1)
    return "a decision may complete or fail the run once, and this one does so " + std::to_string(terminals) + " times";
  return std::nullopt;
}

}  // namespace intx
