// Level 3: validateTransition. Every refused row is refused by its rule
// with its code, every accepted one accepted into the state it answers, and
// every event of every golden log accepted.
#include <filesystem>
#include <string>

#include "corbits/transition.hpp"
#include "fixtures.hpp"
#include "harness.hpp"

namespace fs = std::filesystem;
using namespace corbits;

namespace {

struct Applied {
  RunState state;
  std::optional<Failure> refusal;  // of the last event
  std::string problem;             // an earlier event refused, or not parsed
};

// The first `length` events of the golden log, then the row's events.
Applied apply(const fs::path& root, const json::Shared& vec, json::Value v) {
  Applied out;
  if (auto log = v.find_string("log")) {
    auto lines = test::read_lines(root / "golden" / (std::string(*log) + ".jsonl"));
    auto length = json::safe_integer(*v.find("length")).value_or(0);
    for (std::int64_t i = 0; i < length; ++i) reduce(out.state, *parse_event(lines[static_cast<std::size_t>(i)]));
  }
  auto events = *v.find("events");
  std::uint32_t n = 0, last = events.size() - 1;
  for (auto ev : events.items()) {
    auto e = parse_event(vec.at(ev));
    if (!e) {
      out.problem = "event " + std::to_string(n) + " does not parse: " + e.error().issues.front();
      return out;
    }
    auto refusal = validate_transition(out.state, *e);
    if (n == last) {
      out.refusal = refusal;
    } else if (refusal) {
      out.problem = "event " + std::to_string(n) + " refused: " + refusal->message;
      return out;
    }
    reduce(out.state, *e);
    ++n;
  }
  return out;
}

}  // namespace

int main(int argc, char** argv) {
  if (argc < 2) return 2;
  fs::path root = argv[1];
  test::Suite suite("transition");

  auto judge = [&](const json::Shared& row, json::Value given) {
    auto out = apply(root, row, given);
    if (!out.problem.empty()) return out.problem;
    if (out.refusal) return test::refused(out.refusal->code.value_or(""));
    return to_json(out.state);
  };
  int refused = test::run_vectors(suite, root / "transitions/refused.jsonl", judge);
  int accepted = test::run_vectors(suite, root / "transitions/accepted.jsonl", judge);

  for (const auto& row : test::read_jsonl(root / "transitions/refused.jsonl")) {
    auto v = row.value();
    auto name = std::string(*v.find_string("name"));
    auto out = apply(root, row, *v.find("given"));
    // A row names the rules it shows as `transition.<id>`.
    bool named = false;
    for (auto rule : v.find("rules")->items()) {
      named = named || (out.refusal && rule.string() == "transition." + out.refusal->rule.value_or(""));
    }
    suite.check(named, name + " names its rule", out.refusal ? out.refusal->rule.value_or("") : "accepted");
  }

  int golden = 0;
  for (const auto& path : test::files_in(root / "golden", ".jsonl")) {
    RunState state;
    for (const auto& line : test::read_lines(path)) {
      ++golden;
      auto e = parse_event(line);
      auto refusal = validate_transition(state, *e);
      suite.check(!refusal, path.stem().string(), refusal ? refusal->message : "");
      reduce(state, *e);
    }
  }
  suite.note(std::to_string(refused) + " refused, " + std::to_string(accepted) + " accepted, " +
             std::to_string(golden) + " golden events");
  return suite.finish();
}
