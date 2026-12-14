// What a director is and what it returns: a cause in, a
// list of commands out. A director that fails says so as a value, Thrown,
// since nothing here throws.
#pragma once

#include <optional>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

#include "intx/event.hpp"
#include "intx/json.hpp"
#include "intx/result.hpp"
#include "intx/state.hpp"

namespace intx {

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
struct Complete {
  json::Shared output;  // { ref }, or empty
};
struct Fail {
  json::Shared error;  // a Failure
};
using Command = std::variant<Append, Issue, Complete, Fail>;

// Commands as JSON, as a director across a wire, or a scenario, writes them.
Result<std::vector<Command>, std::string> parse_commands(json::Shared list);

// checkCommands: why a list cannot be carried out, before anything is
// staged, or none.
[[nodiscard]] std::optional<std::string> check_commands(const std::vector<Command>& commands);

// --- the director ---

struct Thrown {
  std::string message;
};
using Decision = std::variant<std::vector<Command>, Thrown>;

class Director {
 public:
  virtual ~Director() = default;
  [[nodiscard]] virtual std::string_view ref() const = 0;
  [[nodiscard]] virtual std::string_view hash() const = 0;
  virtual Decision decide(const RunState& state, const Cause& cause) = 0;
};

// The directors an executor may run, by ref and the hash a run is under.
class Directors {
 public:
  virtual ~Directors() = default;
  virtual Director* resolve(std::string_view ref, std::optional<std::string_view> hash) = 0;
  // failUnresolved: only a node that is its runs' sole executor says yes.
  [[nodiscard]] virtual bool fail_unresolved(std::string_view /*ref*/) const { return false; }
};

}  // namespace intx
