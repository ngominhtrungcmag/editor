#![cfg(any(target_os = "macos", target_os = "linux"))]

#[path = "../src/migration.rs"]
mod migration;

use migration::{Outcome, Problem, prepare};
use serde_json::{Value, json};
use std::{
    fs::{self, File, FileTimes, OpenOptions},
    io::Write,
    os::unix::fs::{MetadataExt, PermissionsExt, symlink},
    path::{Path, PathBuf},
    time::{Duration, UNIX_EPOCH},
};

const CHAT: &str = "agent-chat/chats/fixture-chat";
const EVENT: &str = "agent-chat/chats/fixture-chat/events.jsonl";
const META: &str = "agent-chat/chats/fixture-chat/meta.json";
const RECOVERY: &str = "fal-recovery/34acfcff-da78-497e-8360-a8d043334008.json";

struct Fixture {
    root: tempfile::TempDir,
    source: PathBuf,
    staging: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let base = root.path().canonicalize().unwrap();
        let source = base.join("source");
        let staging = base.join("staging");
        for dir in [&source, &staging] {
            fs::create_dir(dir).unwrap();
            chmod(dir, 0o700);
        }
        Self {
            root,
            source,
            staging,
        }
    }

    fn snapshot(&self) -> PathBuf {
        self.staging.join("migration-v1")
    }

    fn chat(&self) {
        put(
            &self.source,
            META,
            json!({
                "id": "fixture-chat", "projectId": "fixture-draft", "cwd": "/fixture/project",
                "title": "Fixture", "harness": "codex", "model": "fixture", "status": "idle",
                "createdAt": 1, "updatedAt": 2, "resume": { "threadId": "fixture-resume" }
            })
            .to_string(),
        );
        put(
            &self.source,
            EVENT,
            b"{\"type\":\"turn.completed\",\"turnId\":\"fixture\",\"status\":\"completed\"}\n",
        );
    }

    fn prepare(&self) -> migration::Report {
        prepare(&self.source, &self.staging).unwrap()
    }

    fn assert_clean(&self) {
        let names: Vec<_> = self
            .staging
            .read_dir()
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(names, ["migration-v1"]);
    }
}

fn chmod(path: &Path, mode: u32) {
    fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap();
}

fn put(root: &Path, path: &str, bytes: impl AsRef<[u8]>) {
    let path = root.join(path);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, bytes).unwrap();
    chmod(&path, 0o600);
}

fn private_dirs(root: &Path) {
    for entry in root.read_dir().unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            chmod(&path, 0o700);
            private_dirs(&path);
        }
    }
}

fn fifo(path: &Path) {
    let path = std::ffi::CString::new(path.as_os_str().as_encoded_bytes()).unwrap();
    // The NUL-terminated path lives through this call.
    assert_eq!(unsafe { libc::mkfifo(path.as_ptr(), 0o600) }, 0);
}

#[test]
fn publishes_private_snapshot_and_repeats_byte_for_byte() {
    let fx = Fixture::new();
    fx.chat();
    put(&fx.source, "ai-source.json", br#"{ "source": "byok" }"#);
    put(&fx.source, "credentials.json", "ignore");
    put(&fx.source, "agent-chat/config.json", "ignore");
    put(&fx.source, "agent-chat/disabled-agents/codex", b"");
    put(
        &fx.source,
        "Drafts/fixture-draft/package.json",
        br#"{"projectId":"fixture-draft","main":"index.tsx"}"#,
    );
    put(
        &fx.source,
        "Drafts/fixture-draft/index.tsx",
        "export default () => null;",
    );
    put(
        &fx.source,
        "Drafts/fixture-draft/assets/image.png",
        b"fixture media",
    );
    put(&fx.source, "Drafts/fixture-draft/.env", "ignore");
    put(
        &fx.source,
        "Drafts/fixture-draft/assets/private.pem",
        "ignore",
    );
    put(&fx.source, RECOVERY, json!({
        "version": 1, "id": "byok:34acfcff-da78-497e-8360-a8d043334008",
        "source": "desktop", "model": "fixture", "createdAt": 1,
        "target": {"kind":"library","projectId":"fixture-draft","projectDir":"/fixture/project","path":null},
        "ref": null, "files": null
    }).to_string());
    let report = fx.prepare();
    assert_eq!(report.outcome, Outcome::Published);
    assert!(report.missing.is_empty());
    assert!(report.skipped.is_empty());
    assert_eq!(
        fs::read(
            fx.snapshot()
                .join("prepared/agent-chat/disabled-agents/codex")
        )
        .unwrap(),
        b""
    );

    let snapshot = fx.snapshot();
    let backup = snapshot.join("backup");
    let prepared = snapshot.join("prepared");
    assert_eq!(fs::read(prepared.join("byok-mode")).unwrap(), b"byok");
    for path in [
        "ai-source.json",
        META,
        EVENT,
        "Drafts/fixture-draft/package.json",
        "Drafts/fixture-draft/index.tsx",
        "Drafts/fixture-draft/assets/image.png",
        RECOVERY,
    ] {
        assert_eq!(
            fs::read(backup.join(path)).unwrap(),
            fs::read(fx.source.join(path)).unwrap()
        );
        assert_eq!(backup.join(path).metadata().unwrap().mode() & 0o777, 0o600);
    }
    assert_eq!(
        fs::read(prepared.join(EVENT)).unwrap(),
        fs::read(fx.source.join(EVENT)).unwrap()
    );
    let prepared_meta: Value =
        serde_json::from_slice(&fs::read(prepared.join(META)).unwrap()).unwrap();
    assert!(prepared_meta.get("resume").is_none());
    assert_eq!(prepared_meta["projectId"], "fixture-draft");
    for path in [
        "Drafts",
        "fal-recovery",
        "credentials.json",
        "agent-chat/config.json",
    ] {
        assert!(!prepared.join(path).exists());
    }
    for path in [
        "credentials.json",
        "agent-chat/config.json",
        "Drafts/fixture-draft/.env",
        "Drafts/fixture-draft/assets/private.pem",
    ] {
        assert!(!backup.join(path).exists());
    }
    for dir in [&snapshot, &backup, &prepared, &prepared.join(CHAT)] {
        assert_eq!(dir.metadata().unwrap().mode() & 0o777, 0o700);
    }

    let inode = prepared.join(META).metadata().unwrap().ino();
    assert_eq!(fx.prepare().outcome, Outcome::Duplicate);
    assert_eq!(prepared.join(META).metadata().unwrap().ino(), inode);
    put(&fx.source, "ai-source.json", br#"{"source":"cloud"}"#);
    assert_eq!(
        fx.prepare().outcome,
        Outcome::Conflict(vec![
            "migration-v1/backup/ai-source.json".into(),
            "migration-v1/prepared/byok-mode".into()
        ])
    );
    assert_eq!(fs::read(prepared.join("byok-mode")).unwrap(), b"byok");
    fx.assert_clean();
}

#[test]
fn preserves_a_partial_chat_and_reports_relative_conflicts() {
    let fx = Fixture::new();
    fx.chat();
    let snapshot = fx.snapshot();
    let partial = format!("prepared/{EVENT}");
    put(&snapshot, &partial, b"existing different events");
    private_dirs(&fx.staging);

    let Outcome::Conflict(conflicts) = fx.prepare().outcome else {
        panic!("expected conflict")
    };
    assert!(conflicts.contains(&PathBuf::from("migration-v1/backup")));
    assert!(conflicts.contains(&Path::new("migration-v1").join(&partial)));
    assert!(conflicts.contains(&Path::new("migration-v1/prepared").join(META)));
    assert_eq!(
        fs::read(snapshot.join(&partial)).unwrap(),
        b"existing different events"
    );
    assert!(!snapshot.join("prepared").join(META).exists());
    assert!(!snapshot.join("backup").exists());
    fx.assert_clean();
}

#[test]
fn compares_existing_snapshot_without_writing_to_staging() {
    let fx = Fixture::new();
    fx.chat();
    assert_eq!(fx.prepare().outcome, Outcome::Published);
    let snapshot = fx.snapshot();
    put(&snapshot, "backup/extra", b"unexpected");
    fs::remove_file(snapshot.join("backup").join(META)).unwrap();
    put(&snapshot, &format!("prepared/{EVENT}"), b"{");
    File::open(&fx.staging)
        .unwrap()
        .set_times(FileTimes::new().set_modified(UNIX_EPOCH + Duration::from_secs(1)))
        .unwrap();
    let modified = fx.staging.metadata().unwrap().modified().unwrap();
    assert_eq!(
        fx.prepare().outcome,
        Outcome::Conflict(
            [
                format!("migration-v1/backup/{META}"),
                "migration-v1/backup/extra".into(),
                format!("migration-v1/prepared/{EVENT}"),
            ]
            .map(PathBuf::from)
            .into()
        )
    );
    assert_eq!(fx.staging.metadata().unwrap().modified().unwrap(), modified);
    assert_eq!(
        fs::read(snapshot.join("prepared").join(EVENT)).unwrap(),
        b"{"
    );
    fx.assert_clean();
}

#[test]
fn preserves_draft_masks_and_reports_missing_local_asset_sources() {
    let fx = Fixture::new();
    put(
        &fx.source,
        "Drafts/masks/package.json",
        br#"{"projectId":"masks","main":"index.tsx"}"#,
    );
    put(&fx.source, "Drafts/masks/index.tsx", "export default null;");
    put(&fx.source, "Drafts/masks/assets/subject.mask", "mask bytes");
    put(
        &fx.source,
        "Drafts/masks/assets/frames/0001.png",
        "frame bytes",
    );
    put(&fx.source, "Drafts/masks/assets/excluded.pem", "excluded");
    fifo(&fx.source.join("Drafts/outside.png"));
    let manifest = r#"
version: 1
assets:
  - { path: editor/mask, source: ./assets/subject.mask }
  - { path: editor/sequence, type: SEQUENCE, source: ./assets/frames }
  - { path: editor/missing-sequence, type: SEQUENCE, source: assets/no-frames }
  - { path: editor/file-as-sequence, type: SEQUENCE, source: assets/subject.mask }
  - { path: editor/photo, source: "assets/missing image.png" }
  - { path: editor/duplicate, source: "./assets/missing image.png" }
  - { path: editor/excluded, source: assets/excluded.pem }
  - { path: editor/device, source: ../outside.png }
  - { path: editor/remote, source: "https://example.invalid/photo.png" }
  - { path: editor/absolute, source: /outside/photo.png }
  - { path: editor/windows, source: 'C:\outside\photo.png' }
"#;
    put(&fx.source, "Drafts/masks/assets.yml", manifest);

    for outcome in [Outcome::Published, Outcome::Duplicate] {
        let report = fx.prepare();
        assert_eq!(report.outcome, outcome);
        assert!(
            report
                .skipped
                .contains(&PathBuf::from("Drafts/outside.png"))
        );
        assert!(
            report
                .missing
                .iter()
                .filter(|path| path.starts_with("Drafts"))
                .eq([
                    Path::new("Drafts/masks/assets/excluded.pem"),
                    Path::new("Drafts/masks/assets/missing image.png"),
                    Path::new("Drafts/masks/assets/no-frames"),
                    Path::new("Drafts/masks/assets/subject.mask"),
                ])
        );
    }
    let archived = fx.snapshot().join("backup/Drafts/masks");
    assert_eq!(
        fs::read(archived.join("assets/subject.mask")).unwrap(),
        b"mask bytes"
    );
    assert_eq!(
        fs::read_to_string(archived.join("assets.yml")).unwrap(),
        manifest
    );
    assert!(!archived.join("assets/excluded.pem").exists());
    assert!(archived.join("assets/frames/0001.png").is_file());
}

#[test]
fn archives_only_safely_referenced_draft_json_modules() {
    let fx = Fixture::new();
    let draft = fx.source.join("Drafts/fixture-draft");
    put(
        &draft,
        "package.json",
        br#"{"projectId":"fixture-draft","main":"index.tsx"}"#,
    );
    put(
        &draft,
        "index.tsx",
        r#"
        import cues from "./c\u0075es.json";
        import "./nested/scene";
        import "./data/missing.json";
        import "./credentials.json";
        import "./secrets/key.json";
        import "../outside.json";
        import "/outside.json";
        import "package/external.json";
        // import "./unrelated.json";
        export default cues;
    "#,
    );
    put(
        &draft,
        "nested/scene.ts",
        r#"export { default } from "../data/colors.json";"#,
    );
    for path in [
        "cues.json",
        "data/colors.json",
        "unrelated.json",
        "credentials.json",
        "secrets/key.json",
        "../outside.json",
    ] {
        put(&draft, path, b"[1, 2]\n");
    }
    for outcome in [Outcome::Published, Outcome::Duplicate] {
        let report = fx.prepare();
        assert_eq!(report.outcome, outcome);
        assert!(
            report
                .missing
                .iter()
                .filter(|path| path.starts_with("Drafts"))
                .eq([Path::new("Drafts/fixture-draft/data/missing.json")])
        );
    }
    let archived = fx.snapshot().join("backup/Drafts/fixture-draft");
    for path in ["cues.json", "data/colors.json"] {
        assert_eq!(fs::read(archived.join(path)).unwrap(), b"[1, 2]\n");
    }
    for path in [
        "unrelated.json",
        "credentials.json",
        "secrets",
        "data/missing.json",
        "../outside.json",
    ] {
        assert!(!archived.join(path).exists());
    }
}

#[test]
fn rejects_valid_json_missing_reducer_fields() {
    let fx = Fixture::new();
    fx.chat();
    for event in [
        r#"{"type":"turn.started","turnId":"turn"}"#,
        r#"{"type":"turn.completed","status":null}"#,
        r#"{"type":"item.started","item":{"kind":"assistant","text":"partial"}}"#,
        r#"{"type":"item.completed"}"#,
        r#"{"type":"item.completed","item":{"id":"item","kind":"assistant"}}"#,
        r#"{"type":"item.delta","itemId":"item","text":42}"#,
        r#"{"type":"request.opened","request":{}}"#,
        r#"{"type":"request.resolved"}"#,
        r#"{"type":"chat.updated","chat":null}"#,
    ] {
        put(&fx.source, EVENT, event);
        let error = prepare(&fx.source, &fx.staging).unwrap_err();
        assert_eq!(error.path, Path::new(EVENT), "{event}");
        assert_eq!(error.problem, Problem::Corrupt, "{event}");
    }
    assert_eq!(fx.staging.read_dir().unwrap().count(), 0);
}

#[test]
fn reports_torn_tail_and_prepares_only_complete_events() {
    let fx = Fixture::new();
    fx.chat();
    let prefix = fs::read(fx.source.join(EVENT)).unwrap();
    let mut raw = prefix.clone();
    raw.extend_from_slice(b"{\"type\":\"item.completed\",\"item\":{\"id\":\"item\",\"kind\":\"assistant\",\"text\":\"\xf0\x9f");
    put(&fx.source, EVENT, &raw);
    for outcome in [Outcome::Published, Outcome::Duplicate] {
        let report = fx.prepare();
        assert_eq!(report.outcome, outcome);
        assert_eq!(report.skipped, [PathBuf::from(EVENT)]);
        assert_eq!(
            fs::read(fx.snapshot().join("backup").join(EVENT)).unwrap(),
            raw
        );
        assert_eq!(
            fs::read(fx.snapshot().join("prepared").join(EVENT)).unwrap(),
            prefix
        );
        assert_eq!(fs::read(fx.source.join(EVENT)).unwrap(), raw);
    }
    raw.pop();
    put(&fx.source, EVENT, &raw);
    let report = fx.prepare();
    assert_eq!(
        report.outcome,
        Outcome::Conflict(vec![Path::new("migration-v1/backup").join(EVENT)])
    );
    assert_eq!(report.skipped, [PathBuf::from(EVENT)]);
}

#[test]
fn preserves_js_chat_strings_while_removing_resume_and_rejecting_invalid_json() {
    let fx = Fixture::new();
    let meta = r#"{
        "id":"fixture-chat","projectId":"fixture-draft","cwd":"/fixture/project",
        "title":"🎬 \uD83D \uDE00 \uD83D\uDE00 \\uD83D","harness":"codex","model":"fixture",
        "createdAt":1,"updatedAt":2,"status":"idle","resume":{"threadId":"one"},
        "r\u0065sume":{"threadId":"two"}, "\uDFFF":"retained", "extra":{"resume":"retained"}
    }"#;
    let events = r#"{"type":"item.delta","itemId":"fixture","text":"🎬 \uD83D \uDE00 \uD83D\uDE00 \\uD83D"}"#;
    put(&fx.source, META, meta);
    for invalid in [
        format!("{events}\n{{\"type\":\"item.delta\",\"delta\":\"\\uD800\\q\"}}"),
        format!("{events},"),
        r#"{"type":"item.delta\uD800","delta":"fixture"}"#.into(),
    ] {
        put(&fx.source, EVENT, invalid);
        let error = prepare(&fx.source, &fx.staging).unwrap_err();
        assert_eq!(error.path, Path::new(EVENT));
        assert_eq!(error.problem, Problem::Corrupt);
    }
    put(&fx.source, EVENT, events);
    put(&fx.source, META, format!("{meta}{{}}"));
    let error = prepare(&fx.source, &fx.staging).unwrap_err();
    assert_eq!(error.path, Path::new(META));
    assert_eq!(error.problem, Problem::Corrupt);
    assert_eq!(fx.staging.read_dir().unwrap().count(), 0);

    put(&fx.source, META, meta);
    assert_eq!(fx.prepare().outcome, Outcome::Published);
    let snapshot = fx.snapshot();
    assert_eq!(
        fs::read_to_string(snapshot.join("backup").join(META)).unwrap(),
        meta
    );
    assert_eq!(
        fs::read_to_string(snapshot.join("backup").join(EVENT)).unwrap(),
        events
    );
    let prepared_events = snapshot.join("prepared").join(EVENT);
    assert_eq!(
        fs::read_to_string(&prepared_events).unwrap(),
        format!("{events}\n")
    );
    let prepared = fs::read_to_string(snapshot.join("prepared").join(META)).unwrap();
    assert!(prepared.contains(r#""title":"🎬 \uD83D \uDE00 \uD83D\uDE00 \\uD83D""#));
    assert!(prepared.contains(r#""\uDFFF":"retained""#));
    assert!(prepared.contains(r#""extra":{"resume":"retained"}"#));
    assert!(!prepared.contains("threadId"));
    assert_eq!(fx.prepare().outcome, Outcome::Duplicate);

    let next = r#"{"type":"item.delta","itemId":"fixture","text":"next"}"#;
    writeln!(
        OpenOptions::new()
            .append(true)
            .open(&prepared_events)
            .unwrap(),
        "{next}"
    )
    .unwrap();
    assert_eq!(
        fs::read_to_string(&prepared_events)
            .unwrap()
            .lines()
            .collect::<Vec<_>>(),
        [events, next]
    );
}

#[test]
fn reports_missing_and_rejects_corruption_without_publication() {
    let fx = Fixture::new();
    assert_eq!(
        fx.prepare().missing,
        ["ai-source.json", "agent-chat", "Drafts", "fal-recovery"].map(PathBuf::from)
    );

    let fx = Fixture::new();
    put(&fx.source, "ai-source.json", b"{ invalid");
    let error = prepare(&fx.source, &fx.staging).unwrap_err();
    assert_eq!(error.path, Path::new("ai-source.json"));
    assert_eq!(error.problem, Problem::Corrupt);
    put(&fx.source, "ai-source.json", b"{\"source\":\"cloud\"}");
    fx.chat();
    put(&fx.source, EVENT, "broken line");
    let error = prepare(&fx.source, &fx.staging).unwrap_err();
    assert_eq!(error.path, Path::new(EVENT));
    assert_eq!(error.problem, Problem::Corrupt);
    fs::remove_file(fx.source.join(META)).unwrap();
    let error = prepare(&fx.source, &fx.staging).unwrap_err();
    assert_eq!(error.path, Path::new(META));
    assert_eq!(error.problem, Problem::Missing);
    assert_eq!(fx.staging.read_dir().unwrap().count(), 0);
}

#[test]
fn prepares_default_electron_profile_without_relaxing_private_staging() {
    let fx = Fixture::new();
    chmod(&fx.source, 0o755);
    put(&fx.source, "ai-source.json", br#"{"source":"cloud"}"#);
    chmod(&fx.source.join("ai-source.json"), 0o644);
    chmod(&fx.staging, 0o755);
    assert_eq!(
        prepare(&fx.source, &fx.staging).unwrap_err().problem,
        Problem::Permission
    );
    chmod(&fx.staging, 0o700);
    assert_eq!(fx.prepare().outcome, Outcome::Published);
    assert_eq!(
        fs::metadata(&fx.source).unwrap().permissions().mode() & 0o777,
        0o755
    );
}

#[test]
fn rejects_nonprivate_overlapping_and_symlinked_roots() {
    let fx = Fixture::new();
    assert_eq!(
        prepare(&fx.source, &fx.source).unwrap_err().problem,
        Problem::Overlap
    );
    let nested = fx.source.join("nested");
    fs::create_dir(&nested).unwrap();
    chmod(&nested, 0o700);
    assert_eq!(
        prepare(&fx.source, &nested).unwrap_err().problem,
        Problem::Overlap
    );
    assert_eq!(
        prepare(&nested, &fx.source).unwrap_err().problem,
        Problem::Overlap
    );
    let alias = fx.source.parent().unwrap().join("alias");
    symlink(&fx.source, &alias).unwrap();
    assert_eq!(
        prepare(&alias, &fx.staging).unwrap_err().problem,
        Problem::Unsafe
    );
    assert_eq!(
        prepare(&fx.staging, &alias.join("nested"))
            .unwrap_err()
            .problem,
        Problem::Unsafe
    );
    chmod(&fx.source, 0o775);
    assert_eq!(
        prepare(&fx.source, &fx.staging).unwrap_err().problem,
        Problem::Permission
    );
    chmod(&fx.source, 0o700);
    chmod(&fx.staging, 0o500);
    assert_eq!(
        prepare(&fx.source, &fx.staging).unwrap_err().problem,
        Problem::Permission
    );
    chmod(&fx.staging, 0o700);
    put(&fx.source, "ai-source.json", br#"{"source":"cloud"}"#);
    chmod(&fx.source.join("ai-source.json"), 0o000);
    assert_eq!(
        prepare(&fx.source, &fx.staging).unwrap_err().problem,
        Problem::Permission
    );
    assert_eq!(fx.staging.read_dir().unwrap().count(), 0);
}

#[test]
fn never_follows_links_or_opens_pipes_on_either_side() {
    let fx = Fixture::new();
    let external = fx.root.path().join("external");
    fs::write(&external, b"outside").unwrap();
    put(&fx.source, "ai-source.json", br#"{"source":"cloud"}"#);
    symlink(&external, fx.snapshot()).unwrap();
    assert_eq!(
        fx.prepare().outcome,
        Outcome::Conflict(vec!["migration-v1".into()])
    );
    fs::remove_file(fx.snapshot()).unwrap();
    fifo(&fx.snapshot());
    assert_eq!(
        fx.prepare().outcome,
        Outcome::Conflict(vec!["migration-v1".into()])
    );
    fs::remove_file(fx.snapshot()).unwrap();
    assert_eq!(fx.prepare().outcome, Outcome::Published);
    let target = fx.snapshot().join("prepared/byok-mode");
    fs::remove_file(&target).unwrap();
    fifo(&target);
    assert_eq!(
        fx.prepare().outcome,
        Outcome::Conflict(vec!["migration-v1/prepared/byok-mode".into()])
    );
    assert_eq!(fs::read(external).unwrap(), b"outside");
    fx.assert_clean();
}

#[test]
fn concurrent_preparations_publish_once() {
    let fx = Fixture::new();
    fx.chat();
    std::thread::scope(|scope| {
        let a = scope.spawn(|| fx.prepare().outcome);
        let b = scope.spawn(|| fx.prepare().outcome);
        let outcomes = [a.join().unwrap(), b.join().unwrap()];
        assert!(outcomes.contains(&Outcome::Published));
        assert!(outcomes.contains(&Outcome::Duplicate));
    });
    fx.assert_clean();
}

#[test]
fn rejects_a_draft_entry_escape_and_non_v1_recovery() {
    let fx = Fixture::new();
    let package = "Drafts/fixture-draft/package.json";
    put(
        &fx.source,
        package,
        br#"{"projectId":"fixture-draft","main":"../outside.tsx"}"#,
    );
    put(
        &fx.source,
        "Drafts/fixture-draft/index.tsx",
        "export default () => null;",
    );
    let error = prepare(&fx.source, &fx.staging).unwrap_err();
    assert_eq!(error.path, Path::new(package));
    assert_eq!(error.problem, Problem::Corrupt);

    put(
        &fx.source,
        package,
        br#"{"projectId":"fixture-draft","main":"./index.tsx"}"#,
    );
    put(&fx.source, RECOVERY, br#"{"version":2}"#);
    let error = prepare(&fx.source, &fx.staging).unwrap_err();
    assert_eq!(error.path, Path::new(RECOVERY));
    assert_eq!(error.problem, Problem::Corrupt);
    assert_eq!(fx.staging.read_dir().unwrap().count(), 0);
}

#[test]
fn skips_unsafe_source_entries_and_copies_valid_siblings() {
    let fx = Fixture::new();
    fx.chat();
    put(&fx.source, "agent-chat/chats/.DS_Store", b"ignored");
    put(&fx.source, "agent-chat/disabled-agents/codex", b"");
    put(&fx.source, "agent-chat/disabled-agents/unknown", b"ignored");
    fifo(&fx.source.join("agent-chat/disabled-agents/pi"));

    let outside = fx.root.path().join("outside");
    fs::write(&outside, "outside").unwrap();
    fs::hard_link(&outside, fx.source.join("ai-source.json")).unwrap();
    symlink(&outside, fx.source.join("agent-chat/chats/link")).unwrap();
    let mut meta: Value = serde_json::from_slice(&fs::read(fx.source.join(META)).unwrap()).unwrap();
    meta["id"] = json!("pipe");
    put(
        &fx.source,
        "agent-chat/chats/pipe/meta.json",
        meta.to_string(),
    );
    fifo(&fx.source.join("agent-chat/chats/pipe/events.jsonl"));
    put(
        &fx.source,
        "Drafts/linked/package.json",
        br#"{"projectId":"linked","main":"index.tsx"}"#,
    );
    symlink(&outside, fx.source.join("Drafts/linked/index.tsx")).unwrap();

    let report = fx.prepare();
    assert_eq!(report.outcome, Outcome::Published);
    assert_eq!(
        report.skipped,
        [
            "ai-source.json",
            "agent-chat/chats/link",
            "agent-chat/chats/pipe/events.jsonl",
            "agent-chat/disabled-agents/pi",
            "Drafts/linked/index.tsx",
        ]
        .map(PathBuf::from)
    );
    let snapshot = fx.snapshot();
    assert!(snapshot.join("prepared").join(META).is_file());
    assert!(
        snapshot
            .join("prepared/agent-chat/disabled-agents/codex")
            .is_file()
    );
    for path in [
        "backup/ai-source.json",
        "backup/agent-chat/chats/link",
        "backup/agent-chat/chats/pipe",
        "prepared/agent-chat/chats/pipe",
        "prepared/agent-chat/chats/.DS_Store",
        "prepared/agent-chat/disabled-agents/pi",
        "prepared/agent-chat/disabled-agents/unknown",
        "backup/Drafts/linked",
    ] {
        assert!(!snapshot.join(path).exists());
    }
    assert_eq!(fs::read(outside).unwrap(), b"outside");
}

#[test]
fn retries_an_empty_profile_after_interrupted_staging() {
    let fx = Fixture::new();
    let interrupted = ".migration-53828f38-2784-4b95-8c36-d8dd404fdbe9";
    put(
        &fx.staging,
        &format!("{interrupted}/prepared/byok-mode"),
        b"by",
    );
    private_dirs(&fx.staging);
    let destination = fx.source.parent().unwrap().join("orbital-profile");

    assert_eq!(
        migration::install(&fx.staging, &destination)
            .unwrap_err()
            .problem,
        Problem::Missing
    );
    assert!(!destination.exists());
    assert_eq!(fx.prepare().outcome, Outcome::Published);
    assert_eq!(fx.prepare().outcome, Outcome::Duplicate);
    migration::install(&fx.staging, &destination).unwrap();
    assert_eq!(destination.read_dir().unwrap().count(), 1);
    migration::rollback(&destination, |_| panic!("empty profile has no MCP journal")).unwrap();
    assert!(!destination.exists());
    assert!(destination.with_extension("rollback").is_dir());
    assert_eq!(
        fs::read(fx.staging.join(interrupted).join("prepared/byok-mode")).unwrap(),
        b"by"
    );
    assert_eq!(fx.source.read_dir().unwrap().count(), 0);
}

#[test]
fn installs_handoffs_and_keeps_electron_and_rollback_intact() {
    let fx = Fixture::new();
    fx.chat();
    let recent = r#"[{"dir":"/fixture/Dự án 東京","id":"project_1","recordedAt":"2026-12-17T00:00:00.000Z","lastOpenedAt":"2026-12-17T01:00:00.000Z"}]"#.as_bytes();
    put(&fx.source, "recent-projects.json", recent);
    put(&fx.source, "agent-mcp.json", br#"["codex","cursor"]"#);
    put(
        &fx.source,
        "credentials.vault",
        b"synthetic safeStorage ciphertext",
    );
    let destination = fx.source.parent().unwrap().join("Hồ sơ Orbital");
    let previous_tauri = fx.root.path().join("studio.diffusion.orbital.tauri2");
    put(&previous_tauri, "settings.json", b"fixture settings");
    fx.prepare();
    migration::install(&fx.staging, &destination).unwrap();
    assert_eq!(
        fs::read(destination.join("recent-projects.json")).unwrap(),
        recent
    );
    assert_eq!(
        fs::read(destination.join("agent-mcp.json")).unwrap(),
        br#"["codex","cursor"]"#
    );
    assert!(destination.join("credentials-reentry-required").is_file());
    assert!(!destination.join("credentials.vault").exists());
    assert!(
        fs::read_to_string(destination.join(META))
            .unwrap()
            .find("fixture-resume")
            .is_none()
    );
    assert!(migration::install(&fx.staging, &destination).is_err());
    #[cfg(all(target_os = "macos", feature = "electron-cutover"))]
    {
        let handoff = migration::recent_projects(&destination).unwrap().unwrap();
        assert_eq!(serde_json::to_vec(&handoff).unwrap(), recent);
        assert_eq!(
            migration::mcp_agents(&destination).unwrap().unwrap(),
            ["codex", "cursor"]
        );
        assert!(migration::credentials_need_reentry(&destination).unwrap());
        migration::acknowledge_recent_projects(&destination).unwrap();
        assert!(migration::recent_projects(&destination).unwrap().is_none());
        assert!(!migration::command(
            &[
                "install".into(),
                fx.staging.as_os_str().into(),
                destination.as_os_str().into(),
            ],
            |_, _| panic!("install must not restore MCP registrations"),
        ));
    }
    put(&destination, "new-setting", b"preserve");
    for agent in ["codex", "cursor"] {
        put(
            &destination,
            &format!(".electron-mcp-{agent}.json"),
            b"fixture journal",
        );
    }
    assert!(
        migration::rollback(&destination, |agents| {
            assert_eq!(agents, ["codex", "cursor"]);
            fs::remove_file(destination.join(".electron-mcp-codex.json")).unwrap();
            Err(())
        })
        .is_err()
    );
    assert!(destination.is_dir());
    assert!(!destination.with_extension("rollback").exists());
    migration::rollback(&destination, |agents| {
        assert_eq!(agents, ["cursor"]);
        Ok(())
    })
    .unwrap();
    assert!(!destination.exists());
    assert_eq!(
        fs::read(destination.with_extension("rollback").join("new-setting")).unwrap(),
        b"preserve"
    );
    assert_eq!(
        fs::read(fx.source.join("credentials.vault")).unwrap(),
        b"synthetic safeStorage ciphertext"
    );
    assert_eq!(
        fs::read(fx.source.join("recent-projects.json")).unwrap(),
        recent
    );
    assert_eq!(
        fs::read(previous_tauri.join("settings.json")).unwrap(),
        b"fixture settings"
    );
    migration::install(&fx.staging, &destination).unwrap();
    assert!(
        migration::rollback(&destination, |_| panic!(
            "rollback collision must precede MCP changes"
        ))
        .is_err()
    );
    assert!(destination.is_dir());
}

#[test]
fn refuses_unsafe_handoffs_and_does_not_publish_a_partial_install() {
    let fx = Fixture::new();
    put(&fx.source, "agent-mcp.json", br#"["codex","codex"]"#);
    assert_eq!(
        prepare(&fx.source, &fx.staging).unwrap_err().problem,
        Problem::Corrupt
    );
    put(&fx.source, "agent-mcp.json", br#"["codex"]"#);
    put(&fx.source, "recent-projects.json", br#"[{"dir":"/fixture/../other","id":"","recordedAt":"2026-12-17T00:00:00.000Z","lastOpenedAt":"2026-12-17T01:00:00.000Z"}]"#);
    assert_eq!(
        prepare(&fx.source, &fx.staging).unwrap_err().problem,
        Problem::Corrupt
    );
    fs::remove_file(fx.source.join("recent-projects.json")).unwrap();
    fx.prepare();
    let destination = fx.source.parent().unwrap().join("tauri-profile");
    let prepared = fx.snapshot().join("prepared");
    put(&prepared, "recent-projects.json", b"{interrupted");
    assert_eq!(
        migration::install(&fx.staging, &destination)
            .unwrap_err()
            .problem,
        Problem::Corrupt
    );
    assert!(!destination.exists());
    assert!(
        !destination
            .parent()
            .unwrap()
            .read_dir()
            .unwrap()
            .any(|entry| {
                entry
                    .unwrap()
                    .file_name()
                    .as_encoded_bytes()
                    .starts_with(b".migration-install-")
            })
    );
    fs::remove_file(prepared.join("recent-projects.json")).unwrap();
    symlink(&fx.source, &destination).unwrap();
    assert_eq!(
        migration::install(&fx.staging, &destination)
            .unwrap_err()
            .problem,
        Problem::Unsafe
    );
    assert!(destination.is_symlink());
}

#[cfg(target_os = "macos")]
#[test]
fn rejects_inheritable_acl_on_backup_and_destination_before_writing() {
    let fx = Fixture::new();
    fx.chat();
    let rule =
        "everyone allow read,readattr,readextattr,readsecurity,file_inherit,directory_inherit";
    let chmod_acl = |operation, dir: &Path| {
        assert!(
            std::process::Command::new("/bin/chmod")
                .args([operation, rule])
                .arg(dir)
                .status()
                .unwrap()
                .success()
        );
    };
    chmod_acl("+a", &fx.staging);
    assert_eq!(
        prepare(&fx.source, &fx.staging).unwrap_err().problem,
        Problem::Permission
    );
    assert_eq!(fx.staging.read_dir().unwrap().count(), 0);
    chmod_acl("-a", &fx.staging);
    fx.prepare();
    let parent = fx.source.parent().unwrap().join("destination-parent");
    fs::create_dir(&parent).unwrap();
    chmod(&parent, 0o700);
    chmod_acl("+a", &parent);
    assert_eq!(
        migration::install(&fx.staging, &parent.join("tauri"))
            .unwrap_err()
            .problem,
        Problem::Permission
    );
    assert_eq!(parent.read_dir().unwrap().count(), 0);
}

#[test]
fn rollback_preserves_dotted_profiles_and_project_bytes() {
    let fx = Fixture::new();
    let base = fx.source.parent().unwrap();
    let legacy = base.join("studio.diffusion.orbital.tauri2");
    let destination = base.join("studio.orbital.editor");
    let retained = base.join("studio.orbital.editor.rollback");
    put(&legacy, "settings.json", br#"{"fixture":"legacy"}"#);
    chmod(&legacy, 0o700);
    put(
        base,
        "Dự án 東京/scene.jsx",
        b"export default () => null;\n",
    );
    put(base, "Dự án 東京/media.bin", [0, 17, 255]);

    assert_eq!(
        migration::rollback(&legacy, |_| panic!("legacy Tauri has no Electron journal"))
            .unwrap_err()
            .problem,
        Problem::Unsafe
    );

    let ai_source = br#"{"source":"byok"}"#;
    put(&fx.source, "ai-source.json", ai_source);
    fx.prepare();
    migration::install(&fx.staging, &destination).unwrap();
    put(&destination, "settings.json", br#"{"fixture":"new"}"#);
    fs::create_dir(&retained).unwrap();
    put(
        &retained,
        "settings.json",
        br#"{"fixture":"existing backup"}"#,
    );
    assert_eq!(
        migration::rollback(&destination, |_| panic!("existing backup blocks rollback"))
            .unwrap_err()
            .problem,
        Problem::Unsafe
    );
    assert_eq!(
        fs::read(destination.join("settings.json")).unwrap(),
        br#"{"fixture":"new"}"#
    );
    let earlier = base.join("earlier-backup");
    fs::rename(&retained, &earlier).unwrap();
    migration::rollback(&destination, |_| panic!("fixture has no Electron journal")).unwrap();

    assert!(!destination.exists());
    assert_eq!(
        fs::read(earlier.join("settings.json")).unwrap(),
        br#"{"fixture":"existing backup"}"#
    );
    assert_eq!(
        fs::read(retained.join("settings.json")).unwrap(),
        br#"{"fixture":"new"}"#
    );
    assert_eq!(
        fs::read(legacy.join("settings.json")).unwrap(),
        br#"{"fixture":"legacy"}"#
    );
    assert_eq!(fs::read(retained.join("byok-mode")).unwrap(), b"byok");
    assert_eq!(
        fs::read(fx.source.join("ai-source.json")).unwrap(),
        ai_source
    );
    assert_eq!(
        fs::read(base.join("Dự án 東京/scene.jsx")).unwrap(),
        b"export default () => null;\n"
    );
    assert_eq!(
        fs::read(base.join("Dự án 東京/media.bin")).unwrap(),
        [0, 17, 255]
    );
}

fn previous_tauri_fixture() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let root = tempfile::tempdir().unwrap();
    let base = root.path().canonicalize().unwrap();
    let source = base.join(migration::PREVIOUS_TAURI_ID);
    let target = base.join(migration::ORBITAL_ID);
    put(
        &source,
        "Drafts/267054ac12cd48c593957da41d2503ce/package.json",
        b"{ \"projectId\": \"267054ac12cd48c593957da41d2503ce\", \"main\": \"index.tsx\" }\r\n",
    );
    put(
        &source,
        "Drafts/267054ac12cd48c593957da41d2503ce/index.tsx",
        b"export default 0;\r\n",
    );
    put(
        &source,
        "Drafts/267054ac12cd48c593957da41d2503ce/assets/raw.png",
        [0, 255, 0, 128],
    );
    chmod(&source, 0o700);
    (root, source, target)
}

#[test]
fn previous_tauri_import_copies_only_approved_bytes_and_refuses_overwrite() {
    let (_root, source, target) = previous_tauri_fixture();
    let excluded = [
        "agent-chat/chats/private/events.jsonl",
        "recent-projects.json",
        "mcp/endpoint.json",
        "fal-recovery/pending.json",
        "credentials.vault",
        "session.json",
        "byok-mode",
        "Drafts/267054ac12cd48c593957da41d2503ce/.env",
        "Drafts/267054ac12cd48c593957da41d2503ce/credentials.json",
        "Drafts/267054ac12cd48c593957da41d2503ce/assets/private.pem",
    ];
    for file in excluded {
        put(&source, file, b"fixture-secret");
    }
    let import = || migration::import_previous_tauri(&source, &target).unwrap();
    assert_eq!(import(), Outcome::Published);
    for file in [
        "Drafts/267054ac12cd48c593957da41d2503ce/package.json",
        "Drafts/267054ac12cd48c593957da41d2503ce/index.tsx",
        "Drafts/267054ac12cd48c593957da41d2503ce/assets/raw.png",
    ] {
        assert_eq!(
            fs::read(source.join(file)).unwrap(),
            fs::read(target.join(file)).unwrap()
        );
    }
    for file in excluded {
        assert_eq!(fs::read(source.join(file)).unwrap(), b"fixture-secret");
        assert!(!target.join(file).exists());
    }
    assert_eq!(import(), Outcome::Duplicate);

    let entry = "Drafts/267054ac12cd48c593957da41d2503ce/index.tsx";
    put(&target, entry, b"locally edited");
    assert_eq!(
        import(),
        Outcome::Conflict(vec![Path::new(migration::ORBITAL_ID).join(entry)])
    );
    assert_eq!(fs::read(target.join(entry)).unwrap(), b"locally edited");
}

#[test]
fn previous_tauri_import_validates_paths_and_keeps_existing_profiles() {
    let (_root, source, target) = previous_tauri_fixture();
    let base = source.parent().unwrap();
    let wrong_source = base.join("studio.diffusion.editor");
    fs::rename(&source, &wrong_source).unwrap();
    let import = |from: &Path, to: &Path| {
        migration::import_previous_tauri(from, to)
            .unwrap_err()
            .problem
    };
    assert_eq!(import(&wrong_source, &target), Problem::Unsafe);
    symlink(&wrong_source, &source).unwrap();
    assert_eq!(import(&source, &target), Problem::Unsafe);
    fs::remove_file(&source).unwrap();
    fs::rename(&wrong_source, &source).unwrap();

    assert_eq!(import(&source, &wrong_source), Problem::Unsafe);
    assert_eq!(
        import(&source, &source.join(migration::ORBITAL_ID)),
        Problem::Overlap
    );
    symlink(base, base.join("alias")).unwrap();
    assert_eq!(
        import(
            &base.join("alias").join(migration::PREVIOUS_TAURI_ID),
            &target
        ),
        Problem::Unsafe
    );
    symlink(&source, &target).unwrap();
    assert_eq!(import(&source, &target), Problem::Unsafe);
    fs::remove_file(&target).unwrap();

    put(&target, "local.txt", b"keep");
    chmod(&target, 0o700);
    assert!(matches!(
        migration::import_previous_tauri(&source, &target).unwrap(),
        Outcome::Conflict(_)
    ));
    assert_eq!(fs::read(target.join("local.txt")).unwrap(), b"keep");
    assert_eq!(target.read_dir().unwrap().count(), 1);
}

#[test]
fn previous_tauri_import_rolls_back_partial_copy_and_can_retry() {
    let (_root, source, target) = previous_tauri_fixture();
    let bad = "Drafts/zz-invalid/package.json";
    put(&source, bad, b"corrupt manifest");
    let import = || migration::import_previous_tauri(&source, &target);
    let check_rolled_back = || {
        assert!(!target.exists());
        assert_eq!(source.parent().unwrap().read_dir().unwrap().count(), 1);
    };
    assert_eq!(import().unwrap_err().problem, Problem::Corrupt);
    check_rolled_back();
    fs::remove_dir_all(source.join("Drafts/zz-invalid")).unwrap();

    let asset = source.join("Drafts/267054ac12cd48c593957da41d2503ce/assets");
    symlink("raw.png", asset.join("linked.png")).unwrap();
    assert_eq!(import().unwrap_err().problem, Problem::Unsafe);
    check_rolled_back();
    fs::remove_file(asset.join("linked.png")).unwrap();
    fs::hard_link(asset.join("raw.png"), asset.join("linked.png")).unwrap();
    assert_eq!(import().unwrap_err().problem, Problem::Unsafe);
    check_rolled_back();
    fs::remove_file(asset.join("linked.png")).unwrap();
    assert_eq!(import().unwrap(), Outcome::Published);
}

#[test]
fn concurrent_previous_tauri_import_publishes_once() {
    let (_root, source, target) = previous_tauri_fixture();
    let barrier = std::sync::Barrier::new(2);
    let run = || {
        barrier.wait();
        migration::import_previous_tauri(&source, &target).unwrap()
    };
    let (a, b) = std::thread::scope(|threads| {
        let a = threads.spawn(run);
        let b = run();
        (a.join().unwrap(), b)
    });
    assert!(matches!(
        (a, b),
        (Outcome::Published, Outcome::Duplicate) | (Outcome::Duplicate, Outcome::Published)
    ));
    assert_eq!(source.parent().unwrap().read_dir().unwrap().count(), 2);
}

#[test]
fn rollback_preserves_dotted_profiles_and_project_bytes() {
    let fx = Fixture::new();
    let base = fx.source.parent().unwrap();
    let legacy = base.join("studio.diffusion.orbital.tauri2");
    let destination = base.join("studio.orbital.editor");
    let retained = base.join("studio.orbital.editor.rollback");
    put(&legacy, "settings.json", br#"{"fixture":"legacy"}"#);
    chmod(&legacy, 0o700);
    put(base, "Dự án 東京/scene.jsx", b"export default () => null;\n");
    put(base, "Dự án 東京/media.bin", [0, 17, 255]);

    assert_eq!(
        migration::rollback(&legacy, |_| panic!("legacy Tauri has no Electron journal"))
            .unwrap_err()
            .problem,
        Problem::Unsafe
    );

    let ai_source = br#"{"source":"byok"}"#;
    put(&fx.source, "ai-source.json", ai_source);
    fx.prepare();
    migration::install(&fx.staging, &destination).unwrap();
    put(&destination, "settings.json", br#"{"fixture":"new"}"#);
    fs::create_dir(&retained).unwrap();
    put(&retained, "settings.json", br#"{"fixture":"existing backup"}"#);
    assert_eq!(
        migration::rollback(&destination, |_| panic!("existing backup blocks rollback"))
            .unwrap_err()
            .problem,
        Problem::Unsafe
    );
    assert_eq!(
        fs::read(destination.join("settings.json")).unwrap(),
        br#"{"fixture":"new"}"#
    );
    let earlier = base.join("earlier-backup");
    fs::rename(&retained, &earlier).unwrap();
    migration::rollback(&destination, |_| panic!("fixture has no Electron journal")).unwrap();

    assert!(!destination.exists());
    assert_eq!(
        fs::read(earlier.join("settings.json")).unwrap(),
        br#"{"fixture":"existing backup"}"#
    );
    assert_eq!(
        fs::read(retained.join("settings.json")).unwrap(),
        br#"{"fixture":"new"}"#
    );
    assert_eq!(
        fs::read(legacy.join("settings.json")).unwrap(),
        br#"{"fixture":"legacy"}"#
    );
    assert_eq!(fs::read(retained.join("byok-mode")).unwrap(), b"byok");
    assert_eq!(fs::read(fx.source.join("ai-source.json")).unwrap(), ai_source);
    assert_eq!(
        fs::read(base.join("Dự án 東京/scene.jsx")).unwrap(),
        b"export default () => null;\n"
    );
    assert_eq!(
        fs::read(base.join("Dự án 東京/media.bin")).unwrap(),
        [0, 17, 255]
    );
}
