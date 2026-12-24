// What a director is and what it returns: a cause in, a
// list of commands out. A director that fails says so as a value, Thrown,
// since nothing here throws.
#pragma once

#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

#include "corbits/event.hpp"
#include "corbits/json.hpp"
#include "corbits/modules.hpp"
#include "corbits/result.hpp"
#include "corbits/state.hpp"

namespace corbits {

// --- causes ---

struct Started {
  std::string at;  // run.started's
};
struct InputCause {
  Event event;  // as the log records it, but for its sigs
};
struct OutcomeCause {
  Event event;
  Event intent;  // the intent it answers
};
using Cause = std::variant<Started, InputCause, OutcomeCause>;

void write_cause(json::Writer& w, const Cause& cause);
// How a message names the cause: "started", or its event's kind.
[[nodiscard]] std::string_view cause_name(const Cause& cause);

// --- commands ---

struct Append {
  std::string kind;
  json::Shared data;
};
struct Issue {
  std::string port;
  std::string op;
  json::Shared input;
  std::optional<std::string> intent_id;
};
// An event or a call of a module the director carries, by its kind:
// `payments:noted`, or `intent.payments:charge`.
struct ModuleCommand {
  std::string kind;
  json::Shared data;
  std::optional<std::string> key;        // what a call's effect is made once under
  std::optional<std::string> intent_id;  // a call's, when the director names it
};
struct Complete {
  json::Shared output;  // { ref }, or empty
};
struct Fail {
  json::Shared error;  // a Failure
};
using Command = std::variant<Append, Issue, ModuleCommand, Complete, Fail>;

// Commands as JSON, as a director across a wire, or a scenario, writes them.
Result<std::vector<Command>, std::string> parse_commands(json::Shared list);

// Why a list of a director's commands is none a run may take, before
// anything is staged, or none. Whether each event fits its shape, its size
// and the transition rules is judged as it is staged.
// Whether only a node may fail a run with this code.
[[nodiscard]] bool is_node_code(std::string_view code);
[[nodiscard]] std::optional<std::string> check_commands(std::span<const Command> commands,
                                                        std::string_view director_ref, Modules modules);

// --- the director ---

struct Thrown {
  std::string message;
};
using Decision = std::variant<std::vector<Command>, Thrown>;

class Director {
 public:
  virtual ~Director() = default;
  // `directorRef` on run.started and director.resolved: a name (§1).
  [[nodiscard]] virtual std::string_view ref() const = 0;
  // `directorHash` on director.resolved: another whenever it decides
  // differently.
  [[nodiscard]] virtual std::string_view hash() const = 0;
  // The directors it may spawn, held with it.
  [[nodiscard]] virtual std::span<Director* const> directors() const { return {}; }
  // The modules it declares on director.resolved and decides with.
  [[nodiscard]] virtual Modules modules() const { return {}; }
  // Pure: the same state and cause give the same commands.
  virtual Decision decide(const RunState& state, const Cause& cause) = 0;
};

// How an executor finds the director of a run.
class Resolver {
 public:
  virtual ~Resolver() = default;
  // The director that decides a run of `ref` whose log names `hash`.
  [[nodiscard]] virtual Director* resolve(std::string_view ref, std::optional<std::string_view> hash) const = 0;
  // Whether any version of `ref` is held, current or kept.
  [[nodiscard]] virtual bool holds(std::string_view ref) const = 0;
};

// The directors an executor holds: current ones, and earlier versions kept
// for the runs under their hash. It borrows them; each outlives it.
class Directors final : public Resolver {
 public:
  // Of one director to a ref, and those they may spawn.
  explicit Directors(std::vector<Director*> current = {}, std::vector<Director*> previous = {});

  // Why these cannot be held together, or none: two current directors have
  // one ref, so which decides a new run is not known.
  [[nodiscard]] std::optional<std::string> problem() const;

  // The one of `hash`, else the current one of `ref`.
  [[nodiscard]] Director* resolve(std::string_view ref, std::optional<std::string_view> hash) const override;
  [[nodiscard]] bool holds(std::string_view ref) const override;
  // The current ones, spawned ones among them: what a claim offers to run.
  [[nodiscard]] std::span<Director* const> current() const { return current_; }

 private:
  std::vector<Director*> current_, previous_;
};

}  // namespace corbits
