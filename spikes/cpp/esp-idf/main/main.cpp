// NOT BUILT HERE: no ESP-IDF toolchain on the machine this spike was
// written on. One weather run on the device: the director decides, the
// in-memory model and tool answer, the memory stores hold the log, and the
// executor is pumped from app_main until the run returns. Ticks come from
// esp_timer; the epoch is fixed, since nothing here sets the clock.
#include <cinttypes>
#include <cstdio>

#include "corbits/demo/weather.hpp"
#include "esp_heap_caps.h"
#include "esp_timer.h"

namespace {

class TimerTicks final : public corbits::Ticks {
 public:
  std::uint64_t now_ms() override { return static_cast<std::uint64_t>(esp_timer_get_time() / 1000); }
};

}  // namespace

extern "C" void app_main() {
  TimerTicks ticks;
  auto free_before = heap_caps_get_free_size(MALLOC_CAP_DEFAULT);
  auto low_before = heap_caps_get_minimum_free_size(MALLOC_CAP_DEFAULT);
  auto started = esp_timer_get_time();
  auto report = corbits::demo::run_demo(ticks, 1767225600000);  // 2026-01-01T00:00:00Z
  auto took_us = esp_timer_get_time() - started;
  std::printf("run %s at head %" PRId64 " in %" PRId64 " us, every event valid: %s\n",
              std::string(corbits::to_string(report.result.status)).c_str(), report.result.head, took_us,
              report.every_event_valid ? "yes" : "no");
  std::printf("reply: %s\n", report.reply.c_str());
  std::printf("log: %zu bytes as JSON, %zu bytes held\n", report.log_bytes, report.held_bytes);
  // The low point is since boot, so before the run it is the floor to compare against.
  std::printf("heap: %u free before, %u lowest before, %u lowest since, %u free after\n",
              static_cast<unsigned>(free_before), static_cast<unsigned>(low_before),
              static_cast<unsigned>(heap_caps_get_minimum_free_size(MALLOC_CAP_DEFAULT)),
              static_cast<unsigned>(heap_caps_get_free_size(MALLOC_CAP_DEFAULT)));
}
