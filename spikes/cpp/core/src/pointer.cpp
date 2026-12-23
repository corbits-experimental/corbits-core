#include "corbits/pointer.hpp"

#include <algorithm>
#include <vector>

namespace corbits::json {
namespace {

// Whether `pointer` starts with the reference token of `key`, taken off it
// when it does.
bool take_token(std::string_view& pointer, std::string_view key) {
  if (!pointer.starts_with('/')) return false;
  auto rest = pointer.substr(1);
  for (char c : key) {
    std::string_view written = c == '~' ? "~0" : c == '/' ? "~1" : std::string_view(&c, 1);
    if (!rest.starts_with(written)) return false;
    rest.remove_prefix(written.size());
  }
  if (!rest.empty() && rest.front() != '/') return false;
  pointer = rest;
  return true;
}

// An edit still to make, and what is left of its pointer below `v`.
struct Below {
  std::string_view pointer;
  const Edit* edit;
};

void write(Writer& w, Value v, const std::vector<Below>& edits) {
  if (edits.empty()) {
    w.value(v);
    return;
  }
  // The last one made of a place stands, as if made in turn.
  for (auto e = edits.rbegin(); e != edits.rend(); ++e) {
    if (e->pointer.empty()) {
      w.raw(e->edit->json);
      return;
    }
  }
  auto under = [&](std::string_view key) {
    std::vector<Below> out;
    for (auto e : edits) {
      if (take_token(e.pointer, key)) out.push_back(e);
    }
    return out;
  };
  if (v.is_object()) {
    w.begin_object();
    for (auto m : v.members()) {
      w.key(m.key);
      write(w, m.value, under(m.key));
    }
    w.end_object();
  } else if (v.is_array()) {
    w.begin_array();
    std::size_t i = 0;
    for (auto item : v.items()) write(w, item, under(std::to_string(i++)));
    w.end_array();
  } else {
    w.value(v);
  }
}

}  // namespace

std::optional<Value> at_pointer(Value v, std::string_view pointer) {
  while (!pointer.empty()) {
    std::optional<Value> next;
    if (v.is_object()) {
      for (auto m : v.members()) {
        if (take_token(pointer, m.key)) {
          next = m.value;
          break;
        }
      }
    } else if (v.is_array()) {
      std::size_t i = 0;
      for (auto item : v.items()) {
        if (take_token(pointer, std::to_string(i++))) {
          next = item;
          break;
        }
      }
    }
    if (!next) return std::nullopt;
    v = *next;
  }
  return v;
}

void write_edited(Writer& w, Value v, std::span<const Edit> edits) {
  std::vector<Below> below;
  below.reserve(edits.size());
  for (const auto& e : edits) below.push_back({e.pointer, &e});
  write(w, v, below);
}

std::string edited(Value v, std::span<const Edit> edits) {
  std::string out;
  Writer w(out);
  write_edited(w, v, edits);
  return out;
}

}  // namespace corbits::json
