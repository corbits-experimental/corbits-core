// The device's demo on the desktop: one weather run on the memory stores,
// start to end, every event a legal transition, and the agent's reply.
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <new>

#include "harness.hpp"
#include "intx/demo/weather.hpp"

using namespace intx;

// The heap the run takes at its peak, counted here since a device's budget
// is its heap. Sizes are what was asked for, without the allocator's own.
namespace {
std::size_t live = 0, peak = 0, allocations = 0;
// Room for the size in front, keeping the block as aligned as new must.
constexpr std::size_t kHeader = __STDCPP_DEFAULT_NEW_ALIGNMENT__;
}  // namespace

void* operator new(std::size_t n) {
  auto bytes = (n + kHeader + kHeader - 1) / kHeader * kHeader;
  auto* p = static_cast<std::size_t*>(std::aligned_alloc(kHeader, bytes));
  if (p == nullptr) std::abort();
  *p = n;
  live += n;
  ++allocations;
  if (live > peak) peak = live;
  return reinterpret_cast<char*>(p) + kHeader;
}
void operator delete(void* p) noexcept {
  if (p == nullptr) return;
  auto* base = reinterpret_cast<std::size_t*>(static_cast<char*>(p) - kHeader);
  live -= *base;
  std::free(base);
}
void operator delete(void* p, std::size_t) noexcept {
  operator delete(p);
}

namespace {
class SteadyTicks final : public Ticks {
 public:
  std::uint64_t now_ms() override {
    auto since = std::chrono::steady_clock::now() - start_;
    return static_cast<std::uint64_t>(std::chrono::duration_cast<std::chrono::milliseconds>(since).count());
  }

 private:
  std::chrono::steady_clock::time_point start_ = std::chrono::steady_clock::now();
};
}  // namespace

int main() {
  test::Suite suite("demo");
  SteadyTicks ticks;
  auto live_before = live;
  peak = live;
  allocations = 0;
  auto report = demo::run_demo(ticks, 1767225600000);  // 2026-01-01T00:00:00Z
  auto run_peak = peak - live_before;
  auto run_allocations = allocations;
  suite.check(report.result.status == RunOutcome::done, "the run is done", to_string(report.result.status));
  suite.check(report.every_event_valid, "every event is a legal transition");
  suite.check(report.reply == demo::kReply, "the agent replies", report.reply);
  std::printf("  %lld events, %zu bytes as JSON, %zu bytes held (%zu per event)\n",
              static_cast<long long>(report.events), report.log_bytes, report.held_bytes,
              report.events > 0 ? report.held_bytes / static_cast<std::size_t>(report.events) : 0);
  std::printf("  heap: %zu bytes at the peak, %zu allocations\n", run_peak, run_allocations);
  return suite.finish();
}
