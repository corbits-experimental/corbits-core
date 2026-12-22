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

/// `YYYY-MM-DDTHH:MM:SS.mmmZ` for a time at or after 1970; an earlier one
/// is written as 1970 begins.
///
/// # Panics
///
/// After the year 9999, which an `IsoTime` cannot spell.
pub fn iso(time: SystemTime) -> IsoTime {
    let since = time.duration_since(UNIX_EPOCH).unwrap_or_default();
    let millis = i64::try_from(since.as_millis()).unwrap_or(i64::MAX);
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
/// digits as `Date.parse` cuts it.
pub fn instant_ms(at: &IsoTime) -> i64 {
    let text = at.as_str();
    let number = |range: std::ops::Range<usize>| text[range].parse::<i64>().unwrap_or_default();
    let fraction: String = text[19..]
        .chars()
        .filter(char::is_ascii_digit)
        .chain("000".chars())
        .take(3)
        .collect();
    let days = days_from_civil(number(0..4), number(5..7), number(8..10));
    let seconds = number(11..13) * 3600 + number(14..16) * 60 + number(17..19);
    (days * 86_400 + seconds) * 1000 + fraction.parse::<i64>().unwrap_or_default()
}

/// The instant `ms` milliseconds after 1970.
pub fn iso_ms(ms: i64) -> IsoTime {
    iso(UNIX_EPOCH + std::time::Duration::from_millis(ms.max(0).unsigned_abs()))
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
        assert_eq!(instant_ms(&iso(at)), 1_795_514_400_123);
        let leap = UNIX_EPOCH + Duration::from_secs(951_782_400);
        assert_eq!(iso(leap).as_str(), "2000-02-29T00:00:00.000Z");
    }
}
