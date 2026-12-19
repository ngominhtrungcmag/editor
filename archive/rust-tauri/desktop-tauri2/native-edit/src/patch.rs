/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, you can obtain one at https://mozilla.org/MPL/2.0/. */

use std::ops::Range;

use serde_json::Value;

use crate::syntax::{Child, Element, bytes};
use crate::{Props, identifier};

pub(crate) type Patch = (Range<usize>, String);

pub(crate) fn apply(source: &mut String, mut patches: Vec<Patch>) -> Result<(), ()> {
    patches.sort_by_key(|(range, _)| (range.start, range.end));
    let mut boundary = source.len();
    for (range, text) in patches.into_iter().rev() {
        if range.end > boundary || source.get(range.clone()).is_none() {
            return Err(());
        }
        boundary = range.start;
        source.replace_range(range, &text);
    }
    Ok(())
}

fn literal(value: &Value) -> String {
    match value {
        Value::Number(number) => {
            let scaled = number.as_f64().unwrap_or_default() * 100.0;
            let rounded = if scaled - scaled.floor() >= 0.5 {
                scaled.ceil()
            } else {
                scaled.floor()
            } / 100.0;
            if scaled.is_infinite() {
                if scaled.is_sign_positive() {
                    "Infinity".into()
                } else {
                    "-Infinity".into()
                }
            } else if rounded == 0.0 {
                "0".into()
            } else if rounded.abs() >= 1e21 {
                let scientific = format!("{rounded:e}");
                scientific.replace('e', "e+")
            } else {
                rounded.to_string()
            }
        }
        Value::Array(values) => format!(
            "[{}]",
            values.iter().map(literal).collect::<Vec<_>>().join(", ")
        ),
        Value::Object(values) if !values.is_empty() => {
            let fields = values
                .iter()
                .map(|(key, value)| {
                    let key = if identifier(key) {
                        key.clone()
                    } else {
                        Value::String(key.clone()).to_string()
                    };
                    format!("{key}: {}", literal(value))
                })
                .collect::<Vec<_>>();
            format!("{{ {} }}", fields.join(", "))
        }
        _ => value.to_string(),
    }
}

fn attribute(name: &str, value: &Value) -> String {
    match value {
        Value::Bool(true) => name.to_owned(),
        Value::Bool(false) => String::new(),
        Value::String(text)
            if !text.contains(|c: char| {
                c.is_control() || matches!(c, '"' | '&' | '\u{2028}' | '\u{2029}')
            }) =>
        {
            format!("{name}=\"{text}\"")
        }
        _ => format!("{name}={{{}}}", literal(value)),
    }
}

pub(crate) fn new_attributes(props: &Props) -> String {
    props
        .iter()
        .filter(|(_, value)| **value != Value::Bool(false))
        .map(|(name, value)| format!(" {}", attribute(name, value)))
        .collect()
}

pub(crate) fn jsx_text(text: &str) -> String {
    if !text.is_empty()
        && text.trim_matches(crate::js_space) == text
        && !text.contains(['\n', '{', '}', '<', '>', '&'])
    {
        text.to_owned()
    } else {
        format!("{{{}}}", Value::String(text.to_owned()))
    }
}

pub(crate) fn content(text: &str) -> String {
    if text.is_empty() {
        String::new()
    } else {
        jsx_text(text)
    }
}

pub(crate) fn attributes(
    source: &str,
    element: &Element,
    props: &Props,
    id: Option<&str>,
    remove_spreads: bool,
) -> Vec<Patch> {
    let mut patches = Vec::new();
    let mut added = String::new();
    for (name, value) in props {
        let spelling = attribute(name, value);
        if let Some(attr) = element.attr(name) {
            let range = bytes(attr.span);
            if spelling.is_empty() {
                patches.push((
                    source[..range.start].trim_end().len()..range.end,
                    String::new(),
                ));
            } else {
                let initializer = &spelling[name.len()..];
                if let Some(value) = attr.value.filter(|_| !initializer.is_empty()) {
                    patches.push((bytes(value), initializer[1..].to_owned()));
                } else {
                    patches.push((attr.name_end..range.end, initializer.to_owned()));
                }
            }
        } else if !spelling.is_empty() {
            added.push(' ');
            added.push_str(&spelling);
        }
    }
    if remove_spreads {
        for attr in element.attrs.iter().filter(|attr| attr.spread) {
            let range = bytes(attr.span);
            patches.push((
                source[..range.start].trim_end().len()..range.end,
                String::new(),
            ));
        }
    }
    if let Some(id) = id {
        let spelling = format!("id=\"{id}\"");
        if let Some(attr) = element
            .attr("id")
            .filter(|attr| remove_spreads && attr.raw_id.is_some())
        {
            patches.push((bytes(attr.span), spelling));
        } else {
            added.push(' ');
            added.push_str(&spelling);
        }
    }
    if !added.is_empty() {
        let at = element
            .attrs
            .last()
            .map_or(element.name_end, |attr| bytes(attr.span).end);
        patches.push((at..at, added));
    }
    patches
}

pub(crate) fn text(source: &str, element: &Element, new_text: &str) -> Vec<Patch> {
    let content = content(new_text);
    if element.closing.is_none() {
        let slash = bytes(element.opening).end - 2;
        let at = source[..slash].trim_end().len();
        return vec![(at..slash + 2, format!(">{content}</{}>", element.name))];
    }
    let mut ranges = element.children.iter().filter_map(|child| match child {
        Child::Expression(span, true) => Some(bytes(*span)),
        Child::Text(span) if !child.blank(source) => {
            let mut range = bytes(*span);
            let raw = &source[range.clone()];
            let left = raw.trim_start_matches([' ', '\t']);
            if let Some(rest) = left.strip_prefix('\n') {
                range.start = range.end - rest.trim_start().len();
            }
            let right = raw.trim_end_matches([' ', '\t']);
            if let Some(rest) = right.strip_suffix('\n') {
                range.end = bytes(*span).start + rest.trim_end().len();
            }
            Some(range)
        }
        _ => None,
    });
    let at = bytes(element.opening).end;
    let first = ranges.next().unwrap_or(at..at);
    std::iter::once((first, content))
        .chain(ranges.map(|range| (range, String::new())))
        .collect()
}

fn line_start(source: &str, at: usize) -> usize {
    source[..at].rfind('\n').map_or(0, |offset| offset + 1)
}

pub(crate) fn indent(source: &str, at: usize) -> &str {
    let line = &source[line_start(source, at)..at];
    &line[..line.len() - line.trim_start_matches([' ', '\t']).len()]
}

pub(crate) fn child_indent(source: &str, at: usize) -> String {
    let unit = source
        .lines()
        .find_map(|line| {
            let rest = line.trim_start_matches([' ', '\t']);
            (!rest.is_empty() && rest.len() < line.len()).then(|| {
                if line.starts_with('\t') {
                    "\t"
                } else if line.len() - rest.len() >= 8 {
                    "        "
                } else if line.len() - rest.len() >= 4 {
                    "    "
                } else {
                    "  "
                }
            })
        })
        .unwrap_or("  ");
    format!("{}{unit}", indent(source, at))
}

pub(crate) fn insert_child(
    source: &str,
    parent: &Element,
    child: &str,
    before: Option<&Element>,
) -> Patch {
    let parent_start = bytes(parent.span).start;
    let indent = indent(source, parent_start);
    let child_indent = child_indent(source, parent_start);
    if let Some(anchor) = before {
        let at = bytes(anchor.span).start;
        let line = line_start(source, at);
        let prefix = &source[line..at];
        if prefix.trim().is_empty() {
            return (line..line, format!("{prefix}{child}\n"));
        }
        return (at..at, format!("{child} "));
    }
    if let Some(closing) = parent.closing {
        let at = bytes(closing).start;
        let line = line_start(source, at);
        if source[line..at].trim().is_empty() {
            return (line..line, format!("{child_indent}{child}\n"));
        }
        return (at..at, format!("\n{child_indent}{child}\n{indent}"));
    }

    let slash = bytes(parent.opening).end - 2;
    let at = source[..slash].trim_end().len();
    (
        at..slash + 2,
        format!(">\n{child_indent}{child}\n{indent}</{}>", parent.name),
    )
}

pub(crate) fn cut(source: &str, element: &Element) -> Range<usize> {
    let range = bytes(element.span);
    let line = line_start(source, range.start);
    let rest = &source[range.end..];
    let trailing = rest.find('\n').map_or(rest, |offset| &rest[..=offset]);
    if source[line..range.start].trim().is_empty() && trailing.trim().is_empty() {
        line..range.end + trailing.len()
    } else {
        range
    }
}

pub(crate) fn reindent(text: &str, from: &str, to: &str) -> String {
    if from == to {
        return text.to_owned();
    }
    let mut lines = text.split('\n');
    let mut result = lines.next().unwrap_or_default().to_owned();
    for line in lines {
        result.push('\n');
        if let Some(line) = line.strip_prefix(from) {
            result.push_str(to);
            result.push_str(line);
        } else {
            result.push_str(line);
        }
    }
    result
}
