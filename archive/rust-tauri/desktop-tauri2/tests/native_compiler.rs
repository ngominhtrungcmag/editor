use serde_json::{Value, json};
use std::{
    io::Write,
    process::{Command, Stdio},
};

fn invoke(request: &[u8]) -> Value {
    let scratch = tempfile::tempdir().unwrap();
    let mut child = Command::new(env!("CARGO_BIN_EXE_orbital-desktop-tauri2"))
        .arg("--orbital-native-compiler")
        .current_dir(scratch.path())
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(request).unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success(), "{}", output.status);
    serde_json::from_slice(&output.stdout).unwrap()
}

#[test]
fn packaged_entry_point_runs_native_mode_and_rejects_invalid_requests() {
    let valid = json!({"entry": "index.tsx", "sources": {
        "index.tsx": r#"export default () => <stage id="test" />"#
    }});
    let output = invoke(&serde_json::to_vec(&valid).unwrap());
    assert!(output["code"].as_str().unwrap().contains("index.tsx:test"));

    let mut invalid = valid;
    invalid["sources"]["../outside.tsx"] = json!("export default 1");
    assert!(invoke(&serde_json::to_vec(&invalid).unwrap())["error"].is_string());
    assert!(invoke(b"not json")["error"].is_string());
}

#[test]
fn packaged_compiler_validates_json_modules() {
    let mut request = json!({"entry": "index.ts", "sources": {
        "index.ts": "import cues from './cues.json'; export default () => cues;",
        "cues.json": "[42]"
    }});
    assert!(invoke(&serde_json::to_vec(&request).unwrap())["code"].is_string());

    request["edits"] = json!([]);
    let output = invoke(&serde_json::to_vec(&request).unwrap());
    assert_eq!(output["files"], json!({}));
    request["edits"] = Value::Null;

    request["sources"]["cues.json"] = json!("undefined");
    let output = invoke(&serde_json::to_vec(&request).unwrap());
    assert!(output["error"].as_str().unwrap().contains("Invalid JSON"));

    request["discover_json"] = json!(true);
    let output = invoke(&serde_json::to_vec(&request).unwrap());
    assert_eq!(output["json_imports"]["index.ts"], json!(["cues.json"]));
}
