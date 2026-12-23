// Level 4: the executor against every scenario. The testee's world plays
// it, and what happened there is compared with what the scenario expects,
// as packages/protocol/src/conformance/scenario-rows.ts compares it: here
// too, so that the sanitizers watch the executor do it.
#include <filesystem>
#include <string>

#include "corbits/testee/match.hpp"
#include "corbits/testee/world.hpp"
#include "fixtures.hpp"
#include "harness.hpp"

namespace fs = std::filesystem;
using namespace corbits;
using testee::Matching;

namespace {

json::Shared parse(std::string text) {
  return *json::parse_shared(std::move(text), testee::kRowDepth);
}

// Every way what happened strays from the scenario.
std::string misses(const fs::path& path) {
  auto scenario = parse(test::read_file(path));
  auto shown = testee::observe(scenario);
  if (!shown) return "\n  threw: " + shown.error();
  auto answer = parse(*shown);
  std::string out;
  for (auto p : answer.value().find("problems")->items()) out += "\n  " + std::string(p.string());

  auto compare = [&](std::string_view part, json::Value want, Matching matching) {
    auto miss = testee::mismatch(want, *answer.value().find(part), matching, std::string(part));
    if (miss) out += "\n  " + *miss;
  };
  std::string results;
  json::Writer r(results);
  r.begin_array();
  for (auto step : scenario.value().find("steps")->items()) {
    if (step.find("run")) r.value(*step.find("result"));
  }
  r.end_array();
  compare("results", parse(results).value(), Matching::exact);
  auto expect = *scenario.value().find("expect");
  for (std::string_view part : {"log", "releases", "inbox", "order"}) {
    if (auto want = expect.find(part)) compare(part, *want, Matching::exact);
  }
  // The calls are a set, each compared exactly on the fields it names.
  if (auto want = expect.find("calls")) {
    std::string calls;
    json::Writer w(calls);
    w.begin_object().key("$set").begin_array();
    for (auto call : want->items()) {
      w.begin_object();
      for (auto m : call.members()) w.key(m.key).begin_object().key("$exact").value(m.value).end_object();
      w.end_object();
    }
    w.end_array().end_object();
    compare("calls", parse(calls).value(), Matching::subset);
  }
  return out;
}

}  // namespace

int main(int argc, char** argv) {
  if (argc < 2) return 2;
  fs::path root = argv[1];
  std::string only = argc > 2 ? argv[2] : "";
  test::Suite suite("scenarios");
  for (const auto& path : test::files_in(root / "scenarios", ".json")) {
    if (!only.empty() && path.stem() != only) continue;
    auto detail = misses(path);
    suite.check(detail.empty(), path.stem().string(), detail);
  }
  return suite.finish();
}
