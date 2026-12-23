// Level 2: the fold. The state after every event of every golden log equals
// the one `states/<log>.jsonl` holds, compared as JSON values; and the pool
// a run and a child name reach the status and children views, which no golden log holds.
#include <filesystem>
#include <string>

#include "corbits/state.hpp"
#include "fixtures.hpp"
#include "harness.hpp"

namespace fs = std::filesystem;
using namespace corbits;

int main(int argc, char** argv) {
  if (argc < 2) return 2;
  fs::path root = argv[1];
  test::Suite suite("reducer");
  int logs = 0, states = 0;
  for (const auto& path : test::files_in(root / "golden", ".jsonl")) {
    ++logs;
    auto name = path.stem().string();
    auto lines = test::read_lines(path);
    auto expected = test::read_jsonl(root / "states" / path.filename());
    suite.check(lines.size() == expected.size(), name + " has a state per event");
    RunState state;
    for (std::size_t i = 0; i < lines.size() && i < expected.size(); ++i) {
      ++states;
      auto e = parse_event(lines[i]);
      if (!suite.check(e.ok(), name, "does not parse")) break;
      reduce(state, *e);
      auto got = json::Document::parse(to_json(state));
      auto want = expected[i].value().find("state");
      bool same = got.ok() && want && json::equal(got->root(), *want);
      if (!suite.check(same, name + " seq " + std::to_string(i + 1),
                       "\n  got  " + to_json(state) + "\n  want " + (want ? json::to_string(*want) : "?"))) {
        break;
      }
    }
  }
  suite.note(std::to_string(logs) + " logs, " + std::to_string(states) + " states");

  RunState pooled;
  for (
      const char* line : {
          R"({"v":1,"runId":"run-p","seq":1,"id":"e1","at":"2026-11-24T10:00:00.000Z","actor":{"executorId":"hub","lease":1},"kind":"run.started","data":{"directorRef":"triage","trigger":{"type":"manual","payload":null},"pool":"lab/gpu"}})",
          R"({"v":1,"runId":"run-p","seq":2,"id":"e2","at":"2026-11-24T10:00:01.000Z","causationId":"e1","actor":{"executorId":"main","lease":2},"kind":"child.spawned","data":{"childRunId":"run-c","directorRef":"weather","input":{"ref":"text:x"},"pool":"device"}})",
      }) {
    auto e = parse_event(std::string(line));
    if (suite.check(e.ok(), "a pooled event parses", e.ok() ? "" : e.error().issues.front())) reduce(pooled, *e);
  }
  auto pools = json::Document::parse(to_json(pooled));
  auto status_pool = pools ? pools->root().find("status")->find_string("pool") : std::nullopt;
  suite.check(status_pool == "lab/gpu", "status holds run.started's pool", to_json(pooled));
  auto child = pools ? pools->root().find("children")->find("run-c") : std::nullopt;
  suite.check(child && child->find_string("pool") == "device", "a child holds its child.spawned's pool",
              to_json(pooled));
  return suite.finish();
}
