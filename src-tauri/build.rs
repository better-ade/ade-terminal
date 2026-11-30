fn main() {
    // Story AV1: the `test` feature (mock runtime) puts Tauri's Windows
    // dialog code into the lib's unit-test binary, which imports
    // TaskDialogIndirect from Common Controls v6. tauri-build embeds its app
    // manifest only into bin targets (embed-resource's `rustc-link-arg-bins`),
    // so on Windows the test binary loaded comctl32 v5 and exited with
    // STATUS_ENTRYPOINT_NOT_FOUND before any test ran. The same manifest is
    // therefore embedded by the MSVC linker into every target instead, the
    // way Tauri does for its own tests (tauri/build.rs,
    // `embed_manifest_for_tests`), and tauri-build's copy is turned off so
    // the binary does not end up with two manifests.
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let target_env = std::env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();
    if target_os == "windows" && target_env == "msvc" {
        let manifest = std::path::Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap())
            .join("windows-app-manifest.xml");
        println!("cargo:rerun-if-changed={}", manifest.display());
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
        let windows = tauri_build::WindowsAttributes::new_without_app_manifest();
        tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows))
            .expect("failed to run tauri-build");
    } else {
        tauri_build::build();
    }
}
