// The matching rule of the corpus (manifest.json `operators`), for what
// scenarios use of it: how what a row expects is compared with what was
// answered.
#pragma once

#include <optional>
#include <string>

#include "corbits/json.hpp"

namespace corbits::testee {

// `exact`: an answer holds no key the row does not. `subset`: it may.
enum class Matching : std::uint8_t { exact, subset };

// The first way `actual` strays from `expected`, or none.
[[nodiscard]] std::optional<std::string> mismatch(json::Value expected, json::Value actual, Matching matching,
                                                  const std::string& at = "");

}  // namespace corbits::testee
