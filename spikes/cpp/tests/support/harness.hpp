// A tiny test harness: named checks, a count of what failed, an exit code
// ctest reads. Desktop only, so it may print.
#pragma once

#include <cstdio>
#include <string>
#include <string_view>

namespace corbits::test {

class Suite {
 public:
  explicit Suite(std::string_view name) : name_(name) {}

  // Records one check; prints it when it failed.
  bool check(bool ok, std::string_view what, std::string_view detail = {}) {
    ++checks_;
    if (!ok) {
      ++failures_;
      std::printf("FAIL %.*s: %.*s\n", static_cast<int>(what.size()), what.data(), static_cast<int>(detail.size()),
                  detail.data());
    }
    return ok;
  }

  void note(std::string_view line) { std::printf("  %.*s\n", static_cast<int>(line.size()), line.data()); }

  // Prints the tally and gives main its exit code.
  int finish() const {
    std::printf("%s: %d of %d checks passed\n", name_.c_str(), checks_ - failures_, checks_);
    return failures_ == 0 ? 0 : 1;
  }

  [[nodiscard]] int failures() const { return failures_; }

 private:
  std::string name_;
  int checks_ = 0;
  int failures_ = 0;
};

}  // namespace corbits::test
