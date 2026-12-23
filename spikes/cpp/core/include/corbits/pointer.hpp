// JSON Pointers (RFC 6901), as the format names a value of an event: the
// value one reaches, and a value written anew with others in some places.
#pragma once

#include <optional>
#include <span>
#include <string>
#include <string_view>

#include "corbits/json.hpp"

namespace corbits::json {

// The value `pointer` reaches in `v`, if there is one; `v` itself for "".
[[nodiscard]] std::optional<Value> at_pointer(Value v, std::string_view pointer);

struct Edit {
  std::string pointer;
  std::string json;  // the value to stand there, written
};

// Writes `v` with each edit's value at its pointer. An edit of a place `v`
// does not have writes nothing.
void write_edited(Writer& w, Value v, std::span<const Edit> edits);
[[nodiscard]] std::string edited(Value v, std::span<const Edit> edits);

}  // namespace corbits::json
