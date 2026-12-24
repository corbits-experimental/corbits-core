#include "corbits/refs.hpp"

#include <algorithm>
#include <iterator>
#include <utility>

namespace corbits {
namespace {

constexpr std::string_view kText = "text:";
constexpr std::string_view kJson = "json:";

json::Shared quoted(std::string_view text) {
  std::string out;
  json::Writer(out).string(text);
  return *json::parse_shared(std::move(out));
}

json::Shared ref(std::string_view scheme, std::string_view rest) {
  std::string out;
  json::Writer(out).begin_object().key("ref").string(std::string(scheme) + std::string(rest)).end_object();
  return *json::parse_shared(std::move(out));
}

// ECMAScript's white space, which String.prototype.trim takes off.
constexpr std::string_view kSpaces[] = {
    "\t",           "\n",           "\v",           "\f",           "\r",           " ",
    "\xC2\xA0",     "\xE1\x9A\x80", "\xE2\x80\x80", "\xE2\x80\x81", "\xE2\x80\x82", "\xE2\x80\x83",
    "\xE2\x80\x84", "\xE2\x80\x85", "\xE2\x80\x86", "\xE2\x80\x87", "\xE2\x80\x88", "\xE2\x80\x89",
    "\xE2\x80\x8A", "\xE2\x80\xA8", "\xE2\x80\xA9", "\xE2\x80\xAF", "\xE2\x81\x9F", "\xE3\x80\x80",
    "\xEF\xBB\xBF"};

std::string_view trimmed(std::string_view s) {
  auto all_off = [](auto off_one) {
    while (std::any_of(std::begin(kSpaces), std::end(kSpaces), off_one)) {
    }
  };
  all_off([&](std::string_view space) { return s.starts_with(space) && (s.remove_prefix(space.size()), true); });
  all_off([&](std::string_view space) { return s.ends_with(space) && (s.remove_suffix(space.size()), true); });
  return s;
}

}  // namespace

json::Shared text_ref(std::string_view text) {
  return ref(kText, text);
}

json::Shared json_ref(json::Value value) {
  return ref(kJson, json::to_string(value));
}

std::optional<json::Shared> read_ref(std::string_view ref) {
  if (ref.starts_with(kText)) return quoted(ref.substr(kText.size()));
  if (!ref.starts_with(kJson)) return std::nullopt;
  auto parsed = json::parse_shared(std::string(ref.substr(kJson.size())));
  if (!parsed) return std::nullopt;
  return std::move(*parsed);
}

json::Shared ref_value(std::string_view ref) {
  auto read = read_ref(ref);
  return read ? std::move(*read) : quoted(ref);
}

std::string text_of(json::Value content) {
  std::string out;
  bool first = true;
  for (auto block : content.items()) {
    auto type = block.find_string("type").value_or("");
    auto key = type == "text" ? "text" : type == "refusal" ? "reason" : type == "safety_rating" ? "blockReason" : "";
    auto said = block.find_string(key);
    if (!said) continue;
    if (!std::exchange(first, false)) out += '\n';
    out += *said;
  }
  return std::string(trimmed(out));
}

std::string text_of_result(json::Value content) {
  if (content.is_string()) return std::string(content.string());
  return content.is_array() ? text_of(content) : json::canonical(content);
}

}  // namespace corbits
