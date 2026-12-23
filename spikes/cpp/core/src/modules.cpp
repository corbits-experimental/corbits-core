#include "corbits/modules.hpp"

#include <algorithm>

namespace corbits {
namespace {

template <class T>
const T* named(std::span<const T> all, std::string_view name) {
  auto it = std::find_if(all.begin(), all.end(), [&](const T& x) { return x.name == name; });
  return it == all.end() ? nullptr : &*it;
}

std::vector<ModuleRef> refs(std::optional<json::Value> list) {
  std::vector<ModuleRef> out;
  if (!list || !list->is_array()) return out;
  for (auto m : list->items()) {
    auto version = m.find("version");
    out.push_back(
        {std::string(m.find_string("name").value_or("")), version ? json::safe_integer(*version).value_or(0) : 0});
  }
  return out;
}

const ModuleRef* find_ref(const std::vector<ModuleRef>& all, std::string_view name) {
  return named(std::span<const ModuleRef>(all), name);
}

// Every kind is the kernel's or of a module the run declares by then;
// answers the modules it declared.
Result<std::vector<ModuleRef>, Failure> declared(std::span<const json::Shared> log) {
  std::vector<ModuleRef> current, all;
  for (const auto& item : log) {
    auto event = item.value();
    auto written = [&](std::string_view key) {
      auto v = event.find(key);
      return v ? json::to_string(*v) : std::string("missing");
    };
    auto v = event.find("v");
    if (!v || json::safe_integer(*v) != kFormat) {
      return Err{failure("unsupported-format", "seq " + written("seq") + ": format " + written("v") +
                                                   ", and this reader reads up to " + std::to_string(kFormat))};
    }
    auto kind = event.find_string("kind").value_or("");
    if (kind == "director.resolved") {
      auto data = event.find("data");
      current = refs(data ? data->find("modules") : std::nullopt);
      for (const auto& m : current) {
        if (std::find(all.begin(), all.end(), m) == all.end()) all.push_back(m);
      }
    }
    auto of = classify_kind(kind);
    const auto* module = std::get_if<ModuleKind>(&of);
    if (std::holds_alternative<UnknownKind>(of) ||
        (module != nullptr && find_ref(current, module->module) == nullptr)) {
      return Err{failure("unknown-kind", "seq " + written("seq") + ": " + std::string(kind) +
                                             " is neither a kernel kind nor a kind of a module the run declares")};
    }
  }
  return all;
}

}  // namespace

bool ModuleSpec::reads_version(std::int64_t v) const {
  return v == version || std::find(reads.begin(), reads.end(), v) != reads.end();
}
const ModuleKindSpec* ModuleSpec::event(std::string_view n) const {
  return named(events, n);
}
const ModuleOpSpec* ModuleSpec::op(std::string_view n) const {
  return named(ops, n);
}
const ModuleKindSpec* ModuleSpec::input(std::string_view n) const {
  return named(inputs, n);
}

Module::State Module::of(const RunState& run) const {
  auto it = run.modules.find(spec().name);
  if (it == run.modules.end()) return init();
  return it->second.state;
}

const Module* find_module(Modules modules, std::string_view name) {
  auto it = std::find_if(modules.begin(), modules.end(), [&](const Module* m) { return m->spec().name == name; });
  return it == modules.end() ? nullptr : *it;
}

std::vector<ModuleRef> declared_modules(const RunState& state) {
  const auto& modules = state.status.modules;
  return refs(modules.empty() ? std::nullopt : std::optional(modules.value()));
}

std::optional<std::string> reduce_with(RunState& state, Modules modules, const Event& event) {
  reduce(state, event);
  if (modules.empty()) return std::nullopt;
  if (event.is(Kernel::director_resolved)) {
    for (const auto& ref : declared_modules(state)) {
      const auto* module = find_module(modules, ref.name);
      if (module == nullptr || module->spec().reads_version(ref.version)) continue;
      auto kept = state.modules.find(ref.name);
      if (kept != state.modules.end() && kept->second.unread) continue;
      auto first = module->init();
      if (!first) return std::move(first).error();
      state.modules.insert_or_assign(ref.name, ModuleState{std::move(*first), ref.version, false});
    }
    return std::nullopt;
  }
  const auto* kind = std::get_if<ModuleKind>(&event.kind_of());
  if (kind == nullptr) return std::nullopt;
  const auto* module = find_module(modules, kind->module);
  auto refs = declared_modules(state);
  const auto* ref = find_ref(refs, kind->module);
  if (module == nullptr || ref == nullptr) return std::nullopt;
  auto kept = state.modules.find(kind->module);
  if (kept != state.modules.end() && (kept->second.unread || kept->second.absent)) return std::nullopt;
  std::vector<AbsentValue> absent;
  add_absent_values(event.root(), absent);
  auto next = absent.empty() ? module->of(state) : module->init();
  if (next && absent.empty()) {
    next = module->reduce(*next, {kind->cls, kind->name, ref->version, event.data()}, state);
  }
  if (!next) return std::move(next).error();
  state.modules.insert_or_assign(std::string(kind->module),
                                 ModuleState{std::move(*next), std::nullopt, !absent.empty()});
  return std::nullopt;
}

Result<RunRead, Unread> read_run(std::span<const json::Shared> log, Modules modules) {
  auto all = declared(log);
  if (!all) return Err{Unread{std::move(all).error(), false}};
  RunRead read;
  for (auto& ref : *all) {
    const auto* module = find_module(modules, ref.name);
    if (module == nullptr || !module->spec().reads_version(ref.version)) read.unknown.push_back(std::move(ref));
  }
  for (const auto& item : log) {
    auto event = parse_event(item);
    if (!event) return Err{Unread{Failure{.message = joined(event.error().issues)}, true}};
    if (auto why = reduce_with(read.state, modules, *event)) return Err{Unread{Failure{.message = *why}, true}};
    add_absent_values(item.value(), read.absent);
  }
  return read;
}

}  // namespace corbits
