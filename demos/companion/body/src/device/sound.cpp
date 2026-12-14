// A device's sound: M5Unified's speaker and microphone, fed and drained by
// a task each. The speaker is handed blocks of 512 samples (32 ms) from
// three buffers in turn, the next only once fewer than two wait in its
// queue, so a buffer is never refilled while it plays; the microphone
// fills three in turn the same way. On a Core2 the speaker is an I2S
// amplifier; on a Basic, the ESP32's DAC, which M5Unified drives through
// the same I2S port; a Basic has no microphone (BODY_MIC).
//
// The Core2 has one I2S port for both: its speaker amplifier and its PDM
// microphone take turns. Opening the input ends the speaker and starts the
// microphone; closing it does the reverse, so the body neither plays nor
// hears while the other runs, and each change reinstalls the I2S driver.
#include <M5Unified.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include <freertos/task.h>

#include <algorithm>
#include <array>
#include <atomic>

#include "device/memory.hpp"
#include "sound.hpp"

namespace pip::sound {
namespace {

constexpr std::size_t kBlock = 512;
// The speaker's virtual channel for Pip's voice.
constexpr int kChannel = 0;

// Whose the I2S port is: the speaker's, unless the microphone holds it.
SemaphoreHandle_t i2s_owner() {
  static SemaphoreHandle_t lock = xSemaphoreCreateMutex();
  return lock;
}
std::atomic<bool> hearing{false};

struct Feed {
  Pull pull = nullptr;
  void* self = nullptr;
  SemaphoreHandle_t lock = xSemaphoreCreateMutex();
  std::atomic<bool> running{true};
  TaskHandle_t task = nullptr;
  SemaphoreHandle_t done = xSemaphoreCreateBinary();
  std::array<std::array<std::int16_t, kBlock>, 3> blocks{};
};

void feed(void* arg) {
  auto& f = *static_cast<Feed*>(arg);
  std::size_t next = 0;
  while (f.running) {
    xSemaphoreTake(i2s_owner(), portMAX_DELAY);
    bool room = !hearing && M5.Speaker.isRunning() && M5.Speaker.isPlaying(kChannel) < 2;
    if (room) {
      auto& block = f.blocks[next];
      xSemaphoreTake(f.lock, portMAX_DELAY);
      f.pull(f.self, block.data(), block.size());
      xSemaphoreGive(f.lock);
      // Silence is not queued: the amplifier idles rather than play zeros.
      bool silent = std::all_of(block.begin(), block.end(), [](std::int16_t s) { return s == 0; });
      if (!silent) {
        M5.Speaker.playRaw(block.data(), block.size(), kRate, false, 1, kChannel, false);
        next = (next + 1) % f.blocks.size();
      }
      room = !silent;
    }
    xSemaphoreGive(i2s_owner());
    vTaskDelay(pdMS_TO_TICKS(room ? 2 : 8));
  }
  xSemaphoreGive(f.done);
  vTaskDelete(nullptr);
}

struct Drain {
  Push push = nullptr;
  void* self = nullptr;
  std::atomic<bool> running{true};
  TaskHandle_t task = nullptr;
  SemaphoreHandle_t done = xSemaphoreCreateBinary();
  std::array<std::array<std::int16_t, kBlock>, 3> blocks{};
};

void drain(void* arg) {
  auto& d = *static_cast<Drain*>(arg);
  std::size_t asked = 0;
  while (d.running) {
    // Waits while two blocks are queued: once it returns, the block asked
    // for two before this one is full.
    if (!M5.Mic.record(d.blocks[asked % 3].data(), kBlock, kRate)) break;
    if (++asked >= 3) d.push(d.self, d.blocks[(asked - 3) % 3].data(), kBlock);
  }
  while (M5.Mic.isRecording() != 0) vTaskDelay(1);
  for (std::size_t i = asked >= 2 ? asked - 2 : 0; i < asked; ++i) d.push(d.self, d.blocks[i % 3].data(), kBlock);
  xSemaphoreGive(d.done);
  vTaskDelete(nullptr);
}

// The I2S port back to the speaker, from the microphone.
void to_speaker() {
  xSemaphoreTake(i2s_owner(), portMAX_DELAY);
  M5.Mic.end();
  hearing = false;
  M5.Speaker.begin();
  xSemaphoreGive(i2s_owner());
}

template <typename T>
T* of(std::uintptr_t handle) {
  return reinterpret_cast<T*>(handle);
}

}  // namespace

Output::~Output() { close(); }

bool Output::open(Pull pull, void* self) {
  if (handle_ != 0) return true;
  if (!M5.Speaker.isEnabled()) return false;
  if (!hearing && !M5.Speaker.isRunning()) M5.Speaker.begin();
  auto* f = new Feed;
  f->pull = pull;
  f->self = self;
  // Above the loop's priority, so a busy frame does not starve the speaker.
  xTaskCreatePinnedToCore(feed, "pip-speaker", 4096, f, 3, &f->task, 1);
  handle_ = reinterpret_cast<std::uintptr_t>(f);
  return true;
}

void Output::close() {
  if (handle_ == 0) return;
  auto* f = of<Feed>(handle_);
  f->running = false;
  xSemaphoreTake(f->done, portMAX_DELAY);
  M5.Speaker.stop(kChannel);
  vSemaphoreDelete(f->lock);
  vSemaphoreDelete(f->done);
  delete f;
  handle_ = 0;
}

void Output::lock() {
  if (handle_ != 0) xSemaphoreTake(of<Feed>(handle_)->lock, portMAX_DELAY);
}

void Output::unlock() {
  if (handle_ != 0) xSemaphoreGive(of<Feed>(handle_)->lock);
}

std::string_view Output::name() const { return "M5Unified speaker"; }

Input::~Input() { close(); }

bool Input::open(Push push, void* self) {
  if (handle_ != 0) return true;
  xSemaphoreTake(i2s_owner(), portMAX_DELAY);
  hearing = true;
  M5.Speaker.end();
  bool began = M5.Mic.begin();
  xSemaphoreGive(i2s_owner());
  auto* d = new Drain;
  d->push = push;
  d->self = self;
  if (began && xTaskCreatePinnedToCore(drain, "pip-mic", 6144, d, 3, &d->task, 1) == pdPASS) {
    handle_ = reinterpret_cast<std::uintptr_t>(d);
    return true;
  }
  vSemaphoreDelete(d->done);
  delete d;
  to_speaker();
  return false;
}

void Input::close() {
  if (handle_ == 0) return;
  auto* d = of<Drain>(handle_);
  d->running = false;
  xSemaphoreTake(d->done, portMAX_DELAY);
  vSemaphoreDelete(d->done);
  delete d;
  handle_ = 0;
  to_speaker();
}

void mark(std::string_view when) { device::say_memory(when); }

}  // namespace pip::sound
