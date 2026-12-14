// Pip's body on an M5Stack device, a Core2 or a Basic: M5Unified's
// display, buttons, speaker and what else the board has, LVGL drawing the
// same Clippy panel and screens as the emulator, and over Wi-Fi the same
// link to the hub, claiming from pool body/BODY_NAME.
//
// One program for both boards. What the body offers is the build's
// (BODY_TOUCH, BODY_MIC, as on the emulator); what the board has beyond
// that (an IMU, a vibration motor) is what M5Unified finds at boot, in
// `board`. A Core2 has a touch panel, a microphone, an IMU and a motor; a
// Basic has three physical buttons, the ESP32's DAC on its speaker, no
// PSRAM, and an IMU only if it is a Gray.
//
// At boot it tests itself and says so on the serial port (115200): the
// board, its memory at each step, the display, touch, IMU, speaker,
// microphone and vibration motor that it has, and the image's size. Its
// configuration (Wi-Fi, the hub, the tokens) is built in by
// device_config.py; without Wi-Fi it is still Pip, asleep then idle,
// answering its buttons and the IMU on its own.
//
// The person's controls on a Core2: the touch buttons A and C below the
// display or the panel's own above them (a gate's answers, a screen's
// choices), B held or the panel's Talk held (talk: it listens while
// held), a list scrolled by touch. On a Basic: A, B and C, each what the
// panel's button above it says. On either with an IMU, picking the body
// up after it lay still (wake) and shaking it (shake).
#include <Arduino.h>
#include <M5Unified.h>
#include <WiFi.h>
#include <esp_heap_caps.h>
#include <esp_pthread.h>
#include <esp_random.h>
#include <lvgl.h>

#include <algorithm>
#include <cmath>
#include <cstdarg>
#include <cstdlib>
#include <cstdio>
#include <memory>
#include <string>

#include "body_config.h"
#include "device/memory.hpp"
#include "ears.hpp"
#include "link.hpp"
#include "screen.hpp"
#include "sound.hpp"
#include "ui.hpp"
#include "voice.hpp"

// The loop's task draws and does the UI's side of a body child's work:
// LVGL, a screen's JSON and the bubble's pages on its stack. Every screen
// and a gate were seen to leave 12 KiB of 16 unused.
SET_LOOP_TASK_STACK_SIZE(10 * 1024);

namespace {

using pip::device::say_memory;

std::unique_ptr<pip::Ui> ui;
std::unique_ptr<pip::Speaker> speaker;
std::unique_ptr<pip::Link> mind;
pip::Ears ears;
std::uint32_t start_ms = 0, last_frame = 0, buzz_until = 0, numb_until = 0;
bool talking = false, joined = false;

// What the board has that the build does not say, as M5Unified found it.
struct Board {
  bool imu = false;
  bool motor = false;
};
Board board;

void say(const char* format, ...) __attribute__((format(printf, 1, 2)));
void say(const char* format, ...) {
  va_list args;
  va_start(args, format);
  std::vprintf(format, args);
  va_end(args);
  std::fflush(stdout);
}

// The panel is read in one place, M5.update(): a second reader would take
// the touch before the buttons below the picture saw it.
void read_touch(lv_indev_drv_t*, lv_indev_data_t* data) {
  auto at = M5.Touch.getDetail(0);
  if (M5.Touch.getCount() > 0 && at.y < M5.Display.height()) {
    data->point = {static_cast<lv_coord_t>(at.x), static_cast<lv_coord_t>(at.y)};
    data->state = LV_INDEV_STATE_PRESSED;
  } else {
    data->state = LV_INDEV_STATE_RELEASED;
  }
}

// Draws what LVGL has to draw, for `ms`.
void frames(std::uint32_t ms) {
  auto until = millis() + ms;
  do {
    auto now = millis();
    lv_tick_inc(now - last_frame);
    last_frame = now;
    ui->tick(now - start_ms);
    pip::screen::draw();
    delay(5);
  } while (static_cast<std::int32_t>(millis() - until) < 0);
}

// The talk key down: the body records from now (ears.hpp).
void talk_down() {
  if (mind) ears.down(*ui, *speaker);
}

// Held past the threshold, the person is speaking: with no link to the
// mind, the body says so.
void talk_held() {
  talking = true;
  if (mind) {
    ears.hold(*ui, *speaker, *mind);
  } else {
    speaker->cancel_all("the person spoke over it");
    ui->note(joined ? "No hub: my mind can't hear me." : "No Wi-Fi: my mind can't hear me.", "alone");
    speaker->chime(pip::Moment::trouble);
  }
}

// Let go, after a hold or a tap.
void talk_up() {
  if (mind) ears.up(*ui, *speaker, talking);
  talking = false;
}

// The panel's Talk does nothing when tapped: it is held from the start.
void talk(bool held) {
  if (held) {
    talk_down();
    talk_held();
  } else {
    talk_up();
  }
}

void buzz(std::uint32_t ms) {
  if (!board.motor) return;
  M5.Power.setVibration(160);
  buzz_until = millis() + ms;
  // The motor shakes the body: the IMU is not read until it has settled,
  // or a gate's buzz would be taken for the person picking it up.
  numb_until = buzz_until + 300;
}

// Wake and shake from the accelerometer. Shaking is three swings past
// 0.8 g off gravity within a second; waking is moving after lying still
// for five seconds, decided 400 ms later so the start of a shake is not
// taken for a wake.
class Motion {
 public:
  enum class Felt : std::uint8_t { nothing, wake, shake };

  Felt feel(std::uint32_t now) {
    float x = 0, y = 0, z = 0;
    if (!M5.Imu.getAccel(&x, &y, &z)) return Felt::nothing;
    float off = std::fabs(std::sqrt(x * x + y * y + z * z) - 1.0F);
    // Coming up is not lying still: the body told the mind it woke as it
    // came up.
    if (last_moved_ == 0) last_moved_ = now;
    if (off > 0.8F && now - last_swing_ > 80) {
      last_swing_ = now;
      swings_[count_++ % 3] = now;
      wake_at_ = 0;
      if (count_ >= 3 && now - swings_[count_ % 3] < 1000 && now - last_shake_ > 2000) {
        last_shake_ = now;
        count_ = 0;
        return Felt::shake;
      }
    }
    if (off > 0.12F) {
      if (now - last_moved_ > 5000 && now - last_wake_ > 10000 && wake_at_ == 0) wake_at_ = now + 400;
      last_moved_ = now;
    }
    if (wake_at_ != 0 && static_cast<std::int32_t>(now - wake_at_) >= 0) {
      wake_at_ = 0;
      last_wake_ = now;
      return Felt::wake;
    }
    return Felt::nothing;
  }

 private:
  std::uint32_t swings_[3] = {};
  std::uint32_t count_ = 0, last_swing_ = 0, last_shake_ = 0, last_moved_ = 0, last_wake_ = 0, wake_at_ = 0;
};

Motion motion;

const char* revision() {
  switch (M5.getBoard()) {
    case m5::board_t::board_M5StackCore2:
      break;
    case m5::board_t::board_M5Stack:
      return "Basic or Gray (M5Stack)";
    default:
      return "neither a Core2 nor a Basic";
  }
  switch (M5.Power.getType()) {
    case m5::Power_Class::pmic_axp2101:
      return "Core2 v1.1 (AXP2101)";
    case m5::Power_Class::pmic_axp192:
      return "Core2 v1.0 or Core2 for AWS (AXP192)";
    default:
      return "Core2, power IC unknown";
  }
}

// The image: what it takes of flash, and of internal RAM before the heap.
extern "C" {
extern int _data_start, _data_end, _bss_start, _bss_end;
}

void test_board() {
  say("selftest board %s, ESP32 %s rev %u, %u MHz, flash %u MB, psram %u KB\n", revision(), ESP.getChipModel(),
      static_cast<unsigned>(ESP.getChipRevision()), static_cast<unsigned>(ESP.getCpuFreqMHz()),
      static_cast<unsigned>(ESP.getFlashChipSize() >> 20), static_cast<unsigned>(ESP.getPsramSize() >> 10));
  // getFreeSketchSpace is the size of the other OTA slot, the same as this one's.
  say("selftest image %u bytes of a %u byte app partition; .data %u .bss %u bytes\n",
      static_cast<unsigned>(ESP.getSketchSize()), static_cast<unsigned>(ESP.getFreeSketchSpace()),
      static_cast<unsigned>(reinterpret_cast<char*>(&_data_end) - reinterpret_cast<char*>(&_data_start)),
      static_cast<unsigned>(reinterpret_cast<char*>(&_bss_end) - reinterpret_cast<char*>(&_bss_start)));
}

void test_display() {
  auto& d = M5.Display;
  d.fillScreen(TFT_BLACK);
  d.drawPixel(0, 0, TFT_RED);
  d.drawPixel(1, 0, TFT_BLUE);
  auto red = d.readPixel(0, 0), blue = d.readPixel(1, 0);
  auto* bus = d.getPanel()->getBus();
  unsigned mhz = bus->busType() == lgfx::bus_spi ? static_cast<lgfx::Bus_SPI*>(bus)->config().freq_write / 1000000 : 0;
  say("selftest display %dx%d, read back %s (red %04x, blue %04x), SPI at %u MHz\n", d.width(), d.height(),
      red == TFT_RED && blue == TFT_BLUE ? "ok" : "differs", red, blue, mhz);
}

void test_touch() {
  if (!BODY_TOUCH) {
    // The physical buttons read high (up) at rest: one read down at boot
    // is held, or its pin is not a button's.
    M5.update();
    say("selftest touch none: buttons A %s, B %s, C %s\n", M5.BtnA.isPressed() ? "down" : "up",
        M5.BtnB.isPressed() ? "down" : "up", M5.BtnC.isPressed() ? "down" : "up");
    return;
  }
  // The FT6336U answers on the internal I2C bus at 0x38; its register
  // 0xA8 holds FocalTech's vendor id (0x11).
  bool present = M5.In_I2C.scanID(0x38, 400000);
  auto vendor = present ? M5.In_I2C.readRegister8(0x38, 0xA8, 400000) : 0;
  M5.update();
  say("selftest touch %s, vendor 0x%02x, %s, touched now %d\n", present ? "answers at 0x38" : "absent", vendor,
      M5.Touch.isEnabled() ? "enabled" : "disabled", static_cast<int>(M5.Touch.getCount()));
}

const char* imu_name(m5::imu_t type) {
  switch (type) {
    case m5::imu_t::imu_mpu6886:
      return "MPU6886";
    case m5::imu_t::imu_bmi270:
      return "BMI270";
    case m5::imu_t::imu_none:
      return "none";
    default:
      return "another";
  }
}

void test_imu() {
  float x = 0, y = 0, z = 0;
  M5.Imu.update();
  bool read = M5.Imu.getAccel(&x, &y, &z);
  say("selftest imu %s, %s, accel %.2f %.2f %.2f g, |a| %.2f g\n", imu_name(M5.Imu.getType()),
      read ? "read" : "unread", x, y, z, std::sqrt(x * x + y * y + z * z));
}

// The speaker through the same path a line takes: a pull on the feeding
// task, here of a 440 Hz tone faded in and out.
struct Tone {
  std::uint32_t at = 0, length = 0, pulled = 0;
  static void pull(void* self, std::int16_t* out, std::size_t n) {
    auto& t = *static_cast<Tone*>(self);
    for (std::size_t i = 0; i < n; ++i, ++t.at) {
      if (t.at >= t.length) {
        out[i] = 0;
        continue;
      }
      ++t.pulled;
      float edge = std::min({1.0F, t.at / 800.0F, (t.length - t.at) / 800.0F});
      out[i] = static_cast<std::int16_t>(9000 * edge * std::sin(2 * 3.14159265F * 440 * t.at / pip::sound::kRate));
    }
  }
};

void test_speaker() {
  Tone tone{0, pip::sound::kRate * 2 / 5};
  pip::sound::Output out;
  bool opened = out.open(&Tone::pull, &tone);
  auto began = millis();
  delay(100);
  say_memory("after the audio buffers, the speaker playing");
  while (opened && tone.at < tone.length + 2048 && millis() - began < 2000) delay(10);
  while (M5.Speaker.isPlaying()) delay(5);
  auto took = millis() - began;
  out.close();
  say("selftest speaker %s, 440 Hz %u ms tone: %u samples played in %u ms, volume %u\n",
      opened ? std::string(out.name()).c_str() : "unopened", 400u, static_cast<unsigned>(tone.pulled),
      static_cast<unsigned>(took), static_cast<unsigned>(M5.Speaker.getVolume()));
}

struct Level {
  std::uint32_t samples = 0;
  double energy = 0, sum = 0;
  int peak = 0;
  static void push(void* self, const std::int16_t* in, std::size_t n) {
    auto& l = *static_cast<Level*>(self);
    for (std::size_t i = 0; i < n; ++i) {
      l.sum += in[i];
      l.energy += static_cast<double>(in[i]) * in[i];
      l.peak = std::max(l.peak, std::abs(static_cast<int>(in[i])));
    }
    l.samples += n;
  }
};

void test_microphone() {
  if (!BODY_MIC) {
    say("selftest microphone none: B is not talk\n");
    return;
  }
  Level level;
  pip::sound::Input in;
  auto asked = millis();
  bool opened = in.open(&Level::push, &level);
  auto opened_ms = millis() - asked;
  delay(500);
  say_memory("while the microphone records");
  delay(500);
  auto closing = millis();
  in.close();
  auto closed_ms = millis() - closing;
  double n = level.samples == 0 ? 1 : level.samples;
  double mean = level.sum / n;
  double rms = std::sqrt(std::max(0.0, level.energy / n - mean * mean));
  say("selftest microphone %s: %u samples in 1 s, rms %.0f (%.1f dBFS), dc %.0f, peak %d; "
      "I2S to the microphone %u ms, back to the speaker %u ms\n",
      opened ? "opened" : "unopened", static_cast<unsigned>(level.samples), rms,
      rms > 0 ? 20 * std::log10(rms / 32768.0) : -120.0, mean, level.peak, static_cast<unsigned>(opened_ms),
      static_cast<unsigned>(closed_ms));
}

void test_vibration() {
  if (!board.motor) {
    say("selftest vibration none\n");
    return;
  }
  M5.Power.setVibration(160);
  delay(150);
  M5.Power.setVibration(0);
  say("selftest vibration on for 150 ms\n");
}

bool configured() { return BODY_WIFI_SSID[0] != '\0'; }

bool join_wifi() {
  WiFi.mode(WIFI_STA);
  // Modem sleep would hold each answer from the hub to the next beacon.
  WiFi.setSleep(false);
  auto began = millis();
  WiFi.begin(BODY_WIFI_SSID, BODY_WIFI_PASSWORD);
  while (WiFi.status() != WL_CONNECTED && millis() - began < 20000) frames(100);
  if (WiFi.status() != WL_CONNECTED) {
    say("selftest wifi did not associate in 20 s (status %d)\n", static_cast<int>(WiFi.status()));
    say_memory("with Wi-Fi started, unassociated");
    return false;
  }
  say("selftest wifi associated in %u ms, rssi %d dBm, address %s\n", static_cast<unsigned>(millis() - began),
      static_cast<int>(WiFi.RSSI()), WiFi.localIP().toString().c_str());
  say_memory("after association");
  return true;
}

// 64 bits of the radio's random number generator, in hex, drawn once a
// boot: what makes the boot's ids its own. The device keeps no time across
// a power-off, so a clock would repeat them.
std::string boot_nonce() {
  char hex[17];
  std::snprintf(hex, sizeof hex, "%08lx%08lx", static_cast<unsigned long>(esp_random()),
                static_cast<unsigned long>(esp_random()));
  return hex;
}

void connect() {
  if (BODY_HUB[0] == '\0' || BODY_EXECUTOR_TOKEN[0] == '\0' || BODY_PRINCIPAL_TOKEN[0] == '\0') {
    say("selftest link: needs BODY_HUB, BODY_EXECUTOR_TOKEN and BODY_PRINCIPAL_TOKEN\n");
    return;
  }
  auto connections = pip::connect_to(BODY_HUB, true);
  if (!connections) {
    say("selftest link: %s\n", connections.error().message.c_str());
    return;
  }
  pip::LinkOptions options{BODY_RUN, BODY_NAME, BODY_EXECUTOR_TOKEN, BODY_PRINCIPAL_TOKEN, boot_nonce()};
  // Over Wi-Fi a call now and then waits out a lost packet: a lease of a
  // second, renewed every half, would be lost with it, and the line the
  // body was saying taken from it. The node finds a dead device two seconds
  // later than a dead emulator.
  options.lease_ttl_ms = 3000;
  // The link's thread runs the executor: a RunState copy and a JSON writer
  // on its stack (spikes/cpp/esp-idf asks 16 KiB for the same; a gate and
  // a screen were seen to leave it under 6 KiB). The speaker's threads,
  // made later on the loop's task, keep what they had.
  esp_pthread_cfg_t before;
  esp_pthread_get_cfg(&before);
  auto link = before;
  link.stack_size = 16 * 1024;
  link.thread_name = "pip-link";
  esp_pthread_set_cfg(&link);
  mind = std::make_unique<pip::Link>(std::move(options), std::move(*connections), *ui, *speaker);
  esp_pthread_set_cfg(&before);
  say_memory("after the link");
  say("selftest link to %s, run %s, pool body/%s\n", BODY_HUB, BODY_RUN, BODY_NAME);
  // A body that comes up is a body that woke: it tells the mind.
  mind->wake();
}

}  // namespace

void setup() {
  auto config = M5.config();
  config.serial_baudrate = 115200;
  // A Basic has no microphone of its own: M5Unified would take GPIO 34 for
  // an M5GO base's.
  config.internal_mic = BODY_MIC;
  config.internal_spk = true;
  config.internal_imu = true;
  M5.begin(config);
  say("\nselftest begin %s\n", BODY_NAME);
  board.imu = M5.Imu.getType() != m5::imu_t::imu_none;
  // M5Unified refuses the motor on a board without one.
  board.motor = M5.Power.setVibration(0);
  say_memory("at boot");
  test_board();
  test_display();

  // The speaker's fetch and the recording's put hold a range of a blob, the
  // HTTP client's own range and its receive buffer on their stacks: the
  // fetch was seen to leave 60 bytes of 12 KiB. Named, or each would take
  // its maker's name, and the loop's task would have twins.
  auto threads = esp_pthread_get_default_config();
  threads.stack_size = 16 * 1024;
  threads.thread_name = "pip-io";
  threads.inherit_cfg = true;
  esp_pthread_set_cfg(&threads);

  M5.Speaker.setVolume(160);
  if (BODY_TOUCH) {
    // The v1.1 board's touch controller (FT6336U) comes up in standby, where
    // it answers on the bus but scans for no finger. Its power mode (0xA5)
    // is set to active, and its own return to low power (0x86) is turned off.
    M5.In_I2C.writeRegister8(0x38, 0x86, 0x00, 400000);
    M5.In_I2C.writeRegister8(0x38, 0xA5, 0x00, 400000);
  }
  M5.BtnB.setHoldThresh(400);
  pip::screen::start(M5.Display);
  if (BODY_TOUCH) pip::screen::touch_by(read_touch);
  pip::Actions actions{
      [](const std::string& run, const std::string& gate, bool approved) { mind->answer(run, gate, approved); },
      [](const std::string& text) { mind->tell(text); },
      [] {
        buzz(200);
        speaker->chime(pip::Moment::asked);
      },
      [] { return speaker ? speaker->level() : 0.0F; },
  };
  // Without a microphone B is the panel's to give: Close, More.
  if (BODY_MIC) actions.talk = talk;
  ui = std::make_unique<pip::Ui>(BODY_TOUCH, actions);
  ui->build();
  start_ms = last_frame = millis();
  frames(300);
  say_memory("after LVGL");

  test_touch();
  test_imu();
  test_speaker();
  test_microphone();
  test_vibration();
  speaker = std::make_unique<pip::Speaker>(BODY_NAME, std::nullopt);
  speaker->chime(pip::Moment::powered_on);

  // Unconfigured, the build leaves Wi-Fi out: nothing here may ask it
  // anything unless it is configured.
  if (!configured()) {
    say("selftest wifi not configured: no BODY_WIFI_SSID at build\n");
  } else if ((joined = join_wifi())) {
    connect();
  }
  if (mind) {
    ui->local("idle");
  } else {
    ui->online(pip::Net::lost);
    ui->note(joined ? "No hub to think with: I'm on my own." : "No Wi-Fi: I'm on my own.", "alone");
  }
  say("selftest end\n");
}

void loop() {
  M5.update();
  auto now = millis();
  // A frame later than 100 ms is one the person would see stall.
  static std::uint32_t last_loop = now;
  if (now - last_loop >= 100) say("stall %u ms\n", static_cast<unsigned>(now - last_loop));
  last_loop = now;
  // What the body has left as it goes on, idle or not.
  static std::uint32_t last_memory = now;
  if (now - last_memory >= 60000) {
    last_memory = now;
    say_memory("a minute on");
  }
  if (buzz_until != 0 && static_cast<std::int32_t>(now - buzz_until) >= 0) {
    M5.Power.setVibration(0);
    buzz_until = 0;
  }
  // What the panel reports, on the serial log: where a touch lands and what
  // the three buttons make of it.
  static int touched = -1;
  auto count = static_cast<int>(M5.Touch.getCount());
  if (BODY_TOUCH && count != touched) {
    touched = count;
    if (count > 0) {
      auto at = M5.Touch.getDetail(0);
      say("touch at %d %d\n", static_cast<int>(at.x), static_cast<int>(at.y));
    } else {
      say("touch lifted\n");
    }
  }
  if (M5.BtnA.wasPressed()) say("button a pressed\n");
  if (M5.BtnB.wasPressed()) say("button b pressed\n");
  if (M5.BtnC.wasPressed()) say("button c pressed\n");
  if (M5.BtnA.wasPressed()) ui->press('a');
  if (M5.BtnC.wasPressed()) ui->press('c');
  if (BODY_MIC) {
    if (M5.BtnB.wasClicked()) say("button b clicked\n");
    if (M5.BtnB.wasHold()) say("button b held\n");
    if (M5.BtnB.wasPressed()) talk_down();
    if (M5.BtnB.wasHold()) talk_held();
    if (M5.BtnB.wasReleased()) talk_up();
    if (M5.BtnB.wasClicked()) ui->press('b');
  } else if (M5.BtnB.wasPressed()) {
    ui->press('b');
  }
  // The link's word on the hub, while there is Wi-Fi to reach it over.
  if (mind) ui->online(WiFi.status() == WL_CONNECTED ? mind->net() : pip::Net::lost);
  if (board.imu) M5.Imu.update();
  auto felt = board.imu && static_cast<std::int32_t>(now - numb_until) >= 0 ? motion.feel(now) : Motion::Felt::nothing;
  switch (felt) {
    case Motion::Felt::wake:
      say("wake\n");
      // The waking look and its ding are the body's own; the mind hears of
      // it only now and then (pip::Link::wake).
      speaker->chime(pip::Moment::woken);
      ui->local("waking");
      if (mind) mind->wake();
      break;
    case Motion::Felt::shake:
      say("shake\n");
      ui->local("alarmed");
      if (mind) mind->shake();
      break;
    case Motion::Felt::nothing:
      break;
  }
  // The UI's work for a child or a tick, apart from LVGL's drawing of it
  // (screen::draw says what a slow redraw cost).
  auto working = micros();
  if (mind) mind->tick(now - start_ms);
  ui->tick(now - start_ms);
  auto worked = (micros() - working) / 1000;
  if (worked >= 20) say("ui %u ms\n", static_cast<unsigned>(worked));
  lv_tick_inc(now - last_frame);
  last_frame = now;
  pip::screen::draw();
  pip::device::sample_lvgl();
  delay(5);
}
