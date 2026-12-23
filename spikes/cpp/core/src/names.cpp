#include "corbits/names.hpp"

#include "corbits/json.hpp"
#include "corbits/shape.hpp"

namespace corbits {
namespace {

constexpr std::string_view kReasonNames[] = {
    "empty",     "too-long",  "empty-segment",       "wildcard",
    "uppercase", "character", "wildcard-in-segment", "wildcard-not-last",
    "no-kind",   "kind",      "not-an-id",
};

constexpr std::string_view kReasonWords[] = {
    "it is empty",
    "it is over 100 characters",
    "it has an empty segment: a leading, trailing or doubled /",
    "it holds a *, which only a pattern may",
    "it holds an uppercase letter, and names are lowercase",
    "it holds a character other than a-z, 0-9, - and /",
    "a * stands alone, as the whole pattern or its last segment (P/*)",
    "only the last segment may be *",
    "it has no kind: a word is kind:value",
    "its kind is not a lowercase letter and up to 31 more of a-z, 0-9 and -",
    "its value is not an id: 1 to 128 letters, digits, _ and -",
};

// `value` without a URL's user information, since a value put where a name
// belongs may be an address with its password, and the message goes to
// logs. A word's own `@` names a pool, so a word is read so only when it is
// a URL.
std::string shown(std::string_view grammar, std::string_view value) {
  if (grammar.starts_with("word") && value.find("://") == std::string_view::npos) return std::string(value);
  std::string out;
  for (auto at = value.find('@'); at != std::string_view::npos; at = value.find('@')) {
    auto part = value.substr(0, at);
    auto slash = part.rfind('/');
    if (slash != std::string_view::npos) out += part.substr(0, slash + 1);
    out += "…@";
    value.remove_prefix(at + 1);
  }
  return out += value;
}

NameRefusal refused(std::string_view grammar, std::string_view value, NameReason reason) {
  std::string message;
  json::Writer(message).string(shown(grammar, value));
  message += " is not a ";
  message += grammar;
  message += ": ";
  message += kReasonWords[static_cast<std::size_t>(reason)];
  return {reason, std::move(message)};
}

bool name_char(char c) {
  return (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '/';
}

// Length is judged last: a name holding a character no name may is refused
// for that, and once every character is ASCII its length in characters is
// its length in bytes.
std::optional<NameReason> name_reason(std::string_view v) {
  if (v.empty()) return NameReason::empty;
  if (v.front() == '/' || v.back() == '/' || v.find("//") != std::string_view::npos) return NameReason::empty_segment;
  if (v.find('*') != std::string_view::npos) return NameReason::wildcard;
  for (char c : v) {
    if (c >= 'A' && c <= 'Z') return NameReason::uppercase;
  }
  for (char c : v) {
    if (!name_char(c)) return NameReason::character;
  }
  if (v.size() > kNameCharacters) return NameReason::too_long;
  return std::nullopt;
}

// `*`, a name, or a name and `/*`.
std::optional<NameReason> pattern_reason(std::string_view v) {
  if (v == "*") return std::nullopt;
  std::size_t start = 0;
  while (true) {
    auto slash = v.find('/', start);
    auto segment = v.substr(start, slash == std::string_view::npos ? std::string_view::npos : slash - start);
    if (segment.find('*') != std::string_view::npos) {
      if (segment != "*") return NameReason::wildcard_in_segment;
      if (slash != std::string_view::npos) return NameReason::wildcard_not_last;
      auto under = v.substr(0, start == 0 ? 0 : start - 1);
      return under.empty() ? std::optional(NameReason::empty_segment) : name_reason(under);
    }
    if (slash == std::string_view::npos) break;
    start = slash + 1;
  }
  return name_reason(v);
}

// What each kind the protocol words holds; any other kind's value is the
// caller's own, matched only whole.
enum class Holds : std::uint8_t { name, pooled, id, opaque };

Holds holds(std::string_view kind) {
  if (kind == "director") return Holds::pooled;
  if (kind == "agent" || kind == "workflow") return Holds::name;
  if (kind == "run") return Holds::id;
  return Holds::opaque;
}

std::optional<Word> split(std::string_view word) {
  auto colon = word.find(':');
  if (colon == std::string_view::npos) return std::nullopt;
  auto kind = word.substr(0, colon);
  auto rest = word.substr(colon + 1);
  auto at = rest.find('@');
  if (holds(kind) != Holds::pooled || at == std::string_view::npos) return Word{kind, rest, std::nullopt};
  return Word{kind, rest.substr(0, at), rest.substr(at + 1)};
}

bool is_kind(std::string_view k) {
  if (k.empty() || k.size() > 32 || k.front() < 'a' || k.front() > 'z') return false;
  for (char c : k) {
    if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-')) return false;
  }
  return true;
}

std::optional<NameReason> value_reason(Holds of, std::string_view value, bool pattern) {
  if (of == Holds::name || of == Holds::pooled) return pattern ? pattern_reason(value) : name_reason(value);
  if (pattern && value == "*") return std::nullopt;
  if (value.empty()) return NameReason::empty;
  if (value.find('*') != std::string_view::npos) {
    return pattern ? NameReason::wildcard_in_segment : NameReason::wildcard;
  }
  if (of == Holds::id && !shape::is_id(value)) return NameReason::not_an_id;
  return std::nullopt;
}

std::optional<NameReason> word_reason(std::string_view value, bool pattern) {
  if (pattern && value == "*") return std::nullopt;
  auto word = split(value);
  if (!word) return NameReason::no_kind;
  if (!is_kind(word->kind)) return NameReason::kind;
  if (auto r = value_reason(holds(word->kind), word->value, pattern)) return r;
  if (word->pool) return value_reason(Holds::name, *word->pool, pattern);
  return std::nullopt;
}

}  // namespace

std::string_view to_string(NameReason reason) {
  return kReasonNames[static_cast<std::size_t>(reason)];
}

bool is_name(std::string_view value) {
  return !name_reason(value);
}

bool is_pattern(std::string_view value) {
  return !pattern_reason(value);
}

std::optional<NameRefusal> name_refusal(std::string_view value) {
  if (auto r = name_reason(value)) return refused("name", value, *r);
  return std::nullopt;
}

std::optional<NameRefusal> pattern_refusal(std::string_view value) {
  if (auto r = pattern_reason(value)) return refused("pattern", value, *r);
  return std::nullopt;
}

bool match_name(std::string_view pattern, std::string_view name) {
  if (!is_name(name) || !is_pattern(pattern)) return false;
  if (pattern == "*") return true;
  if (pattern.ends_with("/*")) return name.starts_with(pattern.substr(0, pattern.size() - 1));
  return pattern == name;
}

Result<Word, NameRefusal> parse_word(std::string_view value) {
  auto reason = word_reason(value, false);
  auto word = split(value);
  if (!reason && word) return *word;
  return Err{refused("word", value, reason.value_or(NameReason::no_kind))};
}

std::optional<NameRefusal> word_pattern_refusal(std::string_view value) {
  if (auto r = word_reason(value, true)) return refused("word pattern", value, *r);
  return std::nullopt;
}

bool match_word(std::string_view pattern, std::string_view word) {
  auto parsed = parse_word(word);
  if (!parsed || word_reason(pattern, true)) return false;
  if (pattern == "*") return true;
  const auto& w = *parsed;
  auto wanted = split(pattern);
  if (!wanted || wanted->kind != w.kind) return false;
  auto of = holds(w.kind);
  if (of == Holds::opaque || of == Holds::id) return wanted->value == "*" || wanted->value == w.value;
  if (!match_name(wanted->value, w.value)) return false;
  if (!wanted->pool) return !w.pool;
  return w.pool && match_name(*wanted->pool, *w.pool);
}

}  // namespace corbits
