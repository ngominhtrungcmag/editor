use regex::Regex;
use serde_json::{Value, json};
use std::{
    io,
    path::{Path, PathBuf},
    sync::LazyLock,
};

pub(super) struct Target {
    pub id: &'static str,
    pub label: &'static str,
    marker: &'static str,
    config: &'static str,
    format: &'static str,
}

const fn target(
    id: &'static str,
    label: &'static str,
    marker: &'static str,
    config: &'static str,
    format: &'static str,
) -> Target {
    Target {
        id,
        label,
        marker,
        config,
        format,
    }
}

pub(super) const TARGETS: &[Target] = &[
    target(
        "claude-code",
        "Claude Code",
        ".claude",
        ".claude.json",
        "mcpServers",
    ),
    target(
        "claude-desktop",
        "Claude Desktop",
        "Library/Application Support/Claude",
        "Library/Application Support/Claude/claude_desktop_config.json",
        "mcpServers",
    ),
    target(
        "cursor",
        "Cursor",
        ".cursor",
        ".cursor/mcp.json",
        "mcpServers",
    ),
    target(
        "vscode",
        "VS Code (Copilot)",
        "Library/Application Support/Code",
        "Library/Application Support/Code/User/mcp.json",
        "servers",
    ),
    target("codex", "Codex", ".codex", ".codex/config.toml", "toml"),
    target(
        "antigravity",
        "Antigravity",
        ".gemini/antigravity",
        ".gemini/config/mcp_config.json",
        "mcpServers",
    ),
    target(
        "gemini-cli",
        "Gemini CLI",
        ".gemini",
        ".gemini/settings.json",
        "mcpServers",
    ),
    target(
        "windsurf",
        "Devin (Windsurf)",
        ".codeium/windsurf",
        ".codeium/windsurf/mcp_config.json",
        "mcpServers",
    ),
    target(
        "opencode2",
        "OpenCode 2",
        ".config/opencode",
        ".config/opencode/opencode.json",
        "mcp.servers",
    ),
];

fn invalid() -> io::Error {
    io::Error::other("Invalid agent settings")
}

impl Target {
    pub fn config(&self, home: &Path) -> PathBuf {
        home.join(self.config)
    }
    pub fn detected(&self, home: &Path) -> bool {
        rustix::fs::access(home.join(self.marker), rustix::fs::Access::EXISTS).is_ok()
    }

    pub fn entry(&self, binary: &Path) -> Value {
        match self.id {
            "opencode2" => json!({"type":"local","command":[binary,"mcp"]}),
            "vscode" | "claude-code" | "antigravity" => {
                json!({"command":binary,"args":["mcp"],"type":"stdio"})
            }
            _ => json!({"command":binary,"args":["mcp"]}),
        }
    }

    fn load(&self, text: &str) -> io::Result<Value> {
        if self.format == "toml" {
            return toml::from_str::<toml::Table>(text)
                .map_err(io::Error::other)
                .and_then(|table| serde_json::to_value(table).map_err(io::Error::other));
        }
        if text.trim().is_empty() {
            return Ok(json!({}));
        }
        let value: Value = serde_json::from_str(text).map_err(io::Error::other)?;
        if !value.is_object() {
            return Err(invalid());
        }
        Ok(value)
    }

    fn entries<'a>(&self, value: &'a Value, name: &str) -> Vec<&'a Value> {
        if self.format == "mcp.servers" {
            return [value["mcp"]["servers"].get(name), value["mcp"].get(name)]
                .into_iter()
                .flatten()
                .collect();
        }
        let key = if self.format == "toml" {
            "mcp_servers"
        } else {
            self.format
        };
        value[key].get(name).into_iter().collect()
    }

    pub fn managed_command(&self, text: &str, name: &str) -> io::Result<Option<String>> {
        let cfg = self.load(text)?;
        let entries = self.entries(&cfg, name);
        let [entry] = entries.as_slice() else {
            return Ok(None);
        };
        let managed = if self.id == "opencode2" {
            let command = entry["command"].as_array();
            if entry["type"] != "local"
                || !command.is_some_and(|args| args.len() == 2 && args[1] == "mcp")
            {
                return Ok(None);
            }
            entry["command"][0].as_str()
        } else {
            if entry["args"] != json!(["mcp"])
                || entry.get("type").is_some_and(|kind| kind != "stdio")
                || ["url", "httpUrl", "serverUrl"]
                    .iter()
                    .any(|key| entry.get(key).is_some())
            {
                return Ok(None);
            }
            entry["command"].as_str()
        };
        Ok(managed.map(str::to_owned))
    }

    pub fn ownership(&self, text: &str, binary: &Path, name: &str) -> io::Result<(bool, bool)> {
        let cfg = self.load(text)?;
        let entries = self.entries(&cfg, name);
        if self.id == "opencode2" {
            let owned = self.entry(binary);
            let conflict = entries.iter().any(|entry| {
                entry["type"] != owned["type"] || entry["command"] != owned["command"]
            });
            return Ok((!entries.is_empty() && !conflict, conflict));
        }
        let Some(entry) = entries.first() else {
            return Ok((false, false));
        };
        let registered = ["command", "url", "httpUrl", "serverUrl"]
            .iter()
            .any(|key| entry[key].is_string());
        let args = entry["args"]
            .as_array()
            .map(|args| args.iter().filter_map(Value::as_str).collect::<Vec<_>>());
        let owns =
            entry["command"].as_str() == binary.to_str() && args.as_deref() == Some(&["mcp"]);
        Ok((owns, registered && !owns))
    }

    pub fn update(
        &self,
        text: &str,
        binary: &Path,
        name: &str,
        adding: bool,
    ) -> io::Result<Option<String>> {
        let mut cfg = self.load(text)?;
        let (connected, conflict) = self.ownership(text, binary, name)?;
        if conflict {
            return Err(invalid());
        }
        if !adding && !connected {
            return Ok(None);
        }
        let entry = self.entry(binary);
        if self.format == "toml" {
            let prefix = format!("[mcp_servers.{name}]");
            let mut start = None;
            let mut end = text.len();
            let mut offset = 0;
            for line in text.split_inclusive('\n') {
                if line.starts_with('[') {
                    if start.is_some() {
                        end = offset;
                        break;
                    }
                    if line.starts_with(&prefix) && line.ends_with('\n') {
                        start = Some(offset);
                    }
                }
                offset += line.len();
            }
            let block = if adding {
                format!(
                    "{prefix}\ncommand = {}\nargs = {}\n",
                    entry["command"], entry["args"]
                )
            } else {
                String::new()
            };
            let next = if let Some(start) = start {
                let mut next = format!("{}{block}{}", &text[..start], &text[end..]);
                if !adding {
                    static GAPS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\n{3,}").unwrap());
                    next = GAPS.replace_all(next.trim_end(), "\n\n").into_owned();
                    if !next.is_empty() {
                        next.push('\n');
                    }
                }
                next
            } else {
                let separator = if text.is_empty() || text.ends_with("\n\n") {
                    ""
                } else if text.ends_with('\n') {
                    "\n"
                } else {
                    "\n\n"
                };
                format!("{text}{separator}{block}")
            };
            self.load(&next)?;
            return Ok(Some(next));
        }
        let mut map = cfg.as_object_mut().ok_or_else(invalid)?;
        for key in self.format.split('.') {
            let child = map.entry(key).or_insert(Value::Null);
            if child.is_null() {
                *child = json!({});
            }
            map = child.as_object_mut().ok_or_else(invalid)?;
        }
        if adding {
            map.insert(name.into(), entry);
        } else {
            map.shift_remove(name);
        }
        if self.id == "opencode2" {
            cfg["mcp"].as_object_mut().unwrap().shift_remove(name);
        }
        Ok(Some(
            serde_json::to_string_pretty(&cfg).map_err(io::Error::other)? + "\n",
        ))
    }

    fn electron_entries(&self, home: &Path) -> Vec<Value> {
        const URL: &str = "http://127.0.0.1:3274/mcp";
        match self.id {
            "claude-code" | "vscode" => vec![json!({"type":"http","url":URL})],
            "opencode2" => vec![json!({"type":"remote","url":URL})],
            "antigravity" | "windsurf" => vec![json!({"serverUrl":URL})],
            "gemini-cli" => vec![json!({"httpUrl":URL})],
            "claude-desktop" => [PathBuf::from("/Applications"), home.join("Applications")].iter().flat_map(|root| {
                ["Diffusion Studio", "Orbital Studio"].map(|name| json!({"command":root.join(format!("{name}.app/Contents/Resources/cli/bin/dapi")),"args":["mcp"]}))
            }).collect(),
            _ => vec![json!({"url":URL})],
        }
    }

    fn equivalent(&self, text: &str, expected: &[Value]) -> io::Result<bool> {
        let cfg = self.load(text)?;
        let entries = self.entries(&cfg, "diffusion");
        Ok(matches!(entries.as_slice(), [entry] if expected.contains(entry)))
    }

    fn registration(&self, binary: &Path) -> String {
        let entry = self.entry(binary);
        if self.format == "toml" {
            format!(
                "[mcp_servers.diffusion]\ncommand = {}\nargs = {}",
                entry["command"], entry["args"]
            )
        } else {
            entry.to_string()
        }
    }

    pub fn migrate(&self, text: &str, binary: &Path, home: &Path) -> io::Result<Option<Edit>> {
        let expected = self.electron_entries(home);
        if !self.equivalent(text, &expected)? {
            return Ok(None);
        }
        static TOML: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r#"(?m)^(\[mcp_servers\.diffusion\][ \t]*\r?\n[ \t]*url[ \t]*=[ \t]*"http://127\.0\.0\.1:3274/mcp"[ \t]*)\r?$"#).unwrap()
        });
        static JSON: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r#"(?s)"diffusion"\s*:\s*(\{[^{}]*\})"#).unwrap());
        static TOKENS: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r#""(?:\\.|[^"\\])*"|\s+"#).unwrap());
        let after = self.registration(binary);
        let mut edit = None;
        for candidate in if self.format == "toml" { &TOML } else { &JSON }.captures_iter(text) {
            let matched = candidate.get(1).unwrap();
            if self.format != "toml" {
                let value: Value =
                    serde_json::from_str(matched.as_str()).map_err(io::Error::other)?;
                let compact =
                    TOKENS.replace_all(matched.as_str(), |token: &regex::Captures<'_>| {
                        let token = &token[0];
                        if token.starts_with('"') {
                            serde_json::from_str::<Value>(token)
                                .unwrap_or(Value::Null)
                                .to_string()
                        } else {
                            String::new()
                        }
                    });
                if !expected.contains(&value) || compact != value.to_string() {
                    continue;
                }
            }
            let found = Edit {
                offset: matched.start(),
                before: matched.as_str().to_owned(),
                after: after.clone(),
            };
            if !self.equivalent(&found.apply(text), &[self.entry(binary)])? {
                continue;
            }
            if edit.is_some() {
                return Ok(None);
            }
            edit = Some(found);
        }
        Ok(edit)
    }

    pub fn restore(
        &self,
        text: &str,
        binary: &Path,
        home: &Path,
        before: &str,
    ) -> io::Result<Option<String>> {
        if self.migrate(text, binary, home)?.is_some() {
            return Ok(None);
        }
        let after = self.registration(binary);
        for (offset, _) in text.match_indices(&after) {
            let restored = format!(
                "{}{before}{}",
                &text[..offset],
                &text[offset + after.len()..]
            );
            if self.migrate(&restored, binary, home)?.is_some_and(|edit| {
                edit.offset == offset && edit.before == before && edit.after == after
            }) {
                return Ok(Some(restored));
            }
        }
        Err(invalid())
    }
}

pub(super) struct Edit {
    offset: usize,
    pub before: String,
    after: String,
}

impl Edit {
    pub fn apply(&self, text: &str) -> String {
        format!(
            "{}{}{}",
            &text[..self.offset],
            self.after,
            &text[self.offset + self.before.len()..]
        )
    }
}
