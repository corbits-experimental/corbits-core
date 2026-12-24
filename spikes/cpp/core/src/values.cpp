#include "corbits/values.hpp"

#include <algorithm>
#include <string>

namespace corbits::json {
namespace {

template <class Write>
Shared made(Write write) {
  std::string out;
  Writer w(out);
  write(w);
  return *parse_shared(std::move(out));
}

void put(Writer& w, const Shared& v) {
  if (v.empty()) {
    w.null();
  } else {
    w.value(v.value());
  }
}

}  // namespace

Shared null() {
  return made([](Writer& w) { w.null(); });
}
Shared boolean(bool b) {
  return made([&](Writer& w) { w.boolean(b); });
}
Shared number(double d) {
  return made([&](Writer& w) { w.number(d); });
}
Shared text(std::string_view s) {
  return made([&](Writer& w) { w.string(s); });
}
Shared array(std::span<const Shared> items) {
  return made([&](Writer& w) {
    w.begin_array();
    for (const auto& item : items) put(w, item);
    w.end_array();
  });
}
Shared object(std::span<const Entry> members) {
  return made([&](Writer& w) {
    w.begin_object();
    for (auto it = members.begin(); it != members.end(); ++it) {
      auto again = [&](const Entry& later) { return later.first == it->first; };
      if (std::none_of(it + 1, members.end(), again)) put(w.key(it->first), it->second);
    }
    w.end_object();
  });
}

}  // namespace corbits::json
