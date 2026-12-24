// JSON values made in code: what a director or a durable function hands to a
// tool, an op or a child.
#pragma once

#include <initializer_list>
#include <span>
#include <string_view>
#include <utility>

#include "corbits/json.hpp"

namespace corbits::json {

[[nodiscard]] Shared null();
[[nodiscard]] Shared boolean(bool b);
[[nodiscard]] Shared number(double d);
[[nodiscard]] Shared text(std::string_view s);
[[nodiscard]] Shared array(std::span<const Shared> items);
// A key given twice keeps its last value, as no object holds one twice.
using Entry = std::pair<std::string_view, Shared>;
[[nodiscard]] Shared object(std::span<const Entry> members);
[[nodiscard]] inline Shared object(std::initializer_list<Entry> members) {
  return object(std::span<const Entry>(members.begin(), members.size()));
}

}  // namespace corbits::json
