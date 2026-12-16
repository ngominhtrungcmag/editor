use crate::scoped_fs::Result;
use objc2_app_kit::NSWorkspace;
use objc2_foundation::NSString;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    path::Path,
    process::{Command, Stdio},
};

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Editor {
    Vscode,
    Cursor,
    Zed,
}

impl Editor {
    fn info(self) -> (&'static str, &'static str, &'static str) {
        match self {
            Self::Vscode => ("vscode", "VS Code", "com.microsoft.VSCode"),
            Self::Cursor => ("cursor", "Cursor", "com.todesktop.230313mzl4w4u92"),
            Self::Zed => ("zed", "Zed", "dev.zed.Zed"),
        }
    }

    fn installed(self, workspace: &NSWorkspace) -> bool {
        workspace
            .URLForApplicationWithBundleIdentifier(&NSString::from_str(self.info().2))
            .and_then(|url| url.path())
            .is_some_and(|path| Path::new(&path.to_string()).is_dir())
    }

    pub fn open(self, dir: &Path) -> Result<Value> {
        let (_, label, bundle_id) = self.info();
        if !self.installed(&NSWorkspace::sharedWorkspace()) {
            return Err(format!("{label} is no longer available.").into());
        }
        if !open_command(bundle_id, dir).status()?.success() {
            return Err(format!("Could not open the project in {label}.").into());
        }
        Ok(Value::Null)
    }
}

pub fn installed() -> Value {
    let workspace = NSWorkspace::sharedWorkspace();
    Value::Array(
        [Editor::Vscode, Editor::Cursor, Editor::Zed]
            .into_iter()
            .filter(|editor| editor.installed(&workspace))
            .map(|editor| {
                let (id, label, _) = editor.info();
                json!({ "id": id, "label": label })
            })
            .collect(),
    )
}

fn open_command(bundle_id: &str, dir: &Path) -> Command {
    let mut command = Command::new("/usr/bin/open");
    command
        .args(["-b", bundle_id, "--"])
        .arg(dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    command
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_supported_ids_and_passes_the_path_as_one_argument() {
        assert!(serde_json::from_value::<Editor>(json!("com.apple.Terminal")).is_err());
        let editor: Editor = serde_json::from_value(json!("cursor")).unwrap();
        let path = Path::new("/Example Project/Source");
        let command = open_command(editor.info().2, path);
        assert_eq!(command.get_program(), "/usr/bin/open");
        assert_eq!(
            command.get_args().collect::<Vec<_>>(),
            [
                "-b",
                "com.todesktop.230313mzl4w4u92",
                "--",
                path.to_str().unwrap()
            ]
        );
    }
}
