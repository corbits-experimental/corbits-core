// Level 1: the event format. Every golden log parses and writes back as it
// was; every parse vector is accepted or refused as its file says.
#include <filesystem>
#include <string>

#include "fixtures.hpp"
#include "harness.hpp"
#include "intx/event.hpp"

namespace fs = std::filesystem;
using namespace intx;

namespace {

std::string_view refusal_name(Refusal r) {
  switch (r) {
    case Refusal::format: return "unsupported-format";
    case Refusal::kind: return "unknown-kind";
    case Refusal::shape: return "shape";
  }
  return "?";
}

std::string joined(const Issues& issues) {
  std::string out;
  for (const auto& i : issues) out += (out.empty() ? "" : "; ") + i;
  return out;
}

}  // namespace

int main(int argc, char** argv) {
  if (argc < 2) return 2;
  fs::path root = argv[1];
  test::Suite suite("format");

  int logs = 0, events = 0;
  for (const auto& path : test::files_in(root / "golden", ".jsonl")) {
    ++logs;
    for (const auto& line : test::read_lines(path)) {
      ++events;
      auto e = parse_event(line);
      auto name = path.stem().string();
      if (!suite.check(e.ok(), name, e.ok() ? "" : joined(e.error().issues))) continue;
      suite.check(to_json(*e) == line, name + " writes back unchanged", to_json(*e));
    }
  }
  suite.note(std::to_string(logs) + " golden logs, " + std::to_string(events) + " events");

  auto parsed = [&](const json::Shared& row, json::Value given) {
    auto e = parse_event(row.at(given));
    return e.ok() ? std::string(test::kAccepted) : test::refused(refusal_name(e.error().refusal));
  };
  int valid = test::run_vectors(suite, root / "parse/valid.jsonl", parsed);
  int refused = test::run_vectors(suite, root / "parse/refused.jsonl", parsed);
  suite.note(std::to_string(valid) + " valid vectors, " + std::to_string(refused) + " refused vectors");
  return suite.finish();
}
