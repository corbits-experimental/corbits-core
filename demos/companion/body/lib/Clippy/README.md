# Clippy panel 1.0.0

Copy `Clippy/` to `lib/Clippy/` in a PlatformIO project using LVGL 8.4
with images, labels, buttons, bars, sliders and UTF-8 enabled. Vendor the
entire directory, including all three generated font sources and `.inc`
files. The version string is `clippy::version`; see [changes](CHANGELOG.md).
The host provides a 320x240 parent,
LVGL initialization, input drivers and the LVGL task. No M5 dependencies.

```cpp
#include <Clippy.h>

auto panel = clippy::create(parent, "Back", "Select", "Next");
panel.show(clippy::Portrait::Curious, "Pick a tool.");
panel.setWifiConnected(connected);
lv_obj_add_event_cb(panel.buttons[1], onSelect, LV_EVENT_CLICKED, context);
```

The upper-right Wi-Fi icon defaults to disconnected. Call
`panel.setWifiState(clippy::WifiState::Searching)` for gray arcs with yellow
dots, `Disconnected` for a red X or `Connected` for white arcs. The boolean
setter still maps to connected/disconnected. The host decides when it is
searching; `WiFi.status() == WL_CONNECTED` only indicates an access point.

Call `panel.advance()` every 500 ms on the LVGL thread for 2 FPS. The host
owns the clock; stop calling before deleting the panel. Repeated poses skip
repainting. `show()` starts the selected sequence from its first frame.

## Voice and portraits

```cpp
panel.show(clippy::Portrait::Listening, "Listening...");
// When playback starts:
panel.setMessage("Next turn:\nleft.");
// Feed a normalized amplitude envelope from the UI task during playback.
panel.speak(level);
// When playback ends, return to neutral and clear the message.
panel.show(clippy::Portrait::Hello, nullptr);
```

`speak(float)` selects `Speaking` automatically without disturbing the
bubble, buttons or content. No initial `setPortrait()` is needed. Use a
normalized peak or RMS reading (0–1) every 100–200 ms on the UI thread,
or every 500 ms to limit changes to 2 FPS. Band changes invalidate the pose
immediately; repeated levels in the same band do nothing. Levels below
0.05 are silent. The three active bands start at
0.05, 0.35 and 0.70. Changes move the body and update the yellow sound marks;
`advance()` alternates poses within the band. **No automatic decay**:
the last band persists until another level or portrait. Send `0` for silence. Use
`setPortrait()` to leave audio mode without changing text. Selecting
`Portrait::Speaking` directly animates a demo sequence without audio.
Queue audio levels for the UI thread; don't call LVGL from an audio ISR.

Use `clippy::portraitNames[0..portraitCount-1]` in enum order, or
`clippy::portraitName(portrait)` (null for an invalid value). Names include
Hello, Curious, Happy, Asleep, Thinking, Alert, Worried, Focused, Proud,
Tired, Fall, Measure, Confused, Surprised, Listening and Speaking.

## Text, buttons and custom content

```cpp
using clippy::Key;
panel.setButtonLabel(Key::B, "Next");
panel.setButtonEnabled(Key::A, false);
panel.setButtonVisible(Key::C, false);
if (panel.fits(pageText)) panel.setMessage(pageText);

lv_obj_set_style_bg_color(panel.bubble, lv_color_hex(0xcceeff), 0);
auto *value = lv_label_create(panel.content);
lv_obj_set_style_text_font(value, clippy::font(), 0);
lv_label_set_text(value, "Incline: 6.5%");
lv_obj_center(value);
panel.setContentVisible(true);
```

`buttonLabel(key)` returns the full copied string even before layout. The
pointer lasts until the next label change or deletion. Long labels clip at
94 px. Hidden and disabled buttons ignore `press()`; use `true` to restore.

`panel.setDefaultButton(Key::B)` bolds the label and adds a dotted ring.
`clearDefaultButton()` removes it. This is visual only. `press(key)` sends
one click immediately and inverts the bevel for 140 ms via LVGL animation.
Run `lv_timer_handler()` normally even if the character advances at 2 FPS.
The three bottom buttons reserve `LV_STATE_USER_1` for default and
`LV_STATE_USER_2` for the hardware press.

`fits(text)` measures the current message area with LVGL wrapping, font,
letter spacing and line spacing, without displaying the candidate.
Pip controls page boundaries. `setMessage()`
copies the text without restarting the portrait. Empty/null clears and hides
the bubble. `setBubbleVisible(false)` hides it while retaining text.
Style `panel.bubble` and `panel.message` with LVGL. Keep the text area
dimensions unchanged for `fits()`.

### Layout contract

`panel.content` is a transparent LVGL parent. Its children's coordinates
are relative to it. All rectangles below are **panel-relative** constants
in `clippy::layout` with fields `x`, `y`, `width`, `height`, in pixels.

| `clippy::Layout` | Content constant | x, y | w × h | Bubble |
|---|---|---|---|---|
| `Exclusive` (initial) | `content` | 152, 20 | 164 × 178 | message **or** content |
| `Stacked` | `stackedContent` | 152, 148 | 164 × 50 | normal bubble above content |
| `Compact` | `compactContent` | 152, 82 | 164 × 116 | one line above content |

Normal `bubble` is (154,34,148,104); `compactBubble` is (154,20,148,52).
`textWidth` is 128, `textHeight` is 80, and Compact uses one font line.
`setLayout()` repositions the existing handles, retains children and shows
the current nonempty message. It shows content in both shared layouts and
in Exclusive when the message is empty. In Exclusive, explicitly showing
either surface hides the other. In shared layouts the visibility setters
operate independently. `show()` and `speak()` preserve the layout.
To replace widgets call `lv_obj_clean(panel.content)` and drop the old
widget handles. Use `setContentVisible(false)` to retain them for later.

### Win95 controls

```cpp
namespace ui = clippy::win95;
panel.show(clippy::Portrait::Curious, "Pick a goal.");
panel.setLayout(clippy::Layout::Compact);
auto *time = ui::option(panel.content, "Time", ui::icon(ui::Icon::Clock));
auto *distance = ui::option(panel.content, "Distance", ui::icon(ui::Icon::Chart));
lv_obj_set_y(distance, 49);
lv_obj_add_event_cb(time, onTime, LV_EVENT_CLICKED, context);
```

```cpp
lv_obj_clean(panel.content);
panel.setLayout(clippy::Layout::Stacked);
panel.setMessage("Halfway there!\n2.5 km to go.");
auto *bar = ui::progress(panel.content, 50);
lv_obj_center(bar);
lv_bar_set_value(bar, 65, LV_ANIM_OFF);
```

All factories return parent-owned LVGL handles, except `lcd()` which groups
three such handles. The included `examples/pip/Screens.h` shows all five
compositions. Keep its `Screens` instance at a stable address for the
slider callback.

| Factory in `clippy::win95` | Contract |
|---|---|
| `option(parent, title, image)` | 164×42 raised button, bold text, `LV_EVENT_CLICKED`. |
| `listRow(parent, title, image)` | 164×30 button. Set/clear `LV_STATE_CHECKED` for a navy selected row. Handle selection in the host. |
| `card(parent, title, image, details, footer)` | 164×150 title and sunken details. Omit footer for more text space. |
| `frame(parent, title, image)` | 164×178 titled gray container. Place widgets below y=40. |
| `progress(parent, percent, segments=16)` | 150×20 `lv_bar`, 0–100, 1–48 segments. |
| `lcd(parent, number, unit)` | 148×64 black display. Position `lcd.root`; call `lcd.setValue("6.5")`. Number uses digits, `+ - . , :` (102 px with unit, 140 without). Unit uses the 16 px bold font, up to 38 px. |
| `slider(parent, min, max, value, intervals, lowLabel, highLabel)` | 148×48 `lv_slider`. Use ascending integer bounds, 1–64 tick intervals. For 0–15% in halves use `(parent,0,30,13,15,"0","15")`. Read `lv_slider_get_value()` on `LV_EVENT_VALUE_CHANGED`; for hardware input use `lv_slider_set_value(...,LV_ANIM_OFF)` and update the readout. |

Use `ui::icon(ui::Icon::Clock)` or `Chart`, `Question`, `Information`,
`Warning`. Each returns a persistent 24×24 indexed LVGL image. Pass `nullptr`
for no image or supply a 24×24 LVGL image source valid for the widget lifetime.
The header exports palette RGB constants (`ui::navy`, `ui::face`, etc.) for
`lv_color_hex()`, plus `ui::boldFont()` and `clippy::font()`.

### Encoding and footprint

Use UTF-8, not raw Latin-1 bytes. The 16 px regular and bold fonts include
printable ASCII, U+00A0–00FF, curly single/double quotes, en/em dashes,
bullet, ellipsis and euro. Normalize accents to NFC and substitute unsupported
characters (e.g. emoji) upstream. `fits()` checks geometry, not glyph coverage.

The included 16 px bitmap font is derived from Arimo (see Arimo-OFL.txt).
All library objects together used 65,342 bytes of code and initialized data
in the ESP32 `-Os` object-size check, before linker garbage collection.
This excludes the host, LVGL and toolchain runtime. The native LVGL 8.4
preview sampled up to 17,096 bytes of pool usage at display flush in a
64 KiB pool. The same 49,800 bytes were free before and after 60 screen
switches. Host-created controls and strings affect usage. The module draws
into LVGL's existing buffer and allocates no framebuffer.

Touch clicks are ordinary LVGL events. Map hardware button edges to
`panel.press(clippy::Key::A)` (or B/C). Call from the UI task or under the
host's LVGL lock. The panel has no polling task, global display or application
state. Hide it with `lv_obj_add_flag(panel.root, LV_OBJ_FLAG_HIDDEN)`.
Deleting the parent or `lv_obj_del(panel.root)` invalidates all handles.
