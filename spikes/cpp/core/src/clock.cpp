#include "corbits/clock.hpp"

#include "corbits/shape.hpp"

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

std::optional<std::int64_t> instant_ms(std::string_view iso) {
  if (!shape::is_time(iso)) return std::nullopt;
  auto digits = [&](std::size_t at, std::size_t n) {
    std::int64_t v = 0;
    for (auto c : iso.substr(at, n)) v = v * 10 + (c - '0');
    return v;
  };
  auto month = digits(5, 2), day = digits(8, 2);
  // The inverse of the above: a civil date to days, its year begun in March.
  auto y = digits(0, 4) - (month <= 2 ? 1 : 0);
  auto era = (y >= 0 ? y : y - 399) / 400;
  auto yoe = y - era * 400;
  auto doy = (153 * (month + (month > 2 ? -3 : 9)) + 2) / 5 + day - 1;
  auto doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
  auto days = era * 146097 + doe - 719468;
  std::int64_t ms = 0, unit = 100;
  constexpr std::size_t kFraction = 20;
  for (auto i = kFraction; i < kFraction + 3 && i + 1 < iso.size(); ++i, unit /= 10) ms += (iso[i] - '0') * unit;
  return days * 86400000 + digits(11, 2) * 3600000 + digits(14, 2) * 60000 + digits(17, 2) * 1000 + ms;
}

}  // namespace corbits
