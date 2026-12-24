//! Time as the protocol spells it (§2.1): `Date.prototype.toISOString`.

use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::event::IsoTime;

/// What stamps an event's `at`.
pub type Clock = Arc<dyn Fn() -> IsoTime + Send + Sync>;

/// The clock of the machine the executor runs on.
pub fn system_clock() -> Clock {
    Arc::new(|| iso(SystemTime::now()))
}

/// The last instant an `IsoTime` spells, `9999-12-31T23:59:59.999Z`.
const LAST_MS: i64 = 253_402_300_799_999;

/// `YYYY-MM-DDTHH:MM:SS.mmmZ`, for a time from 1970 to the end of the year
/// 9999; an earlier or a later one is written as the nearest of the two.
pub fn iso(time: SystemTime) -> IsoTime {
    let since = time.duration_since(UNIX_EPOCH).unwrap_or_default();
    iso_ms(i64::try_from(since.as_millis()).unwrap_or(i64::MAX))
}

/// The instant `ms` milliseconds after 1970, bounded as `iso` bounds it.
#[allow(
    clippy::missing_panics_doc,
    reason = "every bounded instant is spelled"
)]
pub fn iso_ms(ms: i64) -> IsoTime {
    let millis = ms.clamp(0, LAST_MS);
    let (days, ms) = (millis.div_euclid(86_400_000), millis.rem_euclid(86_400_000));
    let (year, month, day) = civil_from_days(days);
    let text = format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        ms / 3_600_000,
        ms / 60_000 % 60,
        ms / 1000 % 60,
        ms % 1000
    );
    IsoTime::new(text).expect("formatted as an IsoTime")
}

/// Howard Hinnant's days-to-civil: the proleptic Gregorian date of a day
/// counted from 1970-01-01.
fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

/// The inverse of `civil_from_days`.
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let yoe = year.rem_euclid(400);
    let shifted = if month > 2 { month - 3 } else { month + 9 };
    let doy = (153 * shifted + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// The milliseconds since 1970 of an instant, its fraction cut to three
/// digits, or `None` for text that names none, such as month 13. It reads
/// what JavaScript's `Date.parse` does: a day past its month's end is one of
/// the next month, and 24:00:00 the next midnight.
pub fn instant_ms(at: &IsoTime) -> Option<i64> {
    let text = at.as_str();
    let number = |range: std::ops::Range<usize>| text[range].parse::<i64>().unwrap_or_default();
    let fraction: String = text[19..]
        .chars()
        .filter(char::is_ascii_digit)
        .chain("000".chars())
        .take(3)
        .collect();
    let ms = fraction.parse::<i64>().unwrap_or_default();
    let (month, day) = (number(5..7), number(8..10));
    let (hour, minute, second) = (number(11..13), number(14..16), number(17..19));
    let has_fraction = text[19..].bytes().any(|b| matches!(b, b'1'..=b'9'));
    let is_midnight = hour == 24 && (minute, second) == (0, 0) && !has_fraction;
    let is_time = (hour < 24 || is_midnight) && minute < 60 && second < 60;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) || !is_time {
        return None;
    }
    let days = days_from_civil(number(0..4), month, day);
    let seconds = hour * 3600 + minute * 60 + second;
    Some((days * 86_400 + seconds) * 1000 + ms)
}

/// Whether the instant is written as the day and hour it is: neither
/// 30 February nor 24:00, which readers differ on.
pub fn is_day_and_hour(at: &IsoTime) -> bool {
    let read = instant_ms(at).map(iso_ms);
    let hour = "yyyy-mm-ddThh".len();
    read.is_some_and(|read| read.as_str()[..hour] == at.as_str()[..hour])
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    #[test]
    fn writes_times_as_javascript_does() {
        let at = UNIX_EPOCH + Duration::from_millis(1_795_514_400_123);
        assert_eq!(iso(at).as_str(), "2026-11-24T10:00:00.123Z");
        assert_eq!(iso(UNIX_EPOCH).as_str(), "1970-01-01T00:00:00.000Z");
        assert_eq!(instant_ms(&iso(at)), Some(1_795_514_400_123));
        let leap = UNIX_EPOCH + Duration::from_secs(951_782_400);
        assert_eq!(iso(leap).as_str(), "2000-02-29T00:00:00.000Z");
    }

    #[test]
    fn writes_the_last_instant_for_any_past_it() {
        for ms in [LAST_MS, LAST_MS + 1, i64::MAX] {
            assert_eq!(iso_ms(ms).as_str(), "9999-12-31T23:59:59.999Z");
        }
        assert_eq!(instant_ms(&iso_ms(i64::MAX)), Some(LAST_MS));
        assert_eq!(iso_ms(i64::MIN), iso(UNIX_EPOCH));
    }

    #[test]
    fn reads_an_instant_as_date_parse_does() {
        let ms = |text: &str| instant_ms(&IsoTime::new(text).unwrap());
        assert_eq!(ms("2026-02-30T00:00:00Z"), ms("2026-03-02T00:00:00Z"));
        assert_eq!(ms("2026-12-31T24:00:00Z"), ms("2027-01-01T00:00:00Z"));
        for none in [
            "2026-13-01T00:00:00Z",
            "2026-01-32T00:00:00Z",
            "2026-00-01T00:00:00Z",
            "2026-01-01T24:00:01Z",
            "2026-01-01T24:00:00.0001Z",
            "2026-01-01T00:60:00Z",
            "2026-01-01T00:00:60Z",
        ] {
            assert_eq!(ms(none), None, "{none}");
        }
    }
}
