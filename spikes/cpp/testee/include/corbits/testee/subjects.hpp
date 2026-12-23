// The pure subjects of the rows this spike answers: each calls the library
// with what a row gives and shows what it answered. Nothing here knows a
// row or its answer.
#pragma once

#include <optional>
#include <string_view>
#include <vector>

#include "corbits/testee/fixtures.hpp"

namespace corbits::testee {

[[nodiscard]] std::vector<std::string_view> subjects();
// What a subject answers, or none when this spike has nothing to answer it.
std::optional<Shown> ask(std::string_view subject, const json::Shared& given);

}  // namespace corbits::testee
