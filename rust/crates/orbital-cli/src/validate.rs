/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

use clap::error::{ContextKind, ErrorKind};
use serde_json::{Map, Value};

use crate::{Tool, numeric, transport::Error};

pub(crate) fn parse_error(
    error: &clap::Error,
    name: Option<&str>,
    tool: Option<&Tool>,
    args: &[String],
) -> String {
    let context = |kind| error.get(kind).map(ToString::to_string).unwrap_or_default();
    let invalid = context(ContextKind::InvalidArg);
    let value = context(ContextKind::InvalidValue);
    let message = match error.kind() {
        ErrorKind::InvalidSubcommand => format!(
            "unknown command '{}'",
            context(ContextKind::InvalidSubcommand)
        ),
        ErrorKind::MissingRequiredArgument => format!(
            "missing required argument '{}'",
            invalid.trim_matches(|c| matches!(c, '<' | '>'))
        ),
        ErrorKind::InvalidValue | ErrorKind::TooFewValues | ErrorKind::WrongNumberOfValues
            if value.is_empty() =>
        {
            let flag = invalid.split_whitespace().next().unwrap_or_default();
            let spelling = tool
                .and_then(|tool| {
                    tool.help.lines().map(str::trim).find(|line| {
                        line.split_ascii_whitespace()
                            .any(|word| word.trim_end_matches(',') == flag)
                    })
                })
                .and_then(|line| line.split_once("  ").map(|(flag, _)| flag))
                .unwrap_or(&invalid);
            format!("option '{spelling}' argument missing")
        }
        ErrorKind::UnknownArgument if invalid.starts_with('-') => {
            format!("unknown option '{invalid}'")
        }
        ErrorKind::UnknownArgument if tool.is_some() => {
            let expected = tool.unwrap().args.len();
            let supplied = expected
                + args
                    .iter()
                    .position(|arg| arg == &invalid)
                    .map_or(1, |index| args.len() - index);
            let label = if expected == 1 {
                "argument"
            } else {
                "arguments"
            };
            format!(
                "too many arguments for '{}'. Expected {expected} {label} but got {supplied}.",
                name.unwrap()
            )
        }
        _ => {
            return error
                .to_string()
                .lines()
                .next()
                .unwrap_or("error: invalid arguments")
                .to_owned();
        }
    };
    format!("error: {message}")
}

pub(crate) fn json_error(error: &serde_json::Error) -> String {
    let detail = error.to_string();
    let problem = match detail.split(" at line ").next().unwrap_or_default() {
        "key must be a string" => "Expected '}'",
        "expected `:`" => "Expected ':'",
        "expected `,` or `}`" => "Expected '}'",
        "expected `,` or `]`" => "Expected ']'",
        "trailing characters" => "Unexpected trailing characters",
        "EOF while parsing an object"
        | "EOF while parsing a list"
        | "EOF while parsing a value" => "Unexpected EOF",
        "EOF while parsing a string" => "Unterminated string",
        _ => "Unexpected identifier",
    };
    format!("JSON Parse error: {problem}")
}

const TIME_FORM: &str = r#"seconds ("1.5"), frames ("45f"), or "MM:SS""#;

fn time(s: &str) -> Option<f64> {
    let s = s.trim();
    if let Some(value) = s.strip_suffix(['f', 'F'])
        && value
            .trim_start_matches('-')
            .split('.')
            .all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
    {
        return value.parse::<f64>().ok().map(|frames| frames / 30.0);
    }
    if s.contains(':') {
        let mut count = 0;
        let mut seconds = 0.0;
        for part in s.strip_prefix('-').unwrap_or(s).split(':') {
            let value = if part.trim().is_empty() {
                0.0
            } else {
                numeric(part).as_f64()?
            };
            count += 1;
            seconds = seconds * 60.0 + value;
        }
        return matches!(count, 2 | 3).then_some(if s.starts_with('-') {
            -seconds
        } else {
            seconds
        });
    }
    let mut prefix = s;
    while !prefix.is_empty() {
        if let Ok(seconds) = prefix.parse::<f64>() {
            return seconds.is_finite().then_some(seconds);
        }
        prefix = &prefix[..prefix.char_indices().next_back()?.0];
    }
    None
}

fn field(schema: &Value, value: &Value) -> Option<String> {
    if let Some(options) = schema["enum"].as_array()
        && !options.contains(value)
    {
        return Some(format!(
            "Invalid option: expected one of {}",
            options
                .iter()
                .map(Value::to_string)
                .collect::<Vec<_>>()
                .join("|")
        ));
    }
    let actual = match value {
        Value::String(_) => "string",
        Value::Number(_) => "number",
        Value::Bool(_) => "boolean",
        Value::Null => "null",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    };
    let expected = schema["type"].as_str().unwrap_or("");
    if !expected.is_empty() && actual != expected && !(expected == "integer" && actual == "number")
    {
        let expected = if expected == "integer" {
            "number"
        } else {
            expected
        };
        let actual = if actual == "null" && expected == "number" {
            "NaN"
        } else {
            actual
        };
        return Some(format!(
            "Invalid input: expected {expected}, received {actual}"
        ));
    }
    if let Some(value) = value.as_str()
        && let Some(min) = schema["minLength"].as_u64()
        && (value.encode_utf16().count() as u64) < min
    {
        return Some(format!(
            "Too small: expected string to have >={min} characters"
        ));
    }
    if let Some(number) = value.as_f64() {
        if expected == "integer" && number.fract() != 0.0 {
            return Some("Invalid input: expected int, received number".into());
        }
        for (name, description, sign, compare) in [
            (
                "minimum",
                "Too small",
                ">=",
                f64::lt as fn(&f64, &f64) -> bool,
            ),
            ("maximum", "Too big", "<=", f64::gt),
            ("exclusiveMinimum", "Too small", ">", f64::le),
        ] {
            if let Some(limit) = schema[name].as_f64()
                && compare(&number, &limit)
            {
                return Some(format!(
                    "{description}: expected number to be {sign}{limit}"
                ));
            }
        }
    }
    None
}

pub(crate) fn input(schema: &Value, input: &Map<String, Value>, name: &str) -> Result<(), Error> {
    let mut issues: Vec<(usize, String)> = Vec::new();
    let mut push = |path: &str, depth, message: String| {
        issues.push((depth, format!("✖ {message}\n  → at {path}")))
    };
    let mut window = [None; 2];
    if let Some(properties) = schema["properties"].as_object() {
        for (key, spec) in properties {
            let Some(value) = input.get(key) else {
                continue;
            };
            if let Some(issue) = field(spec, value) {
                push(key, 1, issue);
            }
            let time_value = |text: &str| match time(text) {
                None => Err(format!("expected a time — {TIME_FORM} (got \"{text}\")")),
                Some(seconds) if seconds < 0.0 => {
                    Err(format!("expected a non-negative time — {TIME_FORM}"))
                }
                Some(seconds) => Ok(seconds),
            };
            match key.as_str() {
                "start" | "end" if spec.get("anyOf").is_some() => {
                    if let Some(text) = value.as_str() {
                        match time_value(text) {
                            Ok(seconds) => window[usize::from(key == "end")] = Some(seconds),
                            Err(issue) => push(key, 1, issue),
                        }
                    }
                }
                "times" => {
                    for (index, value) in value.as_array().into_iter().flatten().enumerate() {
                        if let Some(text) = value.as_str()
                            && let Err(issue) = time_value(text)
                        {
                            push(&format!("times[{index}]"), 2, issue);
                        }
                    }
                }
                _ => {}
            }
        }
    }
    if issues.is_empty() {
        let mut push =
            |path: &str, message: String| issues.push((1, format!("✖ {message}\n  → at {path}")));
        let times = input.get("times").and_then(Value::as_array);
        let count = input.get("count").and_then(Value::as_u64);
        let auto = input.get("auto").is_some();
        let requested = count
            .or_else(|| times.map(|times| times.len() as u64))
            .unwrap_or(1);
        if name == "grab" {
            if times.is_some() && count.is_some() {
                push("count", "pass either times or count, not both".into());
            }
            if times.is_some() && auto {
                push(
                    "times",
                    "auto picks its own timestamps; it cannot be combined with times".into(),
                );
            }
            if window.iter().any(Option::is_some) && count.is_none() && !auto {
                push(
                    "start",
                    "start and end only apply together with count or auto".into(),
                );
            }
        }
        if let [Some(start), Some(end)] = window
            && start >= end
        {
            push(
                "end",
                format!("start ({start}s) must be less than end ({end}s)"),
            );
        }
        if name == "grab" && input.get("uncapped").is_none() && requested > 100 {
            push(
                if count.is_some() { "count" } else { "times" },
                format!(
                    "grabbing {requested} frames exceeds the 100-frame cap; pass uncapped: true to override"
                ),
            );
        }
        if input.get("perSheet").is_some() && input.get("separate").is_some() {
            push(
                "perSheet",
                "perSheet lays out contact sheets; it cannot be combined with separate: true"
                    .into(),
            );
        }
    }
    if issues.is_empty() {
        Ok(())
    } else {
        issues.sort_by_key(|(depth, _)| *depth);
        Err(issues
            .into_iter()
            .map(|(_, message)| message)
            .collect::<Vec<_>>()
            .join("\n")
            .into())
    }
}
