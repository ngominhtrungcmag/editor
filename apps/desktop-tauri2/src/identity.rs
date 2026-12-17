pub const SCHEME: &str = if cfg!(feature = "electron-cutover") {
    "diffusion"
} else {
    "orbital-tauri2"
};

pub const MCP_NAME: &str = if cfg!(feature = "electron-cutover") {
    "diffusion"
} else if cfg!(feature = "packaged-smoke") {
    "orbital-smoke"
} else {
    "orbital"
};

pub fn is_protocol_link(url: &str) -> bool {
    url.strip_prefix(SCHEME)
        .is_some_and(|rest| rest.starts_with("://"))
}

#[cfg(feature = "electron-cutover")]
pub const CUTOVER_BUNDLE_ID: &str = "studio.diffusion.editor";
