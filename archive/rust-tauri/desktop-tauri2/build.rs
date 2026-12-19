fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(&["main_request"])),
    )
    .expect("failed to build the Orbital host");
}
