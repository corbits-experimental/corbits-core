#include "corbits/director.hpp"

#include <algorithm>
#include <utility>

#include "corbits/shape.hpp"

namespace corbits {

bool is_node_code(std::string_view code) {
  return code == "schedule-to-start-exceeded" || code == "unserved-after-start";
}

namespace {

template <class... F>
struct overloaded : F... {
  using F::operator()...;
};

std::string quoted_kind(std::string_view what, std::string_view kind) {
  return std::string(what) + std::string(kind);
}

std::optional<std::string> problem(const Append& a) {
  auto name = quoted_kind("append of ", a.kind);
  auto of = classify_kind(a.kind);
  const auto* const* k = std::get_if<const KernelKind*>(&of);
  if (k == nullptr || (*k)->cls != EventClass::decision) return name + ", which is not a decision";
  if (executor_appends((*k)->id)) return name + ", which the executor appends";
  if ((*k)->id == Kernel::values_erased) return name + ", which the node appends";
  return std::nullopt;
}

std::optional<std::string> problem(const Issue& i) {
  if (find_op(i.port, i.op) != nullptr) return std::nullopt;
  return "issue for " + i.port + "." + i.op + ", which is not in PORT_OPS";
}

std::optional<std::string> problem(const Fail& f) {
  // The node alone fails a run no executor served.
  auto code = f.error.empty() ? std::nullopt : f.error.value().find_string("code");
  if (!code || !is_node_code(*code)) return std::nullopt;
  return "fail with code " + std::string(*code) + ", which the node gives";
}

std::optional<std::string> problem(const ModuleCommand& c, std::string_view director_ref, Modules modules) {
  auto name = quoted_kind("module command of ", c.kind);
  auto of = classify_kind(c.kind);
  const auto* kind = std::get_if<ModuleKind>(&of);
  if (kind == nullptr || (kind->cls != EventClass::decision && kind->cls != EventClass::intent)) {
    return name + ", which is not a module's event or op";
  }
  auto module_name = std::string(kind->module);
  const auto* module = find_module(modules, kind->module);
  if (module == nullptr) {
    return name + ": director " + std::string(director_ref) + " carries no module " + module_name;
  }
  const shape::Shape* data = nullptr;
  bool is_op = kind->cls == EventClass::intent;
  if (is_op) {
    if (const auto* op = module->spec().op(kind->name)) data = op->input;
  } else if (const auto* event = module->spec().event(kind->name)) {
    data = event->data;
  }
  if (data == nullptr) {
    return name + ": " + module_name + " has no " + (is_op ? "op " : "event ") + std::string(kind->name);
  }
  auto issues = shape::check(c.data.value(), *data, "");
  if (issues.empty()) return std::nullopt;
  return c.kind + ": " + joined(issues);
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
    } else if (*type == "module") {
      auto kind = c.find_string("kind");
      auto data = c.find("data");
      if (!kind || !data) return Err{where + ": a module command takes kind and data"};
      auto text = [&](std::string_view key) {
        auto v = c.find_string(key);
        return v ? std::optional<std::string>(*v) : std::nullopt;
      };
      out.emplace_back(ModuleCommand{std::string(*kind), list.at(*data), text("key"), text("intentId")});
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

std::optional<std::string> check_commands(std::span<const Command> commands, std::string_view director_ref,
                                          Modules modules) {
  auto ends = [](const Command& c) { return std::holds_alternative<Complete>(c) || std::holds_alternative<Fail>(c); };
  if (std::count_if(commands.begin(), commands.end(), ends) > 1) return "more than one complete or fail";
  for (const auto& c : commands) {
    auto why = std::visit(overloaded{
                              [&](const ModuleCommand& m) { return problem(m, director_ref, modules); },
                              [](const Complete&) { return std::optional<std::string>(); },
                              [](const auto& other) { return problem(other); },
                          },
                          c);
    if (why) return why;
  }
  return std::nullopt;
}

namespace {

// Every director `roots` reach, each version once, in the order met.
std::vector<Director*> reached(std::vector<Director*> roots) {
  std::vector<Director*> found;
  for (std::size_t i = 0; i < roots.size(); ++i) {
    auto* d = roots[i];
    auto same = [&](const Director* held) { return held->ref() == d->ref() && held->hash() == d->hash(); };
    if (std::any_of(found.begin(), found.end(), same)) continue;
    found.push_back(d);
    auto spawned = d->directors();
    roots.insert(roots.end(), spawned.begin(), spawned.end());
  }
  return found;
}

Director* find(std::span<Director* const> all, std::string_view ref, std::optional<std::string_view> hash) {
  auto it = std::find_if(all.begin(), all.end(),
                         [&](const Director* d) { return d->ref() == ref && (!hash || d->hash() == *hash); });
  return it == all.end() ? nullptr : *it;
}

}  // namespace

Directors::Directors(std::vector<Director*> current, std::vector<Director*> previous)
    : current_(reached(std::move(current))), previous_(reached(std::move(previous))) {}

std::optional<std::string> Directors::problem() const {
  for (const auto* d : current_) {
    if (find(current_, d->ref(), std::nullopt) == d) continue;
    return "two directors have the ref " + std::string(d->ref()) + ": keep one, and the other as a previous version";
  }
  return std::nullopt;
}

Director* Directors::resolve(std::string_view ref, std::optional<std::string_view> hash) const {
  if (hash) {
    if (auto* d = find(current_, ref, hash)) return d;
    if (auto* d = find(previous_, ref, hash)) return d;
  }
  return find(current_, ref, std::nullopt);
}

bool Directors::holds(std::string_view ref) const {
  return find(current_, ref, std::nullopt) != nullptr || find(previous_, ref, std::nullopt) != nullptr;
}

}  // namespace corbits
