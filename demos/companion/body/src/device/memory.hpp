// What a device has left of its RAM, said in the serial log.
#pragma once

#include <string_view>

namespace pip::device {

// Free and largest free block, internal and PSRAM, the least internal RAM
// ever free since boot, what LVGL's pool holds and the most it was found
// holding (`sample_lvgl`), and the least
// stack the asking task and each of the body's own tasks has had left:
// what the sizes in platformio.ini, lv_conf.h and main.cpp were chosen
// from.
void say_memory(std::string_view when);

// LVGL's pool as it is now, on the loop's task, which draws: the most it
// has held, said by `say_memory`, is the most any of these found.
void sample_lvgl();

}  // namespace pip::device
