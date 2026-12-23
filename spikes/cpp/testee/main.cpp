// The rows' stdio contract: one JSON request a line, one answer a line.
// `testee rows` answers the pure subjects, `testee executor` the scenarios;
// `testee conversations` offers no port to be asked about.
#include <iostream>
#include <string>

#include "corbits/event.hpp"
#include "corbits/testee/subjects.hpp"
#include "corbits/testee/world.hpp"

using namespace corbits;

namespace {

constexpr std::string_view kScenario = "executor.scenario";

std::string answer(std::string_view mode, const json::Shared& request) {
  auto v = request.value();
  auto op = v.find_string("op").value_or("");
  std::string out;
  json::Writer w(out);
  w.begin_object();
  if (auto id = v.find("id")) w.key("id").value(*id);
  auto unsupported = [&](std::string_view why) { w.key("unsupported").string(why); };
  if (op == "hello") {
    w.key("ok").begin_object().key("format").integer(kFormat).key("implementation").string("cpp-spike");
    if (mode == "conversations") {
      // Its memory stores are asked in process, by this spike's own tests.
      w.key("ports").begin_array().end_array().key("offers").begin_array().end_array();
    }
    w.key("subjects").begin_array();
    if (mode == "rows") {
      for (auto subject : testee::subjects()) w.string(subject);
    } else if (mode == "executor") {
      w.string(kScenario);
    }
    w.end_array().end_object();
  } else if (op == "call") {
    auto subject = v.find_string("subject").value_or("");
    auto given = v.find("given");
    auto at = given ? request.at(*given) : request;
    std::optional<testee::Shown> shown;
    if (mode == "rows") shown = testee::ask(subject, at);
    if (mode == "executor" && subject == kScenario) shown = testee::observe(at);
    if (!shown) {
      unsupported("this spike answers no " + std::string(subject));
    } else if (*shown) {
      w.key("answer").raw(shown->value());
    } else {
      w.key("answer").begin_object().key("thrown").string(shown->error()).end_object();
    }
  } else {
    unsupported("this spike answers no " + std::string(op));
  }
  w.end_object();
  return out;
}

}  // namespace

int main(int argc, char** argv) {
  std::string_view mode = argc > 1 ? argv[1] : "";
  if (mode != "rows" && mode != "executor" && mode != "conversations") {
    std::cerr << "usage: testee rows|executor|conversations\n";
    return 2;
  }
  for (std::string line; std::getline(std::cin, line);) {
    if (line.empty()) continue;
    auto request = json::parse_shared(std::move(line), testee::kRowDepth);
    if (!request) {
      std::cerr << "a request that is not JSON: " << request.error() << "\n";
      return 1;
    }
    std::cout << answer(mode, *request) << std::endl;
  }
  return 0;
}
