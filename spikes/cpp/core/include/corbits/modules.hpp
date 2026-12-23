// Modules (§3.8): a name, a version and the shapes of its kinds, with a
// state folded beside the kernel's, and a run read with the modules held.
#pragma once

#include <cstdint>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "corbits/blobs.hpp"
#include "corbits/event.hpp"
#include "corbits/json.hpp"
#include "corbits/result.hpp"
#include "corbits/shape.hpp"
#include "corbits/state.hpp"

namespace corbits {

// A named shape of a module: an event's data, or an input's.
struct ModuleKindSpec {
  std::string_view name;
  const shape::Shape* data;
};

struct ModuleOpSpec {
  std::string_view name;
  const shape::Shape* input;
  const shape::Shape* output;
  bool idempotent = false;  // whether recovery may call it again
};

// What a module declares, as constexpr tables a device keeps in flash.
struct ModuleSpec {
  std::string_view name;
  std::int64_t version = 1;
  std::span<const std::int64_t> reads{};  // earlier versions whose events it reads too
  std::span<const ModuleKindSpec> events{};
  std::span<const ModuleOpSpec> ops{};
  std::span<const ModuleKindSpec> inputs{};

  [[nodiscard]] bool reads_version(std::int64_t v) const;
  [[nodiscard]] const ModuleKindSpec* event(std::string_view name) const;
  [[nodiscard]] const ModuleOpSpec* op(std::string_view name) const;
  [[nodiscard]] const ModuleKindSpec* input(std::string_view name) const;
};

// A module's event as its reducer sees it: its class, its name without the
// module's, the version the run declares and the event's `data`.
struct ModuleEvent {
  EventClass cls;
  std::string_view name;
  std::int64_t version;
  json::Value data;
};

// A module as a reader holds it. Its code may fail, and says why.
class Module {
 public:
  using State = Result<json::Shared, std::string>;
  virtual ~Module() = default;
  [[nodiscard]] virtual const ModuleSpec& spec() const = 0;
  [[nodiscard]] virtual State init() const = 0;
  [[nodiscard]] virtual State reduce(const json::Shared& state, const ModuleEvent& event,
                                     const RunState& kernel) const = 0;

  // Its state in a run: the first one until the run holds any of it.
  [[nodiscard]] State of(const RunState& run) const;
};

using Modules = std::span<const Module* const>;
[[nodiscard]] const Module* find_module(Modules modules, std::string_view name);

struct ModuleRef {
  std::string name;
  std::int64_t version = 0;
  bool operator==(const ModuleRef&) const = default;
};
// The modules the run's director declared last.
[[nodiscard]] std::vector<ModuleRef> declared_modules(const RunState& state);

// Folds an event into the kernel's views and the state of the module it is
// of. Answers why that module's own code failed, or none.
[[nodiscard]] std::optional<std::string> reduce_with(RunState& state, Modules modules, const Event& event);

// A run's log read with some modules.
struct RunRead {
  RunState state;
  std::vector<ModuleRef> unknown;  // declared by a director, and read by none held
  std::vector<AbsentValue> absent;
};
// Why a log could not be read: refused, or a module's own code failed.
struct Unread {
  Failure failure;
  bool threw = false;
};
Result<RunRead, Unread> read_run(std::span<const json::Shared> log, Modules modules);

}  // namespace corbits
