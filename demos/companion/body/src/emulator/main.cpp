// Pip's body on the emulator: M5GFX's SDL panel stands in for the device's
// display, touch and buttons, LVGL draws on it, and the body works for the
// mind as a Core worker of its own pool.
//
//   BODY_EXECUTOR_TOKEN=... BODY_PRINCIPAL_TOKEN=... \
//     .pio/build/emulator_core2/program --hub http://127.0.0.1:PORT [--run pip]
//                                       [--screenshot PATH --after MS] [--audio-out DIR]
//
// The tokens come in the environment, not on the command line, where any
// process could read them. Lines on stdin drive it as the person would:
// `wake`, `shake`, `press a|b|c`, `tap X Y`, `listen PATH` (the person
// says what the WAV file at PATH holds, as if they held the talk key), and
// `shot PATH` writes a PNG of the display and answers `shot PATH`. With
// --audio-out it writes each line it plays to DIR as a WAV file. Without
// the tokens, or with a hub the transport rule refuses, it exits 2 before
// it opens a window. A frame that came late prints `stall MS`.
#include <M5GFX.h>
#include <lvgl.h>

#include <array>
#include <charconv>
#include <cstdio>
#include <cstdlib>
#include <iostream>
#include <mutex>
#include <optional>
#include <random>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

#include "ears.hpp"
#include "link.hpp"
#include "screen.hpp"
#include "ui.hpp"
#include "voice.hpp"

namespace {

using pip::screen::kHeight;
using pip::screen::kWidth;

// A frame later than this is a stall, said in the log.
constexpr std::uint32_t kStallMs = 100;

// Emulated GPIOs for the keys that stand in for the IMU and the power
// button: M5GFX maps the arrow keys to the buttons' pins already.
constexpr std::uint8_t kPinA = 39, kPinB = 38, kPinC = 37, kPinWake = 40, kPinShake = 41, kPinTalk = 42;

M5GFX gfx;

struct Options {
  std::string hub;
  std::string run = "pip";
  std::optional<std::string> screenshot;
  std::uint32_t after_ms = 0;
  std::optional<std::string> audio_out;
};

Options options;
std::shared_ptr<corbits::http::Connections> connections;
const char* executor_token = nullptr;
const char* principal_token = nullptr;

// 64 random bits in hex, drawn once a process: what makes its ids its own.
std::string boot_nonce() {
  std::random_device random;
  auto n = (static_cast<std::uint64_t>(random()) << 32) | random();
  std::array<char, 16> hex{};
  auto [end, ec] = std::to_chars(hex.data(), hex.data() + hex.size(), n, 16);
  return {hex.data(), end};
}

// What stdin says, queued for the UI thread.
std::mutex lines_lock;
std::vector<std::string> lines;

// A tap the person makes from stdin, held down for a few frames so LVGL
// sees the press and the release.
struct Tap {
  int x = 0, y = 0, frames = 0;
};
Tap tap;

void read_touch(lv_indev_drv_t*, lv_indev_data_t* data) {
  if (tap.frames > 0) {
    --tap.frames;
    data->point = {static_cast<lv_coord_t>(tap.x), static_cast<lv_coord_t>(tap.y)};
    data->state = tap.frames > 1 ? LV_INDEV_STATE_PRESSED : LV_INDEV_STATE_RELEASED;
    return;
  }
  pip::screen::read_touch(gfx, data);
}

bool shoot(const std::string& path) {
  std::size_t length = 0;
  void* png = gfx.createPng(&length, 0, 0, kWidth, kHeight);
  std::FILE* file = png ? std::fopen(path.c_str(), "wb") : nullptr;
  bool written = file && std::fwrite(png, 1, length, file) == length;
  if (file) std::fclose(file);
  std::free(png);
  return written;
}

// The pins read low while their key is down; a press counts on the way down.
struct Edge {
  std::uint8_t pin;
  bool down = false;
  bool pressed() {
    bool now = !lgfx::gpio_in(pin);
    bool fell = now && !down;
    down = now;
    return fell;
  }
};

pip::Ears ears;
// Says a file's sound as it plays.
std::thread saying;
// What the file says, while it is said: the body listens until it ends.
std::shared_ptr<pip::Utterance> heard;

// A WAV file said as if the talk key were held while it played.
void say_file(const std::string& path, pip::Ui& ui, pip::Speaker& speaker, pip::Link& link) {
  if (!BODY_MIC) {
    pip::Ears::refuse(ui, speaker);
    return;
  }
  speaker.hush(true);
  ui.spoken();
  if (saying.joinable()) saying.join();
  auto said = std::make_shared<pip::Utterance>();
  if (!pip::Recorder::say_file(path, said, saying)) {
    speaker.hush(false);
    std::printf("listen-failed %s is not 16 kHz mono 16-bit PCM WAV\n", path.c_str());
    std::fflush(stdout);
    return;
  }
  ui.local("listening");
  heard = said;
  link.hear(said);
}

void handle(const std::string& line, pip::Ui& ui, pip::Speaker& speaker, pip::Link& link) {
  std::istringstream in(line);
  std::string word;
  in >> word;
  if (word == "wake") {
    // As a device picked up: the look and ding at once, the mind now and
    // then (pip::Link::wake).
    speaker.chime(pip::Moment::woken);
    ui.local("waking");
    link.wake();
  } else if (word == "shake") {
    ui.local("alarmed");
    link.shake();
  } else if (word == "press") {
    std::string button;
    in >> button;
    if (!button.empty()) ui.press(button[0]);
  } else if (word == "tap" && BODY_TOUCH) {
    in >> tap.x >> tap.y;
    tap.frames = 4;
  } else if (word == "listen") {
    std::string path;
    in >> path;
    say_file(path, ui, speaker, link);
  } else if (word == "shot") {
    std::string path;
    in >> path;
    std::printf("%s %s\n", shoot(path) ? "shot" : "shot-failed", path.c_str());
    std::fflush(stdout);
  }
}

int body(bool* running) {
  gfx.init();
  if (auto* panel = static_cast<lgfx::Panel_sdl*>(gfx.getPanel())) panel->setWindowTitle("Pip: " BODY_NAME);
  pip::screen::start(gfx);
  if (BODY_TOUCH) pip::screen::touch_by(read_touch);

  pip::Speaker speaker(BODY_NAME, options.audio_out);
  speaker.chime(pip::Moment::powered_on);
  pip::Link* link_at = nullptr;
  pip::Ui* ui_at = nullptr;
  pip::Actions actions{
      [&](const std::string& run, const std::string& gate, bool approved) { link_at->answer(run, gate, approved); },
      [&](const std::string& text) { link_at->tell(text); },
      [&] { speaker.chime(pip::Moment::asked); },
      [&] { return speaker.level(); },
  };
  if (BODY_MIC) {
    actions.talk = [&](bool held) {
      // The panel's Talk does nothing when tapped: it is held from the start.
      if (held) {
        ears.down(*ui_at, speaker);
        ears.hold(*ui_at, speaker, *link_at);
      } else {
        ears.up(*ui_at, speaker, true);
      }
    };
  }
  pip::Ui ui(BODY_TOUCH, actions);
  ui_at = &ui;
  ui.build();
  pip::LinkOptions link_options{options.run, BODY_NAME, executor_token, principal_token, boot_nonce()};
  link_options.real_time = true;
  pip::Link link(std::move(link_options), connections, ui, speaker);
  link_at = &link;
  // A body that comes up is a body that woke: it tells the mind.
  link.wake();

  std::thread([] {
    std::string line;
    while (std::getline(std::cin, line)) {
      std::lock_guard guard(lines_lock);
      lines.push_back(line);
    }
  }).detach();

  Edge a{kPinA}, b{kPinB}, c{kPinC}, wake{kPinWake}, shake{kPinShake}, talk{kPinTalk};
  bool talking = false;
  std::uint32_t start = lgfx::millis(), last = 0;
  bool shot = false;
  while (*running) {
    std::uint32_t now = lgfx::millis() - start;
    // A frame late by this much is one the person would see stall.
    if (now - last >= kStallMs) {
      std::printf("stall %u ms\n", static_cast<unsigned>(now - last));
      std::fflush(stdout);
    }
    last = now;
    std::vector<std::string> pending;
    {
      std::lock_guard guard(lines_lock);
      pending.swap(lines);
    }
    for (const auto& line : pending) handle(line, ui, speaker, link);
    if (a.pressed()) ui.press('a');
    if (b.pressed()) ui.press('b');
    if (c.pressed()) ui.press('c');
    if (wake.pressed()) handle("wake", ui, speaker, link);
    if (shake.pressed()) handle("shake", ui, speaker, link);
    if (talk.pressed()) {
      talking = true;
      ears.down(ui, speaker);
      ears.hold(ui, speaker, link);
    } else if (talking && !talk.down) {
      talking = false;
      ears.up(ui, speaker, true);
    }
    if (heard && heard->over()) {
      heard.reset();
      speaker.hush(false);
      ui.local("thinking");
    }
    link.tick(now);
    ui.online(link.net());
    ui.tick(now);
    lv_tick_inc(10);
    lv_timer_handler();
    if (options.screenshot && !shot && now >= options.after_ms) {
      shot = true;
      std::printf("%s %s\n", shoot(*options.screenshot) ? "shot" : "shot-failed", options.screenshot->c_str());
      std::fflush(stdout);
    }
    lgfx::delay(10);
  }
  return 0;
}

}  // namespace

int main(int argc, char** argv) {
  for (int i = 1; i + 1 < argc; i += 2) {
    std::string flag = argv[i];
    std::string value = argv[i + 1];
    if (flag == "--hub") options.hub = value;
    if (flag == "--run") options.run = value;
    if (flag == "--screenshot") options.screenshot = value;
    if (flag == "--after") options.after_ms = static_cast<std::uint32_t>(std::stoul(value));
    if (flag == "--audio-out") options.audio_out = value;
  }
  executor_token = std::getenv("BODY_EXECUTOR_TOKEN");
  principal_token = std::getenv("BODY_PRINCIPAL_TOKEN");
  if (!executor_token || !principal_token || options.hub.empty()) {
    std::fprintf(stderr, "body: needs --hub, BODY_EXECUTOR_TOKEN and BODY_PRINCIPAL_TOKEN\n");
    return 2;
  }
  auto opened = pip::connect_to(options.hub, false);
  if (!opened) {
    std::fprintf(stderr, "body: %s\n", opened.error().message.c_str());
    return 2;
  }
  connections = std::move(*opened);
  lgfx::Panel_sdl::addKeyCodeMapping(SDLK_w, kPinWake);
  lgfx::Panel_sdl::addKeyCodeMapping(SDLK_s, kPinShake);
  lgfx::Panel_sdl::addKeyCodeMapping(SDLK_t, kPinTalk);
  // Panel_sdl keeps its window loop going after the body returns; the
  // body ends the process itself.
  std::_Exit(lgfx::Panel_sdl::main(body));
}
