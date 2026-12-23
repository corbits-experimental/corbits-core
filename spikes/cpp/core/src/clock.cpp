#include "corbits/clock.hpp"

namespace corbits {

std::string iso_time(std::int64_t ms) {
  // Days to a civil date (Hinnant's algorithm), so no C time functions.
  auto days = ms / 86400000;
  auto in_day = ms % 86400000;
  auto z = days + 719468;
  auto era = z / 146097;
  auto doe = z - era * 146097;
  auto yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
  auto doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
  auto mp = (5 * doy + 2) / 153;
  auto d = doy - (153 * mp + 2) / 5 + 1;
  auto m = mp < 10 ? mp + 3 : mp - 9;
  auto y = yoe + era * 400 + (m <= 2 ? 1 : 0);
  auto two = [](std::int64_t v) { return std::string(v < 10 ? "0" : "") + std::to_string(v); };
  auto three = [&](std::int64_t v) { return std::string(v < 100 ? "0" : "") + two(v); };
  return std::to_string(y) + "-" + two(m) + "-" + two(d) + "T" + two(in_day / 3600000) + ":" +
         two(in_day / 60000 % 60) + ":" + two(in_day / 1000 % 60) + "." + three(in_day % 1000) + "Z";
}

}  // namespace corbits
