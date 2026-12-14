// The one place a body's sound differs between the emulator and a device:
// SDL's audio devices there (emulator/sound.cpp), M5Unified's speaker and
// microphone here (core2/sound.cpp). Both are 16 kHz mono 16-bit, pulled
// and pushed on a thread the output or input owns, so voice.cpp, which
// reads the lines, decodes them and records the person, is the same on both.
#pragma once

#include <cstddef>
#include <cstdint>
#include <string_view>

namespace pip::sound {

inline constexpr std::uint32_t kRate = 16000;

// Fills `out` with `n` samples, silence where it has none.
using Pull = void (*)(void* self, std::int16_t* out, std::size_t n);
// Takes `n` samples just recorded.
using Push = void (*)(void* self, const std::int16_t* in, std::size_t n);

class Output {
 public:
  Output() = default;
  ~Output();
  Output(const Output&) = delete;
  Output& operator=(const Output&) = delete;
  // Starts pulling from `pull`; false when there is nothing to play through.
  bool open(Pull pull, void* self);
  void close();
  [[nodiscard]] bool opened() const { return handle_ != 0; }
  // Held, `pull` is not running and will not start.
  void lock();
  void unlock();
  // What plays the sound, to say in the log.
  [[nodiscard]] std::string_view name() const;

 private:
  std::uintptr_t handle_ = 0;
};

class Input {
 public:
  Input() = default;
  ~Input();
  Input(const Input&) = delete;
  Input& operator=(const Input&) = delete;
  // Starts pushing to `push`; false when there is no microphone.
  bool open(Push push, void* self);
  // Stops; once it returns `push` is not called again.
  void close();
  [[nodiscard]] bool opened() const { return handle_ != 0; }

 private:
  std::uintptr_t handle_ = 0;
};

// The memory a body has left, said in its log at a moment worth measuring
// (`when`); only a device says it.
void mark(std::string_view when);

}  // namespace pip::sound
