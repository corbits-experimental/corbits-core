// Shapes as data: the closed shapes of the format,
// declared as constexpr tables that live in flash, and one function that
// checks a value against one. A shape names exactly the keys it takes, so a
// key beyond them is refused by name, and every length counts code points.
#pragma once

#include <cstdint>
#include <span>
#include <string>
#include <string_view>

#include "corbits/json.hpp"
#include "corbits/result.hpp"

namespace corbits::shape {

enum class Kind : std::uint8_t {
  any,          // an open slot: any value
  string,       // a string of min..max code points
  id,           // [A-Za-z0-9_-]{1,128} (§1)
  name,         // a Name (§1, Names)
  time,         // IsoTime (§2.1)
  message_id,   // bare: no <, > or ECMAScript white space
  blob_name,    // sha256-<64 hex> (§3.7)
  media_type,   // type/subtype, RFC 6838 restricted names (§3.7)
  module_name,  // [a-z][a-z0-9-]*, not intent, outcome or input (§3.8)
  input_kind,   // the kind of a module's input, input.<module>:<name>
  integer,      // a whole number within min..max, at most ±(2^53 − 1)
  number,       // any number within min..max
  boolean,
  one_of,  // one of `options`, a string enum or a constant
  object,  // exactly `fields`
  record,  // any keys, each value `item`
  labels,  // Labels (§3.1)
  array,   // min..max items of `item`
  tagged,  // an object told apart by its string member `tag`
  any_of,  // the first of `variants` that fits
  result,  // PortResult of `item` (§3.5)
};

struct Shape;

struct Field {
  std::string_view name;
  const Shape* shape;
  bool required;
};

struct Variant {
  std::string_view tag;  // the value of the tag, for `tagged`
  const Shape* shape;
};

struct Shape {
  Kind kind = Kind::any;
  std::string_view what;  // what a value must be, for an issue
  std::span<const Field> fields{};
  const Shape* item = nullptr;
  std::span<const std::string_view> options{};
  std::span<const Variant> variants{};
  std::string_view tag{};
  double min = 0;
  double max = 0;
  bool open = false;  // an object that takes keys beyond its fields
};

inline constexpr double kSafe = 9007199254740991.0;  // 2^53 − 1

// Builders for the tables.
constexpr Shape any() {
  return {.kind = Kind::any, .what = "any value"};
}
constexpr Shape string(double min = 0, double max = kSafe) {
  return {.kind = Kind::string, .what = min > 0 ? "a non-empty string" : "a string", .min = min, .max = max};
}
constexpr Shape of(Kind k, std::string_view what) {
  return {.kind = k, .what = what};
}
constexpr Shape integer(double min, double max = kSafe) {
  return {.kind = Kind::integer, .what = "an integer", .min = min, .max = max};
}
constexpr Shape number(double min = -1e308, double max = 1e308) {
  return {.kind = Kind::number, .what = "a number", .min = min, .max = max};
}
constexpr Shape one_of(std::span<const std::string_view> options, std::string_view what) {
  return {.kind = Kind::one_of, .what = what, .options = options};
}
constexpr Shape object(std::span<const Field> fields, std::string_view what = "an object") {
  return {.kind = Kind::object, .what = what, .fields = fields};
}
// A module's own shape: what it declares must fit, and more may come.
constexpr Shape open_object(std::span<const Field> fields, std::string_view what = "an object") {
  return {.kind = Kind::object, .what = what, .fields = fields, .open = true};
}
constexpr Shape record(const Shape* item, std::string_view what = "an object") {
  return {.kind = Kind::record, .what = what, .item = item};
}
constexpr Shape array(const Shape* item, double min = 0, double max = kSafe, std::string_view what = "an array") {
  return {.kind = Kind::array, .what = what, .item = item, .min = min, .max = max};
}
constexpr Shape tagged(std::string_view tag, std::span<const Variant> variants, std::string_view what) {
  return {.kind = Kind::tagged, .what = what, .variants = variants, .tag = tag};
}
constexpr Shape any_of(std::span<const Variant> variants, std::string_view what) {
  return {.kind = Kind::any_of, .what = what, .variants = variants};
}
constexpr Shape result(const Shape* output) {
  return {.kind = Kind::result, .what = "a PortResult", .item = output};
}

// Checks `v` against `s`, adding an issue per thing wrong, each naming
// `path` and below (`data.answer.content[0].source`).
void check(json::Value v, const Shape& s, std::string_view path, Issues& issues);

[[nodiscard]] inline Issues check(json::Value v, const Shape& s, std::string_view path) {
  Issues issues;
  check(v, s, path, issues);
  return issues;
}

// The patterns, for callers that check one string.
[[nodiscard]] bool is_id(std::string_view s);
[[nodiscard]] bool is_time(std::string_view s);
[[nodiscard]] bool is_blob_name(std::string_view s);
[[nodiscard]] bool is_module_name(std::string_view s);
[[nodiscard]] bool is_local_name(std::string_view s);  // [a-z][A-Za-z0-9_-]*
[[nodiscard]] bool is_input_kind(std::string_view s);

}  // namespace corbits::shape
