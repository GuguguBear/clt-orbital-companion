use std::path::Path;

fn main() {
    // Keep the native backend's advertised version tied to the repository's
    // single version source. Cargo.toml is bumped together with package.json.
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    let package_path = manifest.join("../../package.json");
    println!("cargo:rerun-if-changed={}", package_path.display());
    let version = std::fs::read_to_string(&package_path)
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|json| json.get("version").and_then(|value| value.as_str()).map(str::to_owned))
        .unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_owned());
    println!("cargo:rustc-env=CLT_APP_VERSION={version}");
}

