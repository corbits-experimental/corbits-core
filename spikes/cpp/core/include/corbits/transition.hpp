// validateTransition: whether an event may follow a state.
// The rules are a table, one row per row of the document's, checked in its
// order; the first an event breaks refuses it.
#pragma once

#include <optional>
#include <span>
#include <string>
#include <string_view>

#include "corbits/event.hpp"
#include "corbits/result.hpp"
#include "corbits/state.hpp"

namespace corbits {

struct Rule {
  std::string_view id;
  std::string_view code;
  bool (*judges)(const RunState&, const Event&);
  bool (*holds)(const RunState&, const Event&);
  // The refusal's message, asked only of an event the rule refuses.
  std::string (*says)(const RunState&, const Event&);
};

[[nodiscard]] std::span<const Rule> transition_rules();

// The refusal of the first rule `event` breaks after `state`, or none.
// Its Failure carries the rule's code and id.
[[nodiscard]] std::optional<Failure> validate_transition(const RunState& state, const Event& event);

}  // namespace corbits
