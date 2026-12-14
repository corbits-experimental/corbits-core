// LVGL 8.4 for the body: what lv_conf_internal.h does not default.
#pragma once
#define LV_CONF_H

#define LV_COLOR_DEPTH 16
// Drawn in the display's own byte order, so a flush hands LVGL's buffer to
// the SPI DMA as it is, with no pass over it to swap each pixel.
#define LV_COLOR_16_SWAP 1
// LVGL's pool, which a build may size (BODY_LVGL_KB): a Basic has no
// PSRAM, and its pool comes out of the internal RAM Wi-Fi and the link need.
#ifndef BODY_LVGL_KB
#define BODY_LVGL_KB 96
#endif
#define LV_MEM_SIZE (BODY_LVGL_KB * 1024U)
#ifdef ESP_PLATFORM
// A device keeps LVGL's pool in PSRAM when it has some: its internal RAM
// is Wi-Fi's, and later TLS's. The draw buffers stay internal, where the
// display's DMA reads them.
#define LV_MEM_POOL_INCLUDE <esp_heap_caps.h>
#define LV_MEM_POOL_ALLOC(size) \
  heap_caps_malloc_prefer(size, 2, MALLOC_CAP_SPIRAM, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT)
#endif
// Lines wrap between words only, so "1.8" never breaks after its point.
#define LV_TXT_BREAK_CHARS " "
