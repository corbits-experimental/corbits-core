// LVGL on the body's M5GFX display, the emulator's SDL panel or the
// device's: two draw buffers, one drawn while the other goes out by DMA,
// and the touch panel as LVGL's pointer.
#pragma once

#include <M5GFX.h>
#include <lvgl.h>

namespace pip::screen {

inline constexpr int kWidth = 320, kHeight = 240;

// Starts LVGL drawing on `gfx`, which outlives it.
void start(M5GFX& gfx);
// LVGL's work for a frame; a redraw slow enough to be seen says in the log
// what it cost.
void draw();
// Makes `read` LVGL's pointer.
void touch_by(void (*read)(lv_indev_drv_t*, lv_indev_data_t*));
// Where the panel is touched, as LVGL's pointer reads it. A Core2's touch
// panel reaches below the display, onto its three buttons: a touch there
// is the buttons', not the display's.
void read_touch(M5GFX& gfx, lv_indev_data_t* data);

}  // namespace pip::screen
