//! INK-R36: product code traces to a requirement id.

/// The version of this build.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

#[cfg(test)]
mod tests {
    use super::*;

    /// INK-R34: the first Rust release is 0.6.0, after the Node 0.5 line.
    #[test]
    fn the_first_rust_release_is_0_6_0() {
        assert_eq!(VERSION, "0.6.0");
    }
}
