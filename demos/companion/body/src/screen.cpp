#include "screen.hpp"

#include <chrono>
#include <cstdio>

namespace pip::screen {
namespace {

// A redraw this slow is one the person may see lag: the body says what it
// cost in the log.
constexpr std::uint32_t kSlowMs = 40;
// Each buffer holds BODY_DRAW_LINES lines of the screen, 20 unless the
// build says otherwise (12.5 KB): the two are in internal memory, which
// DMA reads, and which Wi-Fi and the link need most of; a pose of Pip's
// (148 by 202) goes out in eleven strips. A Basic, with no PSRAM, draws
// 10 lines at a time and gives the rest to the speaker and the link.
#ifndef BODY_DRAW_LINES
#define BODY_DRAW_LINES 20
#endif
constexpr int kLines = BODY_DRAW_LINES;

M5GFX* drawn_on = nullptr;
lv_disp_draw_buf_t draw_buf;
lv_color_t pixels[2][kWidth * kLines];
std::uint32_t flushes = 0;
std::chrono::steady_clock::duration flushing{};

void flush(lv_disp_drv_t* drv, const lv_area_t* area, lv_color_t* colours) {
  auto began = std::chrono::steady_clock::now();
  int w = area->x2 - area->x1 + 1, h = area->y2 - area->y1 + 1;
  if (drawn_on->getStartCount() == 0) drawn_on->startWrite();
  // The bus waits out the strip before this one; the buffer drawn here is
  // read by DMA while LVGL draws the next into the other.
  drawn_on->pushImageDMA(area->x1, area->y1, w, h, reinterpret_cast<lgfx::swap565_t*>(colours));
  if (lv_disp_flush_is_last(drv)) drawn_on->endWrite();
  ++flushes;
  flushing += std::chrono::steady_clock::now() - began;
  lv_disp_flush_ready(drv);
}

std::uint32_t pixels_drawn = 0;

void drawn(lv_disp_drv_t*, std::uint32_t, std::uint32_t px) { pixels_drawn += px; }

}  // namespace

void start(M5GFX& gfx) {
  drawn_on = &gfx;
  lv_init();
  lv_disp_draw_buf_init(&draw_buf, pixels[0], pixels[1], kWidth * kLines);
  static lv_disp_drv_t display;
  lv_disp_drv_init(&display);
  display.hor_res = kWidth;
  display.ver_res = kHeight;
  display.flush_cb = flush;
  display.monitor_cb = drawn;
  display.draw_buf = &draw_buf;
  lv_disp_drv_register(&display);
}

// LVGL's ticks move only between frames, so it cannot time a redraw
// itself: the clock does, around the whole of LVGL's work.
void draw() {
  auto began = std::chrono::steady_clock::now();
  lv_timer_handler();
  auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - began).count();
  if (ms >= kSlowMs) {
    auto flush_ms = std::chrono::duration_cast<std::chrono::milliseconds>(flushing).count();
    std::printf("drawn %lld ms: %u px in %u flushes, %lld ms of them flushing\n", static_cast<long long>(ms),
                static_cast<unsigned>(pixels_drawn), static_cast<unsigned>(flushes),
                static_cast<long long>(flush_ms));
    std::fflush(stdout);
  }
  pixels_drawn = 0;
  flushes = 0;
  flushing = {};
}

void touch_by(void (*read)(lv_indev_drv_t*, lv_indev_data_t*)) {
  static lv_indev_drv_t touch;
  lv_indev_drv_init(&touch);
  touch.type = LV_INDEV_TYPE_POINTER;
  touch.read_cb = read;
  lv_indev_drv_register(&touch);
}

void read_touch(M5GFX& gfx, lv_indev_data_t* data) {
  lgfx::touch_point_t point;
  if (gfx.getTouch(&point) > 0 && point.y < kHeight) {
    data->point = {static_cast<lv_coord_t>(point.x), static_cast<lv_coord_t>(point.y)};
    data->state = LV_INDEV_STATE_PRESSED;
  } else {
    data->state = LV_INDEV_STATE_RELEASED;
  }
}

}  // namespace pip::screen
