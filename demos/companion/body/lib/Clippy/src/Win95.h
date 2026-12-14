#pragma once
#include <lvgl.h>

namespace clippy {
namespace win95 {
constexpr uint32_t teal = 0x008080, face = 0xc0c0c0, shadow = 0x808080;
constexpr uint32_t navy = 0x000080, ink = 0x000000, white = 0xffffff;
constexpr uint32_t paper = 0xffffe1, phosphor = 0x00ff00;
const lv_font_t *boldFont();

enum class Icon { Clock, Chart, Question, Information, Warning };
const lv_img_dsc_t *icon(Icon id);

// All objects are parent-owned. Images are optional, borrowed LVGL sources.
void styleButton(lv_obj_t *button);
lv_obj_t *option(lv_obj_t *parent, const char *title, const void *image = nullptr);
lv_obj_t *listRow(lv_obj_t *parent, const char *title, const void *image = nullptr);
lv_obj_t *frame(lv_obj_t *parent, const char *title, const void *image = nullptr);
lv_obj_t *card(lv_obj_t *parent, const char *title, const void *image,
               const char *details, const char *footer = nullptr);

struct Lcd {
    lv_obj_t *root;
    lv_obj_t *value;
    lv_obj_t *unit;
    void setValue(const char *number) const;
};
Lcd lcd(lv_obj_t *parent, const char *number, const char *unit = nullptr);

// Standard LVGL bar/slider handles. Use the native value setters and events.
#if LV_USE_BAR
lv_obj_t *progress(lv_obj_t *parent, int percent, unsigned segments = 16);
#endif
#if LV_USE_SLIDER
lv_obj_t *slider(lv_obj_t *parent, int minValue, int maxValue, int value,
                 unsigned intervals, const char *lowLabel, const char *highLabel);
#endif
}
}
