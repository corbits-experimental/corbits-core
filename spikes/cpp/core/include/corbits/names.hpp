// Names, patterns and access words: what a person
// types to call something, what grants cover, and the words an access
// request holds. Pinned by conformance/names/*.jsonl.
#pragma once

#include <cstdint>
#include <optional>
#include <string>
#include <string_view>

#include "corbits/result.hpp"

namespace corbits {

inline constexpr std::size_t kNameCharacters = 100;

enum class NameReason : std::uint8_t {
  empty,
  too_long,
  empty_segment,
  wildcard,
  uppercase,
  character,
  wildcard_in_segment,
  wildcard_not_last,
  no_kind,
  kind,
  not_an_id,
};

// The reason as the vectors spell it (`too-long`).
[[nodiscard]] std::string_view to_string(NameReason reason);

struct NameRefusal {
  NameReason reason;
  std::string message;  // `"coder*" is not a pattern: ...`
};

[[nodiscard]] bool is_name(std::string_view value);
[[nodiscard]] bool is_pattern(std::string_view value);
[[nodiscard]] std::optional<NameRefusal> name_refusal(std::string_view value);
[[nodiscard]] std::optional<NameRefusal> pattern_refusal(std::string_view value);
// Whether `pattern` covers `name`; a refused one covers, and is covered by,
// nothing.
[[nodiscard]] bool match_name(std::string_view pattern, std::string_view name);

// An access word, kind:value, a director's with the pool after @. Views
// into the word read.
struct Word {
  std::string_view kind;
  std::string_view value;
  std::optional<std::string_view> pool;
};

[[nodiscard]] Result<Word, NameRefusal> parse_word(std::string_view value);
[[nodiscard]] std::optional<NameRefusal> word_pattern_refusal(std::string_view value);
[[nodiscard]] bool match_word(std::string_view pattern, std::string_view word);

}  // namespace corbits
