// Utility functions used throughout the application

use chrono::{Datelike, NaiveDateTime};

/// Text for a menu item, shown as it is: the menu reads one "&" as a
/// keyboard mnemonic (and macOS drops it), so each is doubled.
pub fn menu_text(text: &str) -> String {
    text.replace('&', "&&")
}

/// "3:12", "0:05", "26:05": hours and minutes, as a clock reads them.
pub fn format_clock_hm(ms: u64) -> String {
    let minutes = ms / 60_000;
    format!("{}:{:02}", minutes / 60, minutes % 60)
}

/// Money as the app and the phone's widgets write it (USD): "$1,235" in
/// whole dollars, or "$1,234.56" `to_the_cent` (rounded down: never a cent
/// not yet earned), "~" first for an estimate.
pub fn format_dollars(cents: f64, to_the_cent: bool, estimated: bool) -> String {
    let cents = cents.max(0.0);
    let amount = if to_the_cent {
        let cents = cents.floor() as u64;
        format!("${}.{:02}", group_thousands(cents / 100), cents % 100)
    } else {
        format!("${}", group_thousands((cents / 100.0).round() as u64))
    };
    if estimated {
        format!("~{}", amount)
    } else {
        amount
    }
}

/// "1,234,567".
fn group_thousands(n: u64) -> String {
    let digits = n.to_string();
    let mut grouped = String::new();
    for (i, digit) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            grouped.push(',');
        }
        grouped.push(digit);
    }
    grouped
}

/// "1h 23m", "23m", "0m": the app's way of giving a finished time.
pub fn format_duration_words(ms: u64) -> String {
    let minutes = ms / 60_000;
    match minutes / 60 {
        0 => format!("{}m", minutes),
        hours => format!("{}h {}m", hours, minutes % 60),
    }
}

/// Whether a backup file's stamp is a real `YYYYMMDD_HHMMSS` time (in a
/// plausible year), so only TaskMint's own backups are ever pruned.
pub fn is_valid_backup_timestamp(timestamp: &str) -> bool {
    timestamp.len() == 15
        && NaiveDateTime::parse_from_str(timestamp, "%Y%m%d_%H%M%S")
            .is_ok_and(|at| (2020..=2100).contains(&at.year()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn menu_text_keeps_ampersands() {
        assert_eq!(menu_text("R&D && QA"), "R&&D &&&& QA");
        assert_eq!(menu_text("Plain"), "Plain");
    }

    #[test]
    fn formats_hours_and_minutes() {
        assert_eq!(format_clock_hm(0), "0:00");
        assert_eq!(format_clock_hm(59_999), "0:00");
        assert_eq!(format_clock_hm(90 * 60_000), "1:30");
        assert_eq!(format_clock_hm(26 * 3_600_000 + 5 * 60_000), "26:05");
    }

    #[test]
    fn formats_dollars_whole_or_to_the_cent() {
        assert_eq!(format_dollars(0.0, false, false), "$0");
        assert_eq!(format_dollars(40_049.0, false, false), "$400");
        assert_eq!(format_dollars(40_050.0, false, true), "~$401");
        assert_eq!(format_dollars(123_456_789.0, false, false), "$1,234,568");
        assert_eq!(format_dollars(40_073.9, true, false), "$400.73");
        assert_eq!(format_dollars(102_554.0, true, true), "~$1,025.54");
        assert_eq!(format_dollars(5.0, true, false), "$0.05");
        assert_eq!(format_dollars(-20.0, true, false), "$0.00");
        assert_eq!(format_dollars(100_000_000.0, true, false), "$1,000,000.00");
    }

    #[test]
    fn short_times_read_in_minutes() {
        assert_eq!(format_duration_words(0), "0m");
        assert_eq!(format_duration_words(23 * 60_000 + 59_000), "23m");
        assert_eq!(format_duration_words(2 * 3_600_000), "2h 0m");
    }

    #[test]
    fn accepts_only_real_backup_stamps() {
        assert!(is_valid_backup_timestamp("20261013_235959"));
        assert!(!is_valid_backup_timestamp("20261313_120000")); // month 13
        assert!(!is_valid_backup_timestamp("20260230_120000")); // Feb 30
        assert!(!is_valid_backup_timestamp("19991013_120000")); // too early
        assert!(!is_valid_backup_timestamp("20261013-120000"));
        assert!(!is_valid_backup_timestamp("20261013_1200"));
    }
}
