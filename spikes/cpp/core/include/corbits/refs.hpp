// Refs (§3.7): a value outside the event that names it, inline as
// `text:<string>` for prose and `json:<JSON>` for anything structured.
#pragma once

#include <optional>
#include <string>
#include <string_view>

#include "corbits/json.hpp"

namespace corbits {

// A ref as JSON, { "ref": ... }: what `Complete` takes.
[[nodiscard]] json::Shared text_ref(std::string_view text);
[[nodiscard]] json::Shared json_ref(json::Value value);

// The value `ref` holds, or none for a scheme this reader does not know or
// text that is not the JSON it says it is.
[[nodiscard]] std::optional<json::Shared> read_ref(std::string_view ref);

// The value a ref names, and the ref itself for one that does not read, so
// nothing is lost.
[[nodiscard]] json::Shared ref_value(std::string_view ref);

}  // namespace corbits
