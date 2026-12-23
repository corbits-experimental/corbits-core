#include "corbits/testee/match.hpp"

#include <vector>

namespace corbits::testee {
namespace {

using Miss = std::optional<std::string>;

bool fits(json::Value e, json::Value a, Matching m) {
  return !mismatch(e, a, m);
}

// The items of `want` in this order, others between them or not.
bool subsequence(json::Value want, json::Value got, Matching m) {
  auto next = got.items().begin();
  auto end = got.items().end();
  for (auto w : want.items()) {
    while (next != end && !fits(w, *next, m)) ++next;
    if (next == end) return false;
    ++next;
  }
  return true;
}

// Whether `got` is `want` in some order.
bool permuted(const std::vector<json::Value>& want, std::vector<json::Value>& got, std::size_t i, Matching m) {
  if (i == want.size()) return got.empty();
  for (std::size_t j = 0; j < got.size(); ++j) {
    if (!fits(want[i], got[j], m)) continue;
    auto taken = got[j];
    got.erase(got.begin() + static_cast<std::ptrdiff_t>(j));
    if (permuted(want, got, i + 1, m)) return true;
    got.insert(got.begin() + static_cast<std::ptrdiff_t>(j), taken);
  }
  return false;
}

std::vector<json::Value> list(json::Value v) {
  std::vector<json::Value> out;
  for (auto item : v.items()) out.push_back(item);
  return out;
}

bool holds(std::string_view op, json::Value arg, json::Value a, Matching m, bool& known) {
  if (op == "$any") return true;
  if (op == "$exact") return fits(arg, a, Matching::exact);
  if (op == "$not") return !fits(arg, a, m);
  if (op == "$text") {
    if (!a.is_string()) return false;
    for (auto part : arg.items()) {
      if (a.string().find(part.string()) == std::string_view::npos) return false;
    }
    return true;
  }
  if (op == "$contains") {
    if (!a.is_array()) return false;
    for (auto item : a.items()) {
      if (fits(arg, item, m)) return true;
    }
    return false;
  }
  if (op == "$subsequence") return a.is_array() && subsequence(arg, a, m);
  if (op == "$set") {
    if (!a.is_array() || a.size() != arg.size()) return false;
    auto got = list(a);
    return permuted(list(arg), got, 0, m);
  }
  known = false;
  return false;
}

}  // namespace

Miss mismatch(json::Value e, json::Value a, Matching matching, const std::string& at) {
  auto miss = [&](std::string_view why) {
    return at + " " + std::string(why) + ":\n    want " + json::to_string(e) + "\n    got  " + json::to_string(a);
  };
  if (e.is_object() && e.size() == 1 && (*e.members().begin()).key.starts_with('$')) {
    auto [op, arg] = *e.members().begin();
    bool known = true;
    if (holds(op, arg, a, matching, known)) return std::nullopt;
    return miss(known ? "differs" : "asks an operator this matcher does not read");
  }
  if (e.is_array()) {
    if (!a.is_array() || a.size() != e.size()) return miss("is not a list of " + std::to_string(e.size()));
    std::size_t i = 0;
    auto got = a.items().begin();
    for (auto want : e.items()) {
      if (auto m = mismatch(want, *got++, matching, at + "/" + std::to_string(i++))) return m;
    }
    return std::nullopt;
  }
  if (!e.is_object()) return json::equal(e, a) ? std::nullopt : Miss(miss("differs"));
  if (!a.is_object()) return miss("is not an object");
  for (auto [key, want] : e.members()) {
    auto got = a.find(key);
    if (!got) return miss("lacks " + std::string(key));
    if (auto m = mismatch(want, *got, matching, at + "/" + std::string(key))) return m;
  }
  if (matching == Matching::exact) {
    for (auto m : a.members()) {
      if (!e.find(m.key)) return miss("holds " + std::string(m.key) + ", which the row does not");
    }
  }
  return std::nullopt;
}

}  // namespace corbits::testee
