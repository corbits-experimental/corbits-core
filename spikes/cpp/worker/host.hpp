// The time as a hosted C++ library tells it: what a desktop worker or a
// device with one gives the core, whose own headers read no clock.
#pragma once

#include <chrono>
#include <cstdint>

#include "corbits/ports.hpp"

namespace corbits::host {

// Milliseconds since it was made.
class SteadyTicks final : public Ticks {
 public:
  std::uint64_t now_ms() override {
    auto since = std::chrono::steady_clock::now() - start_;
    return static_cast<std::uint64_t>(std::chrono::duration_cast<std::chrono::milliseconds>(since).count());
  }

 private:
  std::chrono::steady_clock::time_point start_ = std::chrono::steady_clock::now();
};

// The time of day, in milliseconds since the Unix epoch.
inline std::int64_t wall_ms() {
  auto now = std::chrono::system_clock::now().time_since_epoch();
  return std::chrono::duration_cast<std::chrono::milliseconds>(now).count();
}

}  // namespace corbits::host
