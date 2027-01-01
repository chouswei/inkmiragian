//! INK-R36: product code traces to a requirement id.

/// The version of this build. Cargo.toml is kept equal to the repository's package.json (a test checks it).
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_matches_package_json() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../package.json");
        let pkg: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        assert_eq!(pkg["version"].as_str(), Some(VERSION));
    }
}
