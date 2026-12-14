#pragma once
#include <lvgl.h>
#include "Win95.h"

namespace clippy {
constexpr char version[] = "1.0.0";
enum class Layout { Exclusive, Stacked, Compact };
enum class WifiState { Disconnected, Searching, Connected };
namespace layout {
struct Rect { int x, y, width, height; };
constexpr Rect content{152,20,164,178};
constexpr Rect stackedContent{152,148,164,50};
constexpr Rect compactContent{152,82,164,116};
constexpr Rect bubble{154,34,148,104};
constexpr Rect compactBubble{154,20,148,52};
constexpr int textWidth = 128, textHeight = 80;
}
enum class Portrait {
    Hello, Curious, Happy, Asleep, Thinking, Alert, Worried, Focused, Proud, Tired,
    Fall, Measure, Confused, Surprised, Listening, Speaking
};
enum class Key { A, B, C };
constexpr unsigned portraitCount = unsigned(Portrait::Speaking) + 1;
extern const char *const portraitNames[portraitCount];
const char *portraitName(Portrait portrait);
const lv_font_t *font();

// Non-owning handles. Deleting root (or its parent) removes the entire panel.
struct Panel {
    lv_obj_t *root;
    lv_obj_t *message;
    lv_obj_t *buttons[3];
    lv_obj_t *wifi;
    lv_obj_t *bubble;
    lv_obj_t *content;
    lv_obj_t *buttonLabels[3];

    void show(Portrait portrait, const char *text) const;
    void setPortrait(Portrait portrait) const;
    // Normalized envelope (0..1), supplied on the UI thread.
    void speak(float level) const;
    void setMessage(const char *text) const;
    bool fits(const char *text) const;
    void setLayout(Layout layout) const;
    void setBubbleVisible(bool visible) const;
    void setContentVisible(bool visible) const;
    void setButtonLabel(Key key, const char *text) const;
    const char *buttonLabel(Key key) const;
    void setButtonEnabled(Key key, bool enabled) const;
    void setButtonVisible(Key key, bool visible) const;
    void setDefaultButton(Key key) const;
    void clearDefaultButton() const;
    void setWifiState(WifiState state) const;
    void setWifiConnected(bool connected) const;
    // Call at 500 ms intervals from the host UI task. Omit for still portraits.
    void advance() const;
    void press(Key key) const;
};

Panel create(lv_obj_t *parent, const char *a, const char *b, const char *c);
}
