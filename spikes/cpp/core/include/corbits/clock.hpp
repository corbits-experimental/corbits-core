// A clock and ids for a host that has nothing better: a time of day counted
// from an epoch it was told, and ids under a prefix it drew at boot.
#pragma once

#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <utility>

#include "corbits/ports.hpp"

namespace corbits {

// An IsoTime of milliseconds since the Unix epoch.
[[nodiscard]] std::string iso_time(std::int64_t ms);
// The milliseconds since the Unix epoch an IsoTime names, a finer fraction cut
// off, or none for text that is no IsoTime.
[[nodiscard]] std::optional<std::int64_t> instant_ms(std::string_view iso);

// The time of day as ticks since `epoch_ms`, the time it was at tick 0. A
// device without a set clock tells it once it learns the time.
class TickClock final : public Clock {
 public:
  TickClock(Ticks& ticks, std::int64_t epoch_ms) : ticks_(ticks), epoch_ms_(epoch_ms) {}
  std::string now() override { return iso_time(epoch_ms_ + static_cast<std::int64_t>(ticks_.now_ms())); }

 private:
  Ticks& ticks_;
  std::int64_t epoch_ms_;
};

// `prefix-1`, `prefix-2`, ...: unique for as long as the prefix is, so the
// prefix carries a nonce the host draws at boot (its random number
// generator), never the clock, which a device without one repeats from
// one boot to the next.
class CountingIds final : public Ids {
 public:
  explicit CountingIds(std::string prefix) : prefix_(std::move(prefix)) {}
  std::string next() override { return prefix_ + "-" + std::to_string(++n_); }

 private:
  std::string prefix_;
  std::uint64_t n_ = 0;
};

}  // namespace corbits
