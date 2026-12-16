/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

mod ast;
mod inspect;
mod jsx;
mod modules;

use std::collections::BTreeMap;

use swc_core::{
    common::{GLOBALS, Globals},
    ecma::ast::*,
};

const RUNTIME: &str = "@diffusionstudio/jsx";
const EXTENSIONS: [&str; 4] = [".tsx", ".ts", ".jsx", ".js"];
const MAX_FILE: usize = 512 * 1024;
const MAX_SNAPSHOT: usize = 8 * 1024 * 1024;
const MAX_OUTPUT: usize = 16 * 1024 * 1024;
const MAX_PATHS: usize = 8192;

fn source_file(file: &str) -> bool {
    EXTENSIONS.iter().any(|ext| file.ends_with(ext))
}

fn json_file(file: &str) -> bool {
    file.ends_with(".json") && !file.eq_ignore_ascii_case("package.json")
}

fn safe_path(file: &str) -> bool {
    !file.contains(['\\', '\0'])
        && file.split('/').all(|part| {
            !part.is_empty()
                && !part.starts_with('.')
                && !matches!(part, "node_modules" | "cache" | "dist")
        })
}

/// Finds explicitly referenced local JSON paths in a project source file.
pub fn json_imports(file: &str, source: &str) -> std::collections::BTreeSet<String> {
    if !source_file(file) || !safe_path(file) {
        return Default::default();
    }
    GLOBALS.set(&Globals::new(), || modules::json_imports(file, source))
}

/// Compiles the reachable modules of an approved project snapshot to browser CommonJS.
pub fn compile(entry: &str, sources: &BTreeMap<String, String>) -> Result<String, String> {
    if !source_file(entry) || !sources.contains_key(entry) || sources.len() > MAX_PATHS {
        return Err("Invalid compiler snapshot.".into());
    }
    let mut bytes = 0;
    for (file, source) in sources {
        if !safe_path(file) || !(source_file(file) || json_file(file)) {
            return Err("Invalid compiler snapshot path.".into());
        }
        bytes += source.len();
        if source.len() > MAX_FILE || bytes > MAX_SNAPSHOT {
            return Err("Compiler snapshot exceeds the supported size.".into());
        }
    }

    GLOBALS.set(&Globals::new(), || modules::bundle(entry, sources))
}
