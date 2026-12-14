// The emulator's sound: SDL's default output and input devices, which SDL
// converts to and from whatever the laptop's take. Under SDL's dummy
// driver the output still pulls in real time.
#include "sound.hpp"

#include <SDL.h>

#include <cstdio>

namespace pip::sound {
namespace {

struct Device {
  SDL_AudioDeviceID id = 0;
  Pull pull = nullptr;
  Push push = nullptr;
  void* self = nullptr;
};

Device* device_of(std::uintptr_t handle) { return reinterpret_cast<Device*>(handle); }

void pulled(void* userdata, Uint8* stream, int len) {
  auto& d = *static_cast<Device*>(userdata);
  d.pull(d.self, reinterpret_cast<std::int16_t*>(stream), static_cast<std::size_t>(len) / sizeof(std::int16_t));
}

void pushed(void* userdata, Uint8* stream, int len) {
  auto& d = *static_cast<Device*>(userdata);
  d.push(d.self, reinterpret_cast<const std::int16_t*>(stream), static_cast<std::size_t>(len) / sizeof(std::int16_t));
}

std::uintptr_t open_device(Device* d, bool capture, SDL_AudioCallback callback) {
  if (SDL_InitSubSystem(SDL_INIT_AUDIO) != 0) {
    std::fprintf(stderr, "no audio: %s\n", SDL_GetError());
    delete d;
    return 0;
  }
  SDL_AudioSpec want{};
  want.freq = static_cast<int>(kRate);
  want.format = AUDIO_S16SYS;
  want.channels = 1;
  want.samples = 512;
  want.callback = callback;
  want.userdata = d;
  // Asked for exactly this, so SDL converts to whatever the device takes.
  d->id = SDL_OpenAudioDevice(nullptr, capture ? 1 : 0, &want, nullptr, 0);
  if (d->id == 0) {
    if (!capture) std::fprintf(stderr, "no audio device: %s\n", SDL_GetError());
    delete d;
    return 0;
  }
  SDL_PauseAudioDevice(d->id, 0);
  return reinterpret_cast<std::uintptr_t>(d);
}

void close_device(std::uintptr_t& handle) {
  if (handle == 0) return;
  auto* d = device_of(handle);
  SDL_CloseAudioDevice(d->id);
  delete d;
  handle = 0;
}

}  // namespace

Output::~Output() { close(); }

bool Output::open(Pull pull, void* self) {
  if (handle_ == 0) handle_ = open_device(new Device{0, pull, nullptr, self}, false, &pulled);
  return handle_ != 0;
}

void Output::close() { close_device(handle_); }

void Output::lock() {
  if (handle_ != 0) SDL_LockAudioDevice(device_of(handle_)->id);
}

void Output::unlock() {
  if (handle_ != 0) SDL_UnlockAudioDevice(device_of(handle_)->id);
}

std::string_view Output::name() const {
  const char* driver = SDL_GetCurrentAudioDriver();
  return driver ? driver : "no";
}

Input::~Input() { close(); }

bool Input::open(Push push, void* self) {
  if (handle_ == 0) handle_ = open_device(new Device{0, nullptr, push, self}, true, &pushed);
  return handle_ != 0;
}

void Input::close() { close_device(handle_); }

void mark(std::string_view) {}

}  // namespace pip::sound
