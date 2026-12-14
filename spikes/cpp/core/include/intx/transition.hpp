// validateTransition: whether an event may follow a state.
// The rules are a table, one row per row of the document's, checked in its
// order; the first an event breaks refuses it.
#pragma once

#include <optional>
#include <span>
#include <string_view>

#include "intx/event.hpp"
#include "intx/result.hpp"
#include "intx/state.hpp"

namespace intx {

struct Rule {
  std::string_view id;
  std::string_view code;
  std::string_view requires_;  // the table's "requires", the refusal's message
  bool (*judges)(const RunState&, const Event&);
  bool (*holds)(const RunState&, const Event&);
};

[[nodiscard]] std::span<const Rule> transition_rules();

// The refusal of the first rule `event` breaks after `state`, or none.
// Its Failure carries the rule's code and id.
[[nodiscard]] std::optional<Failure> validate_transition(const RunState& state, const Event& event);

}  // namespace intx
