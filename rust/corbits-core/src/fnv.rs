//! FNV-1a (§3.3), which keeps an id derived from another within §1.

/// FNV-1a 64-bit of the UTF-8 bytes of `text`, as 16 lowercase hex digits.
pub fn fnv1a64(text: &str) -> String {
    let hash = text.bytes().fold(0xcbf2_9ce4_8422_2325_u64, |hash, byte| {
        (hash ^ u64::from(byte)).wrapping_mul(0x0000_0100_0000_01b3)
    });
    format!("{hash:016x}")
}

#[cfg(test)]
mod tests {
    use super::fnv1a64;

    #[test]
    fn hashes_as_the_golden_logs_do() {
        assert_eq!(fnv1a64("run-parent-summary"), "3649d67fda9b7d28");
        assert_eq!(fnv1a64("sidecar-a"), "a399857c3bf44e42");
    }
}
