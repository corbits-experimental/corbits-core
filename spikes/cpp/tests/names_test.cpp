// Names, patterns and access words: every vector of conformance/names is
// taken, refused for its reason, or matched as its file says.
#include <filesystem>
#include <optional>
#include <string>

#include "corbits/names.hpp"
#include "fixtures.hpp"
#include "harness.hpp"

namespace fs = std::filesystem;
using namespace corbits;

namespace {

std::string answer(const std::optional<NameRefusal>& refusal) {
  return refusal ? test::refused(to_string(refusal->reason)) : std::string(test::kAccepted);
}

std::string word_json(const Word& w) {
  std::string out;
  json::Writer writer(out);
  writer.begin_object().key("kind").string(w.kind).key("value").string(w.value);
  if (w.pool) writer.key("pool").string(*w.pool);
  writer.end_object();
  return out;
}

}  // namespace

int main(int argc, char** argv) {
  if (argc < 2) return 2;
  fs::path root = argv[1];
  test::Suite suite("names");

  auto named = [](const json::Shared&, json::Value given) {
    auto grammar = *given.find_string("grammar");
    auto value = *given.find_string("value");
    if (grammar == "name") return answer(name_refusal(value));
    if (grammar == "pattern") return answer(pattern_refusal(value));
    return answer(word_pattern_refusal(value));
  };
  int valid = test::run_vectors(suite, root / "names/valid.jsonl", named);
  int refused = test::run_vectors(suite, root / "names/refused.jsonl", named);
  int words = test::run_vectors(suite, root / "names/words.jsonl", [](const json::Shared&, json::Value given) {
    auto parsed = parse_word(given.string());
    if (parsed) return word_json(*parsed);
    return answer(std::move(parsed).error());
  });
  int matches = test::run_vectors(suite, root / "names/matches.jsonl", [](const json::Shared&, json::Value given) {
    auto pattern = *given.find_string("pattern");
    auto value = *given.find_string("value");
    bool got = *given.find_string("grammar") == "name" ? match_name(pattern, value) : match_word(pattern, value);
    return std::string(got ? "true" : "false");
  });
  suite.note(std::to_string(valid) + " valid, " + std::to_string(refused) + " refused, " + std::to_string(words) +
             " words, " + std::to_string(matches) + " matches");
  return suite.finish();
}
