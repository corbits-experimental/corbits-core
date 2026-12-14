#include "memory.hpp"

#include <esp_heap_caps.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#include <lvgl.h>

#include <atomic>
#include <cstdint>
#include <cstdio>
#include <string>

namespace pip::device {
namespace {

// The body's tasks by name, and the least stack each has had left, in
// bytes; a task not running now is left out. The task that asks comes
// first: the speaker's fetch and the recording's put share the name
// pip-io.
std::string stacks() {
  char self[48];
  std::snprintf(self, sizeof self, " %s (asking) %u", pcTaskGetName(nullptr),
                static_cast<unsigned>(uxTaskGetStackHighWaterMark(nullptr)));
  std::string out = self;
  for (const char* name : {"loopTask", "pip-link", "pip-io", "pip-speaker"}) {
    TaskHandle_t task = xTaskGetHandle(name);
    if (task == nullptr) continue;
    char part[48];
    std::snprintf(part, sizeof part, " %s %u", name, static_cast<unsigned>(uxTaskGetStackHighWaterMark(task)));
    out += part;
  }
  return out;
}

// What LVGL's pool held when last sampled, and the most it was found
// holding: the pool is walked only on the loop's task, and the link's and
// the speaker's threads say what it last found there.
std::atomic<std::uint32_t> lvgl_used{0}, lvgl_most{0}, lvgl_size{0};

}  // namespace

void sample_lvgl() {
  if (!lv_is_initialized()) return;
  lv_mem_monitor_t pool{};
  lv_mem_monitor(&pool);
  auto used = static_cast<std::uint32_t>(pool.total_size - pool.free_size);
  lvgl_used = used;
  lvgl_size = static_cast<std::uint32_t>(pool.total_size);
  if (used > lvgl_most) lvgl_most = used;
}

void say_memory(std::string_view when) {
  constexpr auto kInternal = MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT;
  if (xTaskGetCurrentTaskHandle() == xTaskGetHandle("loopTask")) sample_lvgl();
  std::printf(
      "memory %.*s: internal free %u largest %u least-ever %u; psram free %u largest %u; "
      "lvgl used %u most %u of %u; stack left%s\n",
      static_cast<int>(when.size()), when.data(), heap_caps_get_free_size(kInternal),
      heap_caps_get_largest_free_block(kInternal), heap_caps_get_minimum_free_size(kInternal),
      heap_caps_get_free_size(MALLOC_CAP_SPIRAM), heap_caps_get_largest_free_block(MALLOC_CAP_SPIRAM),
      static_cast<unsigned>(lvgl_used), static_cast<unsigned>(lvgl_most), static_cast<unsigned>(lvgl_size),
      stacks().c_str());
  std::fflush(stdout);
}

}  // namespace pip::device
