/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

mod transport;
mod validate;

use clap::{Arg, ArgAction, Command, error::ErrorKind};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::{
    env,
    path::{Component, Path, PathBuf},
    process::ExitCode,
};
use transport::{Error, Session};

const SMOKE: bool = cfg!(feature = "smoke");
const CUTOVER: bool = cfg!(feature = "cutover");
const NAME: &str = if SMOKE {
    "orbital-smoke"
} else if CUTOVER {
    "diffusion"
} else {
    "orbital"
};
const PRODUCT: &str = if CUTOVER {
    "Diffusion Studio"
} else {
    "Orbital Studio"
};
const PROFILE: &str = if SMOKE {
    "studio.orbital.editor.smoke"
} else if CUTOVER {
    "studio.diffusion.editor"
} else {
    "studio.orbital.editor"
};

#[derive(Deserialize)]
struct Contract {
    version: String,
    help: String,
    commands: indexmap::IndexMap<String, Tool>,
    defaults: Map<String, Value>,
}

#[derive(Deserialize)]
struct Tool {
    help: String,
    alias: Option<String>,
    args: Vec<Position>,
    options: Vec<OptionSpec>,
    schema: Value,
}

#[derive(Deserialize)]
struct Position {
    name: String,
    required: bool,
    choices: Option<Vec<String>>,
}

#[derive(Deserialize)]
struct OptionSpec {
    long: String,
    short: Option<String>,
    value: bool,
    variadic: bool,
    numeric: bool,
}

fn command(contract: &Contract) -> Command {
    let mut cli = Command::new(NAME)
        .disable_help_flag(true)
        .disable_help_subcommand(true)
        .arg(
            Arg::new("help")
                .short('h')
                .long("help")
                .action(ArgAction::SetTrue),
        )
        .arg(
            Arg::new("version")
                .short('V')
                .long("version")
                .action(ArgAction::SetTrue),
        );
    for (name, tool) in &contract.commands {
        let mut sub = Command::new(name.clone()).args_override_self(true).arg(
            Arg::new("help")
                .short('h')
                .long("help")
                .action(ArgAction::Help),
        );
        if let Some(alias) = &tool.alias {
            sub = sub.alias(alias.clone());
        }
        for pos in &tool.args {
            sub = sub.arg(Arg::new(pos.name.clone()).required(pos.required));
        }
        for spec in &tool.options {
            let key = &spec.long[2..];
            let mut arg = Arg::new(key.to_owned()).long(key.to_owned());
            if let Some(short) = &spec.short {
                arg = arg.short(short.as_bytes()[1] as char);
            }
            arg = if spec.variadic {
                arg.num_args(1..)
                    .allow_negative_numbers(true)
                    .action(ArgAction::Append)
            } else if spec.value {
                arg.allow_hyphen_values(true).action(ArgAction::Set)
            } else {
                arg.action(ArgAction::SetTrue)
            };
            sub = sub.arg(arg);
        }
        cli = cli.subcommand(sub);
    }
    cli
}

fn help(contract: &Contract, name: Option<&str>) -> Option<String> {
    let identity: Value = serde_json::from_str(if SMOKE {
        include_str!("../smoke.json")
    } else {
        include_str!("../cutover.json")
    })
    .expect("valid identity contract");
    match name {
        None => Some(
            if SMOKE || CUTOVER {
                identity["help"].as_str().unwrap()
            } else {
                &contract.help
            }
            .to_owned(),
        ),
        Some(name) => {
            let (canonical, tool) = contract
                .commands
                .iter()
                .find(|(key, tool)| **key == name || tool.alias.as_deref() == Some(name))?;
            let help = identity["commands"][canonical]["help"]
                .as_str()
                .filter(|_| SMOKE || CUTOVER)
                .unwrap_or(&tool.help);
            if let Some(rest) = help.strip_prefix("Usage: orbital ") {
                Some(format!("Usage: {NAME} {rest}"))
            } else {
                Some(help.to_owned())
            }
        }
    }
}

fn abs(path: &str) -> Result<String, Error> {
    let full = env::current_dir()?.join(path);
    let mut normalized = PathBuf::new();
    for component in full.components() {
        match component {
            Component::ParentDir if normalized.parent().is_some() => {
                normalized.pop();
            }
            Component::ParentDir | Component::CurDir => {}
            _ => normalized.push(component),
        }
    }
    Ok(normalized.to_string_lossy().into_owned())
}

fn asset(path: &str) -> &str {
    path.strip_prefix("./").unwrap_or(path)
}

fn resolve_refs(value: &mut Value) {
    match value {
        Value::Object(items) => {
            if items.len() == 1
                && let Some(path) = items.get_mut("path")
                && let Some(text) = path.as_str()
            {
                *path = json!(asset(text));
            } else {
                items.values_mut().for_each(resolve_refs);
            }
        }
        Value::Array(items) => items.iter_mut().for_each(resolve_refs),
        _ => {}
    }
}

fn key(flag: &str) -> String {
    let mut words = flag.split('-');
    let mut result = words.next().unwrap_or_default().to_owned();
    for word in words {
        let mut chars = word.chars();
        if let Some(initial) = chars.next() {
            result.push(initial.to_ascii_uppercase());
            result.push_str(chars.as_str());
        }
    }
    result
}

fn numeric(text: &str) -> Value {
    let text = text.trim();
    let base = [("0x", 16), ("0b", 2), ("0o", 8)]
        .into_iter()
        .find_map(|(prefix, radix)| {
            text.to_ascii_lowercase()
                .strip_prefix(prefix)
                .and_then(|digits| u64::from_str_radix(digits, radix).ok())
        });
    let n = base.map(|n| n as f64).or_else(|| text.parse::<f64>().ok());
    match n {
        Some(n) if n.is_finite() && n.fract() == 0.0 && n.abs() < i64::MAX as f64 => {
            json!(n as i64)
        }
        Some(n) if n.is_finite() => json!(n),
        _ => Value::Null,
    }
}

fn execute(contract: &Contract, args: &[String]) -> Result<u8, Error> {
    let args = if matches!(args.first().map(String::as_str), Some("media" | "m")) {
        &args[1..]
    } else {
        args
    };
    if args.is_empty()
        || matches!(
            args.first().map(String::as_str),
            Some("-h" | "--help" | "help")
        )
    {
        let target = if args.first().is_some_and(|arg| arg == "help") {
            args.get(1).map(String::as_str)
        } else {
            None
        };
        if args.is_empty() || target.is_some_and(|name| help(contract, Some(name)).is_none()) {
            eprint!("{}", help(contract, None).unwrap());
            return Ok(1);
        }
        print!("{}", help(contract, target).unwrap());
        return Ok(0);
    }
    let matched = match command(contract)
        .try_get_matches_from(std::iter::once(NAME).chain(args.iter().map(String::as_str)))
    {
        Ok(matched) => matched,
        Err(error) => {
            let name = args.first().map(String::as_str);
            if error.kind() == ErrorKind::DisplayHelp {
                print!(
                    "{}",
                    help(contract, name).unwrap_or_else(|| help(contract, None).unwrap())
                );
                return Ok(0);
            }
            let tool = name.and_then(|name| {
                contract.commands.get(name).or_else(|| {
                    contract
                        .commands
                        .values()
                        .find(|tool| tool.alias.as_deref() == Some(name))
                })
            });
            return Err(validate::parse_error(&error, name, tool, args).into());
        }
    };
    if matched.get_flag("version") {
        println!("{}", contract.version);
        return Ok(0);
    }
    if matched.get_flag("help") {
        print!("{}", help(contract, None).unwrap());
        return Ok(0);
    }
    let Some((mut name, args)) = matched.subcommand() else {
        return Ok(0);
    };
    let tool = &contract.commands[name];
    let arg = |key| args.get_one::<String>(key).map(String::as_str);
    let mut input = Map::new();
    for spec in &tool.options {
        let option = &spec.long[2..];
        let value = if spec.variadic {
            args.get_many::<String>(option)
                .map(|values| json!(values.collect::<Vec<_>>()))
        } else if spec.value {
            arg(option).map(|text| {
                if spec.numeric {
                    numeric(text)
                } else {
                    json!(text)
                }
            })
        } else {
            args.get_flag(option).then_some(Value::Bool(true))
        };
        if let Some(value) = value {
            input.insert(key(option), value);
        }
    }
    match name {
        "mcp" => return transport::proxy(input.contains_key("byok")).map(|()| 0),
        "open" => {
            transport::ensure_running(input.contains_key("background"))?;
            input.clear();
            if let Some(path) = arg("path") {
                input.insert("dir".into(), json!(abs(path)?));
            } else {
                return Ok(0);
            }
        }
        "generate" => {
            let pos = &tool.args[0];
            let model = arg("model").or_else(|| {
                input
                    .get("provider")
                    .and_then(Value::as_str)
                    .and_then(|p| contract.defaults.get(p))
                    .and_then(Value::as_str)
            });
            if let Some(named) = arg("model")
                && let Some(choices) = &pos.choices
                && !choices.iter().any(|choice| choice == named)
            {
                return Err(format!("error: command-argument value '{named}' is invalid for argument 'model'. Allowed choices are {}.", choices.join(", ")).into());
            }
            let model = model
                .ok_or("a model is required (or --provider, for its default model).")?
                .to_owned();
            let mut fields = match arg("fields") {
                None => json!({}),
                Some(text) => serde_json::from_str::<Value>(text).map_err(|e| {
                    format!("fields is not valid JSON: {}", validate::json_error(&e))
                })?,
            };
            let parsed = fields.as_object().ok_or("fields must be a JSON object.")?;
            if input.contains_key("provider") || parsed.contains_key("provider") {
                for flag in ["estimate", "maxCredits"] {
                    if input.contains_key(flag) || parsed.contains_key(flag) {
                        return Err(format!("{flag} is a Cloud-only option and is not supported with --provider (BYOK)").into());
                    }
                }
            }
            resolve_refs(&mut fields);
            let mut request = fields.as_object_mut().map(std::mem::take).unwrap();
            for flag in ["output", "maxCredits", "estimate"] {
                request.shift_remove(flag);
            }
            request.insert("model".into(), json!(model));
            if let Some(path) = input.get_mut("output")
                && let Some(text) = path.as_str()
                && (text.starts_with('.') || Path::new(text).is_absolute())
            {
                *path = json!(abs(text)?);
            }
            request.extend(input);
            input = request;
        }
        "report" if input.shift_remove("byok").is_some() => {
            if arg("title").is_some() || !input.is_empty() {
                return Err("Use report --byok alone.".into());
            }
            name = "logs";
            input.insert("byok".into(), json!(true));
        }
        "report" => {
            let title = arg("title")
                .filter(|title| !title.is_empty())
                .ok_or("A title is required to file an issue.")?;
            input.insert("title".into(), json!(title));
        }
        "window" => {
            if let Some(state) = arg("state") {
                let visible = match state {
                    "show" => true,
                    "hide" => false,
                    _ => return Err(format!("Expected show or hide, got \"{state}\".").into()),
                };
                input.insert("visible".into(), json!(visible));
            }
        }
        _ => {
            for position in &tool.args {
                if let Some(text) = arg(position.name.as_str()) {
                    match position.name.as_str() {
                        "path" => input.insert("path".into(), json!(asset(text))),
                        "output" if name == "export" => input.insert(
                            "path".into(),
                            json!(if text.is_empty() {
                                String::new()
                            } else {
                                abs(text)?
                            }),
                        ),
                        key => input.insert(key.into(), json!(text)),
                    };
                }
            }
            if let Some(path) = input.get_mut("output")
                && let Some(text) = path.as_str()
                && !text.is_empty()
            {
                *path = json!(abs(text)?);
            }
        }
    }
    if !matches!(name, "check" | "job") {
        validate::input(&contract.commands[name].schema, &input, name)?;
    }
    let output = Session::call(name, input, &contract.version)?;
    println!(
        "{}",
        output
            .as_ref()
            .map(Value::to_string)
            .unwrap_or_else(|| "undefined".into())
    );
    let failed = output.is_some_and(|value| {
        (name == "job" && matches!(value["status"].as_str(), Some("failed" | "canceled")))
            || (name == "check"
                && value["issues"]
                    .as_array()
                    .is_some_and(|issues| issues.iter().any(|issue| issue["severity"] == "error")))
    });
    Ok(u8::from(failed))
}

fn main() -> ExitCode {
    let contract =
        serde_json::from_str(include_str!("../standard.json")).expect("valid command contract");
    match execute(&contract, &env::args().skip(1).collect::<Vec<_>>()) {
        Ok(code) => ExitCode::from(code),
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}
