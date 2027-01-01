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
    println!("cargo:rerun-if-changed=assets/clt-orbital.ico");

    // Embed the original CLT // ORBITAL icon and Explorer/UAC metadata. The
    // tray host, the Companion Center window and the executable all share this
    // single icon resource (resource id 1).
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        let parts: Vec<u64> = version
            .split('.')
            .map(|part| part.parse::<u16>().unwrap_or(0) as u64)
            .collect();
        let version_u64 = (parts.first().copied().unwrap_or(0) << 48)
            | (parts.get(1).copied().unwrap_or(0) << 32)
            | (parts.get(2).copied().unwrap_or(0) << 16);
        let mut resource = winresource::WindowsResource::new();
        resource.set_icon("assets/clt-orbital.ico");
        resource.set_version_info(winresource::VersionInfo::FILEVERSION, version_u64);
        resource.set_version_info(winresource::VersionInfo::PRODUCTVERSION, version_u64);
        resource.set("ProductName", "CLT // ORBITAL Companion");
        resource.set("FileDescription", "CLT // ORBITAL — Local Companion");
        resource.set("CompanyName", "CLT // ORBITAL contributors");
        resource.set("LegalCopyright", "CLT // ORBITAL contributors");
        resource.set("OriginalFilename", "clt-backend.exe");
        resource.set("InternalName", "clt-backend");
        resource.set("Comments", "Local-only Windows companion for the CLT // ORBITAL Live HUD wallpaper.");
        resource.set_language(0x0409);
        resource
            .compile()
            .expect("embed the CLT // ORBITAL icon and version metadata (requires Windows SDK rc.exe)");
    }
}
