/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

use std::{
    collections::BTreeMap,
    io::Write,
    path::Path,
    process::{Command, Stdio},
};

use orbital_compile::compile;

fn fixture(files: &[(&str, &str)]) -> BTreeMap<String, String> {
    files
        .iter()
        .map(|(file, source)| ((*file).into(), (*source).into()))
        .collect()
}

#[test]
fn matches_frozen_legacy_renderer_output() {
    let entry = "index.tsx";
    let mut sources = fixture(&[
        (entry, include_str!("fixtures/index.tsx")),
        ("nested/index.ts", include_str!("fixtures/nested/index.ts")),
        ("nested/tile.jsx", include_str!("fixtures/nested/tile.jsx")),
        ("nested/cycle.js", include_str!("fixtures/nested/cycle.js")),
        (
            "nested/helper.js",
            include_str!("fixtures/nested/helper.js"),
        ),
        (
            "nested/receiver.js",
            include_str!("fixtures/nested/receiver.js"),
        ),
        ("setup.ts", include_str!("fixtures/setup.ts")),
        ("setup.js", include_str!("fixtures/setup.js")),
        ("lazy.js", include_str!("fixtures/lazy.js")),
        ("unused.js", "import 'unapproved';"),
    ]);
    let code = compile(entry, &sources).unwrap();
    let source = sources.get_mut(entry).unwrap();
    *source = source.replace("@diffusionstudio/jsx", "@orbital/jsx");
    assert_eq!(code, compile(entry, &sources).unwrap());
    let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/runtime.mjs");
    let mut node = Command::new("node")
        .arg(script)
        .stdin(Stdio::piped())
        .spawn()
        .expect("Node is required for the renderer parity fixture");
    let request = serde_json::json!({ "code": code });
    node.stdin
        .take()
        .unwrap()
        .write_all(request.to_string().as_bytes())
        .unwrap();
    assert!(node.wait().unwrap().success());
}

#[test]
fn rejects_invalid_project_syntax_and_imports() {
    for (source, diagnostic) in [
        ("import 'node:fs';", "Unsupported project import"),
        (
            "import x = require('node:fs'); export default x;",
            "Unsupported project import",
        ),
        ("await 1; export default () => null;", "Top-level await"),
        (
            "export const element = <rect x={await 1}/>;",
            "Top-level await",
        ),
        (
            "export { x } from './missing';",
            "Unsupported project import",
        ),
        ("export * from './missing';", "Unsupported project import"),
        ("require('../outside');", "Unsupported project import"),
        ("import('./missing');", "Unsupported project import"),
        ("let path = './file'; import(path);", "must use a literal"),
        ("export default () => <rect>;", "index.tsx:"),
        (
            "export default () => <Rect/>;",
            "write the composition element as <rect>",
        ),
        ("export default () => <For/>;", "needs an import"),
        ("// @inspect number\nconst x = '0';", "number literal"),
        (
            "// @inspect select options=a,b\nconst x = 'c';",
            "one of its options",
        ),
        (
            "// @inspect number min=0 min=1\nconst x = 0;",
            "given twice",
        ),
        (
            "// @inspect number\nexport const x = 0;",
            "cannot be exported",
        ),
        (
            "// @inspect number\nconst x = 0; export { x };",
            "cannot be exported",
        ),
        (
            "function f() {\n // @inspect number\n const x = 0;\n}",
            "top-level const",
        ),
    ] {
        let result = compile("index.tsx", &fixture(&[("index.tsx", source)]));
        let error = result.unwrap_err();
        assert!(error.contains(diagnostic), "{source}: {error}");
    }
}

#[test]
fn validates_named_imports_through_local_esm() {
    let sources = [
        ("types.ts", "export type Nothing = never;"),
        (
            "leaf.ts",
            "export const { value: actual } = { value: 42 }; export type Erased = number; export default actual;",
        ),
        (
            "barrel.ts",
            "export * from './cycle'; export { actual as alias } from './leaf';",
        ),
        (
            "cycle.ts",
            "export * from './barrel'; export * from './leaf';",
        ),
        (
            "forward-a.ts",
            "export { next as value } from './forward-b';",
        ),
        (
            "forward-b.ts",
            "import { value } from './forward-a'; export { value as next };",
        ),
    ];
    for (entry, name, target) in [
        ("import { missing } from './leaf';", "missing", "leaf.ts"),
        (
            "import { missing } from './barrel';",
            "missing",
            "barrel.ts",
        ),
        ("import missing from './barrel';", "default", "barrel.ts"),
        ("import { Nothing } from './types';", "Nothing", "types.ts"),
        ("import { Erased } from './leaf';", "Erased", "leaf.ts"),
        (
            "export { missing as alias } from './leaf';",
            "missing",
            "leaf.ts",
        ),
        (
            "import { value } from './forward-a';",
            "value",
            "forward-a.ts",
        ),
    ] {
        let map = fixture(&sources)
            .into_iter()
            .chain([("index.ts".into(), entry.into())])
            .collect();
        let error = compile("index.ts", &map).unwrap_err();
        assert!(error.starts_with("index.ts:1:"), "{error}");
        assert!(
            error.contains(&format!("No matching export {name:?} in {target:?}")),
            "{error}"
        );
    }

    let map = fixture(&sources)
        .into_iter()
        .chain([(
            "index.ts".into(),
            "import type { Erased } from './leaf';
         import leaf, { actual } from './leaf';
         import { actual as throughCycle, alias } from './barrel';
         import * as ns from './barrel';
         export const value: Erased = leaf + actual + throughCycle + alias + ns.actual;"
                .into(),
        )])
        .collect();
    assert!(compile("index.ts", &map).is_ok());
}

#[test]
fn resolves_star_exports_by_binding() {
    let mut sources = fixture(&[
        (
            "index.ts",
            "import { x } from './barrel'; export default x;",
        ),
        (
            "barrel.ts",
            "export * from './left'; export * from './right';",
        ),
        ("left.ts", "export { first as x } from './leaf';"),
        ("right.ts", "export const x = 2;"),
        ("leaf.ts", "export const first = 1;"),
    ]);
    let error = compile("index.ts", &sources).unwrap_err();
    assert!(
        error.contains(r#"Ambiguous export "x" in "barrel.ts""#),
        "{error}"
    );

    sources.insert(
        "right.ts".into(),
        "import { first } from './leaf'; export { first as x };".into(),
    );
    assert!(compile("index.ts", &sources).is_ok());

    sources.insert("right.ts".into(), "export const x = 2;".into());
    sources
        .get_mut("barrel.ts")
        .unwrap()
        .push_str(" export { x } from './right';");
    assert!(compile("index.ts", &sources).is_ok());
}

#[test]
fn enforces_snapshot_boundaries() {
    for path in [
        "../outside.ts",
        "/absolute.ts",
        "a/.private.ts",
        "a\\b.ts",
        "node_modules/a.ts",
        "package.json",
    ] {
        assert!(
            compile("index.ts", &fixture(&[("index.ts", ""), (path, "")])).is_err(),
            "{path}"
        );
    }
    assert!(compile("missing.ts", &fixture(&[("index.ts", "")])).is_err());
    assert!(
        compile(
            "index.ts",
            &fixture(&[("index.ts", &" ".repeat(512 * 1024 + 1))])
        )
        .is_err()
    );
    let mut sources = BTreeMap::from([("index.ts".into(), "export default () => null".into())]);
    for i in 0..16 {
        sources.insert(format!("large{i}.ts"), " ".repeat(512 * 1024));
    }
    assert!(compile("index.ts", &sources).is_err());
}

#[test]
fn evaluates_explicit_json_default_import_as_data() {
    let mut sources = fixture(&[
        ("index.ts", "export { default } from './nested/component';"),
        (
            "nested/component.ts",
            r#"import cues from '../data/cues.json'; export default () => cues;"#,
        ),
        (
            "data/cues.json",
            r#"{"__proto__":{"cue":42},"__esModule":true,"text":"\"\\\n","labels":{"\uDC00":"\uD800"}}"#,
        ),
    ]);
    let code = compile("index.ts", &sources).unwrap();
    let mut node = Command::new("node")
        .args([
            "-e",
            r#"
            const assert = require('node:assert/strict');
            const code = require('node:fs').readFileSync(0, 'utf8');
            const module = { exports: {} };
            new Function('require', 'module', 'exports', code)(
              id => assert.fail(id), module, module.exports
            );
            const data = module.exports.default();
            assert.equal(Object.getPrototypeOf(data), Object.prototype);
            assert.ok(Object.hasOwn(data, '__proto__'));
            assert.equal(data.__proto__.cue, 42);
            assert.equal(data.__esModule, true);
            assert.equal(data.labels['\uDC00'], '\uD800');
            assert.equal(data.text, '"\\\n');
        "#,
        ])
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    node.stdin
        .take()
        .unwrap()
        .write_all(code.as_bytes())
        .unwrap();
    assert!(node.wait().unwrap().success());

    for invalid in ["{ cue: 42 }", r#""\uD80X""#, "[0,]", "null false"] {
        sources.insert("data/cues.json".into(), invalid.into());
        let error = compile("index.ts", &sources).unwrap_err();
        assert!(error.contains("data/cues.json: Invalid JSON"), "{error}");
    }

    for path in ["../data/cues", "../../data/cues.json", "data/cues.json"] {
        sources.insert(
            "nested/component.ts".into(),
            format!("import data from {path:?}; export default () => data;"),
        );
        let error = compile("index.ts", &sources).unwrap_err();
        assert!(error.contains("Unsupported project import"), "{error}");
    }
    assert!(compile("data/cues.json", &sources).is_err());
}
