#include "corbits/shape.hpp"

#include "corbits/names.hpp"
#include "corbits/shapes.hpp"

#include <algorithm>

namespace corbits::shape {
namespace {

bool between(char c, char lo, char hi) {
  return c >= lo && c <= hi;
}
bool id_char(char c) {
  return between(c, 'a', 'z') || between(c, 'A', 'Z') || between(c, '0', '9') || c == '_' || c == '-';
}

// One code point of WTF-8 at s[i], advancing i.
char32_t next_code_point(std::string_view s, std::size_t& i) {
  auto u = [&](std::size_t k) { return static_cast<char32_t>(static_cast<unsigned char>(s[i + k])); };
  char32_t c = u(0);
  std::size_t n = c < 0x80 ? 1 : c < 0xE0 ? 2 : c < 0xF0 ? 3 : 4;
  if (i + n > s.size()) n = 1;
  char32_t cp = n == 1 ? c : n == 2 ? c & 0x1F : n == 3 ? c & 0x0F : c & 0x07;
  for (std::size_t k = 1; k < n; ++k) cp = (cp << 6) | (u(k) & 0x3F);
  i += n;
  return cp;
}

// ECMAScript's white space and line terminators, as a message id's pattern
// spells them out, and the angle brackets of a framed id.
bool framing_or_space(char32_t c) {
  switch (c) {
    case '<':
    case '>':
    case '\t':
    case '\n':
    case '\v':
    case '\f':
    case '\r':
    case ' ':
    case 0x00A0:
    case 0x1680:
    case 0x2028:
    case 0x2029:
    case 0x202F:
    case 0x205F:
    case 0x3000:
    case 0xFEFF: return true;
    default: return c >= 0x2000 && c <= 0x200A;
  }
}

std::string describe(json::Value v) {
  switch (v.type()) {
    case json::Type::null: return "null";
    case json::Type::boolean: return v.boolean() ? "true" : "false";
    case json::Type::number: return "the number " + std::string(v.spelling());
    case json::Type::array: return "an array";
    case json::Type::object: return "an object";
    case json::Type::string: {
      auto s = v.string();
      std::string out = "\"";
      out += s.substr(0, 40);
      if (s.size() > 40) out += "...";
      return out + "\"";
    }
  }
  return "?";
}

std::string join(std::string_view path, std::string_view key) {
  std::string out(path);
  if (!out.empty()) out += '.';
  out += key;
  return out;
}

std::string index_path(std::string_view path, std::size_t i) {
  return std::string(path) + "[" + std::to_string(i) + "]";
}

// Whether a text, or a number, is what the shape takes, so that only this one
// is wrong: then the issue says which it was, and else of what type.
bool takes_type(json::Value v, const Shape& s) {
  bool number = s.kind == Kind::integer || s.kind == Kind::number;
  bool neither = s.kind == Kind::boolean || s.kind == Kind::object || s.kind == Kind::record ||
                 s.kind == Kind::labels || s.kind == Kind::array || s.kind == Kind::tagged || s.kind == Kind::result;
  return v.is_number() ? number : !v.is_string() || (!number && !neither);
}

void wrong(json::Value v, const Shape& s, std::string_view path, Issues& issues) {
  auto was = takes_type(v, s) ? describe(v) : v.is_string() ? "a string" : "a number";
  issues.push_back(std::string(path) + " must be " + std::string(s.what) + " (was " + was + ")");
}

// What an integer's bounds say, when the shape sets any.
std::string bounds(const Shape& s) {
  auto text = [](double d) { return std::to_string(static_cast<std::int64_t>(d)); };
  if (s.max < kSafe) return " from " + text(s.min) + " to " + text(s.max);
  return s.min > -kSafe ? " of at least " + text(s.min) : "";
}

// The one variant that takes a value of `v`'s JSON type at all, whose own
// issues say more than that none fits.
const Shape* only_variant(json::Value v, const Shape& s) {
  const Shape* found = nullptr;
  for (const auto& x : s.variants) {
    auto kind = x.shape->kind;
    bool takes = v.is_array() ? kind == Kind::array
                              : v.is_object() && (kind == Kind::object || kind == Kind::record || kind == Kind::tagged);
    if (!takes) continue;
    if (found != nullptr) return nullptr;
    found = x.shape;
  }
  return found;
}

void check_fields(json::Value v, std::span<const Field> fields, std::string_view path, Issues& issues,
                  std::string_view skip = {}, bool open = false) {
  for (auto m : v.members()) {
    if (m.key == skip) continue;
    auto f = std::find_if(fields.begin(), fields.end(), [&](const Field& x) { return x.name == m.key; });
    if (f == fields.end()) {
      if (!open) issues.push_back(join(path, m.key) + " must be removed");
    } else {
      check(m.value, *f->shape, join(path, m.key), issues);
    }
  }
  for (const auto& f : fields) {
    if (f.required && f.name != skip && !v.find(f.name)) {
      issues.push_back(join(path, f.name) + " must be " + std::string(f.shape->what) + " (was missing)");
    }
  }
}

bool fits(json::Value v, const Shape& s) {
  Issues scratch;
  check(v, s, "", scratch);
  return scratch.empty();
}

}  // namespace

bool is_id(std::string_view s) {
  return !s.empty() && s.size() <= 128 && std::all_of(s.begin(), s.end(), id_char);
}

bool is_time(std::string_view s) {
  // YYYY-MM-DDTHH:MM:SS[.fraction]Z
  constexpr std::string_view kForm = "dddd-dd-ddTdd:dd:dd";
  if (s.size() < kForm.size() + 1 || s.back() != 'Z') return false;
  for (std::size_t i = 0; i < kForm.size(); ++i) {
    if (kForm[i] == 'd' ? !between(s[i], '0', '9') : s[i] != kForm[i]) return false;
  }
  auto rest = s.substr(kForm.size(), s.size() - kForm.size() - 1);
  if (rest.empty()) return true;
  return rest.size() >= 2 && rest[0] == '.' &&
         std::all_of(rest.begin() + 1, rest.end(), [](char c) { return between(c, '0', '9'); });
}

bool is_blob_name(std::string_view s) {
  return s.size() == 71 && s.starts_with("sha256-") &&
         std::all_of(s.begin() + 7, s.end(), [](char c) { return between(c, '0', '9') || between(c, 'a', 'f'); });
}

bool is_module_name(std::string_view s) {
  if (s.empty() || !between(s[0], 'a', 'z')) return false;
  if (!std::all_of(s.begin(), s.end(), [](char c) { return between(c, 'a', 'z') || between(c, '0', '9') || c == '-'; }))
    return false;
  return s != "intent" && s != "outcome" && s != "input";
}

bool is_local_name(std::string_view s) {
  return !s.empty() && between(s[0], 'a', 'z') && std::all_of(s.begin(), s.end(), id_char);
}

bool is_input_kind(std::string_view s) {
  constexpr std::string_view kPrefix = "input.";
  auto colon = s.find(':');
  return s.starts_with(kPrefix) && colon != std::string_view::npos &&
         is_module_name(s.substr(kPrefix.size(), colon - kPrefix.size())) && is_local_name(s.substr(colon + 1));
}

void check(json::Value v, const Shape& s, std::string_view path, Issues& issues) {
  switch (s.kind) {
    case Kind::any: return;
    case Kind::string: {
      if (!v.is_string()) return wrong(v, s, path, issues);
      auto n = static_cast<double>(json::code_points(v.string()));
      if (n < s.min || n > s.max) {
        issues.push_back(std::string(path) + " must be " + std::to_string(static_cast<long long>(s.min)) + " to " +
                         std::to_string(static_cast<long long>(s.max)) + " characters (was " +
                         std::to_string(static_cast<long long>(n)) + ")");
      }
      return;
    }
    case Kind::id:
      if (!v.is_string() || !is_id(v.string())) wrong(v, s, path, issues);
      return;
    case Kind::name:
      if (!v.is_string()) return wrong(v, s, path, issues);
      if (auto refusal = name_refusal(v.string())) issues.push_back(std::string(path) + ": " + refusal->message);
      return;
    case Kind::time:
      if (!v.is_string() || !is_time(v.string())) wrong(v, s, path, issues);
      return;
    case Kind::message_id: {
      if (!v.is_string() || v.string().empty()) return wrong(v, s, path, issues);
      auto text = v.string();
      for (std::size_t i = 0; i < text.size();) {
        if (framing_or_space(next_code_point(text, i))) return wrong(v, s, path, issues);
      }
      return;
    }
    case Kind::blob_name:
      if (!v.is_string() || !is_blob_name(v.string())) wrong(v, s, path, issues);
      return;
    case Kind::media_type: {
      // Each half a letter or digit, then up to 126 more of those or `!#$&^_.+-`.
      auto alnum = [](char c) { return between(c, '0', '9') || between(c, 'a', 'z') || between(c, 'A', 'Z'); };
      auto name = [&](char c) { return alnum(c) || std::string_view("!#$&^_.+-").find(c) != std::string_view::npos; };
      auto half = [&](std::string_view h) {
        return !h.empty() && h.size() <= 127 && alnum(h[0]) && std::all_of(h.begin(), h.end(), name);
      };
      auto slash = v.is_string() ? v.string().find('/') : std::string_view::npos;
      if (slash == std::string_view::npos || !half(v.string().substr(0, slash)) || !half(v.string().substr(slash + 1)))
        wrong(v, s, path, issues);
      return;
    }
    case Kind::module_name:
      if (!v.is_string() || !is_module_name(v.string())) wrong(v, s, path, issues);
      return;
    case Kind::input_kind:
      if (!v.is_string() || !is_input_kind(v.string())) wrong(v, s, path, issues);
      return;
    case Kind::integer: {
      auto i = json::safe_integer(v);
      if (!i || static_cast<double>(*i) < s.min || static_cast<double>(*i) > s.max) {
        issues.push_back(std::string(path) + " must be " + std::string(s.what) + bounds(s) + " (was " + describe(v) +
                         ")");
      }
      return;
    }
    case Kind::number:
      if (!v.is_number() || v.number() < s.min || v.number() > s.max) wrong(v, s, path, issues);
      return;
    case Kind::boolean:
      if (!v.is_bool()) wrong(v, s, path, issues);
      return;
    case Kind::one_of:
      if (!v.is_string() || std::find(s.options.begin(), s.options.end(), v.string()) == s.options.end())
        wrong(v, s, path, issues);
      return;
    case Kind::object:
      if (!v.is_object()) return wrong(v, s, path, issues);
      return check_fields(v, s.fields, path, issues, {}, s.open);
    case Kind::record:
      if (!v.is_object()) return wrong(v, s, path, issues);
      for (auto m : v.members()) check(m.value, *s.item, join(path, m.key), issues);
      return;
    case Kind::labels: {
      if (!v.is_object()) return wrong(v, s, path, issues);
      // A starter's 16, and beside them the node's run.root.
      if (v.size() > 17)
        issues.push_back(std::string(path) + " must hold at most 17 labels (was " + std::to_string(v.size()) + ")");
      for (auto m : v.members()) {
        bool name_ok = !m.key.empty() && m.key.size() <= 64 &&
                       std::all_of(m.key.begin(), m.key.end(), [](char c) { return id_char(c) || c == '.'; });
        if (!name_ok)
          issues.push_back(join(path, m.key) +
                           " must be removed: a label name is 1 to 64 letters, "
                           "digits, \".\", \"_\" or \"-\"");
        check(m.value, *s.item, join(path, m.key), issues);
      }
      return;
    }
    case Kind::array: {
      if (!v.is_array()) return wrong(v, s, path, issues);
      if (v.size() < s.min || v.size() > s.max) wrong(v, s, path, issues);
      std::size_t i = 0;
      for (auto item : v.items()) check(item, *s.item, index_path(path, i++), issues);
      return;
    }
    case Kind::tagged: {
      if (!v.is_object()) return wrong(v, s, path, issues);
      auto tag = v.find_string(s.tag);
      auto variant =
          std::find_if(s.variants.begin(), s.variants.end(), [&](const Variant& x) { return tag && x.tag == *tag; });
      if (variant == s.variants.end()) {
        std::string what = " must be one of";
        for (std::size_t i = 0; i < s.variants.size(); ++i) {
          what += i == 0 ? " " : ", ";
          what += s.variants[i].tag;
        }
        auto t = v.find(s.tag);
        issues.push_back(join(path, s.tag) + what + " (was " + (t ? describe(*t) : "missing") + ")");
        return;
      }
      return check_fields(v, variant->shape->fields, path, issues, s.tag);
    }
    case Kind::any_of:
      for (const auto& x : s.variants) {
        if (fits(v, *x.shape)) return;
      }
      if (const auto* only = only_variant(v, s)) return check(v, *only, path, issues);
      return wrong(v, s, path, issues);
    case Kind::result: {
      if (!v.is_object()) return wrong(v, s, path, issues);
      auto ok = v.find("ok");
      if (!ok || !ok->is_bool()) {
        issues.push_back(join(path, "ok") + " must be a boolean (was " + (ok ? describe(*ok) : "missing") + ")");
        return;
      }
      const Field ok_fields[] = {{"output", s.item, true}};
      const Field failed_fields[] = {{"error", &shapes::kFailure, true}};
      return check_fields(v, ok->boolean() ? std::span<const Field>(ok_fields) : std::span<const Field>(failed_fields),
                          path, issues, "ok");
    }
  }
}

}  // namespace corbits::shape
