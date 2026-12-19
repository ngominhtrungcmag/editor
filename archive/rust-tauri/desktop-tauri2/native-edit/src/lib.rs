/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, you can obtain one at https://mozilla.org/MPL/2.0/. */

mod patch;
mod syntax;
mod writer;

use std::collections::{BTreeMap, HashMap, HashSet};

use serde::Deserialize;
use serde_json::{Map, Value, json};

use syntax::{Element, bytes, composition};

type Props = Map<String, Value>;
type Ids = BTreeMap<String, String>;
type Records = BTreeMap<String, IterationElement>;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
enum Edit {
    Set {
        source: String,
        props: Props,
        text: Option<String>,
    },
    Insert {
        source: String,
        parent: String,
        before: Option<String>,
        tag: String,
        props: Props,
        text: Option<String>,
    },
    Move {
        source: String,
        parent: String,
        before: Option<String>,
    },
    Remove {
        source: String,
    },
    Unroll {
        source: String,
        iterations: Vec<Records>,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct IterationElement {
    props: Props,
    text: Option<String>,
    pending: Option<String>,
}

impl Edit {
    fn source(&self) -> &str {
        match self {
            Self::Set { source, .. }
            | Self::Insert { source, .. }
            | Self::Move { source, .. }
            | Self::Remove { source }
            | Self::Unroll { source, .. } => source,
        }
    }

    fn structural(&self) -> bool {
        matches!(
            self,
            Self::Move { .. } | Self::Remove { .. } | Self::Unroll { .. }
        )
    }
}

fn address(id: &str) -> Option<(&str, &str)> {
    id.rsplit_once(':').filter(|(_, suffix)| !suffix.is_empty())
}

fn js_space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

fn positional(suffix: &str) -> Option<f64> {
    let suffix = suffix.trim_matches(js_space);
    if suffix.is_empty() {
        return Some(0.0);
    }
    for (prefix, radix) in [("0x", 16), ("0o", 8), ("0b", 2)] {
        if suffix
            .get(..2)
            .is_some_and(|start| start.eq_ignore_ascii_case(prefix))
        {
            let digits = &suffix[2..];
            if digits.is_empty() {
                return None;
            }
            let number = digits.chars().try_fold(0.0, |number, digit| {
                Some(number * f64::from(radix) + f64::from(digit.to_digit(radix)?))
            })?;
            return number.is_finite().then_some(number);
        }
    }
    let value = suffix.parse::<f64>().ok()?;
    (value.is_finite() && value.fract() == 0.0).then_some(value)
}

fn safe_file(file: &str) -> bool {
    [".tsx", ".ts", ".jsx", ".js"]
        .iter()
        .any(|ext| file.ends_with(ext))
        && !file.contains(['\\', '\0'])
        && file
            .split('/')
            .all(|part| !part.is_empty() && !part.starts_with('.') && part != "node_modules")
}

fn identifier(name: &str) -> bool {
    let mut bytes = name.bytes();
    bytes
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || matches!(c, b'_' | b'$'))
        && bytes.all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'$'))
}

fn reserved_prop(name: &str) -> bool {
    matches!(
        name,
        "__source" | "__loop" | "__proto__" | "innerHTML" | "outerHTML" | "srcdoc"
    )
}

fn unsafe_loop_prop(name: &str) -> bool {
    reserved_prop(name)
        || name.eq_ignore_ascii_case("ref")
        || name
            .get(..2)
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case("on"))
}

fn valid_props(props: &Props) -> bool {
    props.keys().all(|name| {
        identifier(name)
            && name != "id"
            && !reserved_prop(name)
            && !name
                .strip_prefix("on")
                .and_then(|rest| rest.as_bytes().first())
                .is_some_and(u8::is_ascii_uppercase)
    })
}

fn safe_literal(value: &Value) -> bool {
    match value {
        Value::Number(n) => n.as_f64().is_some_and(|n| (n * 100.0).is_finite()),
        Value::Array(values) => values.iter().all(safe_literal),
        Value::Object(values) => values
            .iter()
            .all(|(key, value)| key != "__proto__" && safe_literal(value)),
        _ => true,
    }
}

fn unsafe_tag(tag: &str) -> bool {
    ["html", "htmlPaint", "iframe"]
        .iter()
        .any(|name| name.eq_ignore_ascii_case(tag))
}

fn pending_iteration(id: &str) -> bool {
    id.strip_prefix("pending#").is_some_and(|suffix| {
        !suffix.is_empty()
            && suffix.len() <= 16
            && !suffix.starts_with('0')
            && suffix.bytes().all(|c| c.is_ascii_digit())
    })
}

fn pending_insert(id: &str) -> bool {
    !id.is_empty()
        && id.encode_utf16().count() <= 200
        && !id.contains(js_space)
        && !matches!(
            id,
            "__proto__"
                | "constructor"
                | "__defineGetter__"
                | "__defineSetter__"
                | "hasOwnProperty"
                | "__lookupGetter__"
                | "__lookupSetter__"
                | "isPrototypeOf"
                | "propertyIsEnumerable"
                | "toString"
                | "valueOf"
                | "toLocaleString"
        )
}

fn source_file<'a>(pending: &HashMap<&str, &'a str>, id: &'a str) -> Option<&'a str> {
    pending
        .get(id)
        .copied()
        .or_else(|| address(id).map(|(file, _)| file))
}

fn group<'a>(
    sources: &BTreeMap<String, String>,
    edits: &'a [Edit],
    pending: &mut HashMap<&'a str, &'a str>,
) -> Result<Vec<(&'a str, Vec<&'a Edit>)>, String> {
    let mut order = Vec::<(&str, Vec<&Edit>)>::new();
    let mut grouped = HashMap::<&str, usize>::new();
    let (mut iterations, mut elements, mut properties) = (0, 0, 0);
    for edit in edits {
        let id = match edit {
            Edit::Insert { parent, .. } => parent,
            _ => edit.source(),
        };
        let file = source_file(pending, id)
            .filter(|file| sources.contains_key(*file))
            .ok_or(
                "Project edit is outside the approved JSX sources or contains invalid properties.",
            )?;
        match edit {
            Edit::Set { props, .. } | Edit::Insert { props, .. } if !valid_props(props) => {
                return Err("Project edit is outside the approved JSX sources or contains invalid properties.".into());
            }
            _ => {}
        }
        if let Edit::Insert { source, tag, .. } = edit {
            if !pending_insert(source)
                || source_file(pending, source).is_some_and(|file| sources.contains_key(file))
                || !composition(tag)
                || tag == "stage"
                || unsafe_tag(tag)
            {
                return Err("Invalid composition insert.".into());
            }
            pending.insert(source, file);
        }
        if let Edit::Insert { parent, before, .. } | Edit::Move { parent, before, .. } = edit
            && (source_file(pending, parent) != Some(file)
                || before
                    .as_deref()
                    .is_some_and(|id| source_file(pending, id) != Some(file)))
        {
            return Err("A composition edit must stay within one JSX file.".into());
        }
        if let Edit::Unroll {
            source,
            iterations: copies,
        } = edit
        {
            iterations += copies.len();
            if copies.is_empty() || iterations > 64 || pending.contains_key(source.as_str()) {
                return Err("Unsupported loop expansion.".into());
            }
            for (index, records) in copies.iter().enumerate() {
                elements += records.len();
                if records.is_empty() || elements > 256 {
                    return Err("Loop expansion exceeds the element limit.".into());
                }
                for (id, record) in records {
                    properties += record.props.len();
                    if properties > 2048 {
                        return Err("Loop expansion exceeds the property limit.".into());
                    }
                    if address(id).map(|(file, _)| file) != Some(file)
                        || !valid_props(&record.props)
                        || !record
                            .props
                            .iter()
                            .all(|(name, value)| !unsafe_loop_prop(name) && safe_literal(value))
                    {
                        return Err("Invalid loop iteration properties.".into());
                    }
                    match &record.pending {
                        None if index == 0 => {}
                        Some(id)
                            if index != 0
                                && pending_iteration(id)
                                && !pending.contains_key(id.as_str()) =>
                        {
                            pending.insert(id, file);
                        }
                        _ => return Err("Invalid or duplicate loop iteration address.".into()),
                    }
                }
            }
        }
        let index = *grouped.entry(file).or_insert_with(|| {
            let index = order.len();
            order.push((file, Vec::new()));
            index
        });
        order[index].1.push(edit);
    }
    Ok(order)
}

fn stamped_address(file: &str, index: usize, element: &Element) -> String {
    let locator = element.attrs.iter().rev().find_map(|attr| {
        (attr.name.as_deref() == Some("id"))
            .then_some(attr.literal.as_deref())
            .flatten()
    });
    match locator {
        Some(id) => format!("{file}:{id}"),
        None => format!("{file}:{index}"),
    }
}

fn eligible_loop(elements: &[Element], element: &Element) -> Option<usize> {
    let index = element.enclosing_loop?;
    let control = &elements[index];
    let parent = &elements[control.parent?];
    (element.canonical
        && !unsafe_tag(&element.name)
        && !element.name.eq_ignore_ascii_case("stage")
        && control.solid_loop
        && parent.has_child(control)
        && composition(&parent.name)
        && !unsafe_tag(&parent.name))
    .then_some(index)
}

fn check_loop(
    body: &HashMap<String, &Element>,
    iterations: &[Records],
    unique: impl Fn(&str) -> bool,
) -> Result<(), String> {
    for element in body.values() {
        let mut names = HashSet::new();
        if element
            .attrs
            .iter()
            .filter_map(|attr| attr.name.as_deref())
            .any(|name| !names.insert(name))
        {
            return Err("Loop body contains duplicate JSX attributes.".into());
        }
    }
    for records in iterations {
        if records.len() != body.len() {
            return Err("Loop iteration does not match its body.".into());
        }
        for (id, element) in body {
            let Some(record) = records.get(id) else {
                return Err("Loop body contains unsupported elements or attributes.".into());
            };
            if !unique(id)
                || record.text.as_ref().is_some_and(|text| {
                    !element.is_text() || (element.closing.is_none() && !text.is_empty())
                })
                || element.attrs.iter().any(|attr| match attr.name.as_deref() {
                    Some("id") => false,
                    Some(name) => {
                        unsafe_loop_prop(name)
                            || (!record.props.contains_key(name)
                                && attr.value.is_some()
                                && attr.literal.is_none())
                    }
                    None => !attr.spread,
                })
            {
                return Err("Loop body contains unsupported elements or attributes.".into());
            }
        }
    }
    Ok(())
}

fn stabilize(
    file: &str,
    source: &mut String,
    elements: &[Element],
    edits: &[&Edit],
    pending: &HashMap<&str, &str>,
    expansion: &mut usize,
) -> Result<Ids, String> {
    let mut addresses = HashMap::<String, Option<usize>>::new();
    let mut loops = HashMap::<usize, HashMap<String, &Element>>::new();
    let mut loop_of = HashMap::new();
    let mut ids = Ids::new();
    let mut patches = Vec::new();
    for (index, element) in elements
        .iter()
        .enumerate()
        .filter(|(_, element)| element.stamped)
    {
        let id = stamped_address(file, index, element);
        let numeric = address(&id).is_some_and(|(_, suffix)| positional(suffix).is_some());
        if addresses.insert(id.clone(), Some(index)).is_some() {
            if numeric {
                return Err("Ambiguous positional JSX address.".into());
            }
            addresses.insert(id.clone(), None);
        }
        if let Some(control) = eligible_loop(elements, element) {
            loop_of.insert(id.clone(), control);
            loops
                .entry(control)
                .or_default()
                .insert(id.clone(), element);
        }
        if numeric {
            let stable = format!("t{}", uuid::Uuid::new_v4());
            let range = element
                .attr("id")
                .map_or(element.name_end..element.name_end, |attr| bytes(attr.span));
            patches.push((range, format!(" id=\"{stable}\"")));
            ids.insert(id, format!("{file}:{stable}"));
        }
    }
    let parent = |id: &str| {
        addresses
            .get(id)
            .copied()
            .flatten()
            .map(|index| &elements[index])
            .filter(|element| !unsafe_tag(&element.name))
    };
    let mut unrolled = HashSet::new();
    for edit in edits {
        match edit {
            Edit::Unroll {
                source: id,
                iterations,
            } => {
                let control = loop_of
                    .get(id)
                    .filter(|&&index| unrolled.insert(index))
                    .ok_or("Unsupported or duplicate loop expansion.")?;
                *expansion += source[bytes(elements[*control].span)]
                    .encode_utf16()
                    .count()
                    * iterations.len();
                if *expansion > 256 * 1024 {
                    return Err("Loop expansion exceeds the source size limit.".into());
                }
                let body = loops
                    .get(control)
                    .ok_or("Loop iteration does not match its body.")?;
                check_loop(body, iterations, |id| parent(id).is_some())?;
            }
            Edit::Move { .. } | Edit::Remove { .. } => {
                let movable = |id: &str| {
                    pending.contains_key(id)
                        || parent(id).is_some_and(|element| {
                            (element.direct_child && !element.name.eq_ignore_ascii_case("stage"))
                                || loop_of
                                    .get(id)
                                    .is_some_and(|control| unrolled.contains(control))
                        })
                };
                let valid = movable(edit.source())
                    && match edit {
                        Edit::Move {
                            parent: destination,
                            before,
                            ..
                        } => {
                            (pending.contains_key(destination.as_str())
                                || parent(destination).is_some())
                                && before.as_deref().is_none_or(movable)
                        }
                        _ => true,
                    };
                if !valid {
                    return Err(
                        "Only composition children can move or be removed from the timeline."
                            .into(),
                    );
                }
            }
            _ => {}
        }
    }
    patch::apply(source, patches).map_err(|_| "Overlapping JSX source addresses.")?;
    Ok(ids)
}

/// Applies renderer edits to an approved UTF-8 snapshot and returns changed source bytes and remaps.
pub fn edit(sources: &BTreeMap<String, String>, edits: Value) -> Result<Value, String> {
    if !sources.keys().all(|file| safe_file(file)) {
        return Err("Invalid compiler snapshot.".into());
    }
    let edits: Vec<Edit> = serde_json::from_value(edits).map_err(|_| "Invalid project edits.")?;
    let mut pending = HashMap::new();
    let grouped = group(sources, &edits, &mut pending)?;
    let mut ids = Ids::new();
    let mut stabilized = Ids::new();
    let mut skipped = Vec::new();
    let mut unrolled = Vec::new();
    let mut files = BTreeMap::new();
    let mut expansion = 0;
    let mut structural = false;
    for (file, edits) in grouped {
        let original = &sources[file];
        let mut source = original.clone();
        let bindings = edits.iter().any(|edit| matches!(edit, Edit::Unroll { .. }));
        let elements = syntax::parse(file, original, bindings);
        let stable = if edits.iter().any(|edit| edit.structural()) {
            structural = true;
            stabilize(
                file,
                &mut source,
                elements
                    .as_deref()
                    .ok_or("Invalid JSX in structurally edited source.")?,
                &edits,
                &pending,
                &mut expansion,
            )?
        } else {
            Ids::new()
        };
        if elements.as_ref().is_some_and(|elements| {
            elements.iter().any(|element| {
                element
                    .attrs
                    .iter()
                    .filter(|attr| attr.name.as_deref() == Some("id"))
                    .nth(1)
                    .is_some()
            })
        }) {
            return Err("Duplicate JSX id attributes.".into());
        }
        let elements = if stable.is_empty() {
            elements
        } else {
            syntax::parse(file, &source, bindings)
        };
        if let Some(written) = elements
            .and_then(|elements| writer::write(file, source, elements, &edits, &stable, bindings))
        {
            skipped.extend(written.skipped);
            ids.extend(written.ids);
            unrolled.extend(written.unrolled);
            if written.source != *original {
                files.insert(file, written.source);
            }
            stabilized.extend(stable);
        } else {
            skipped.extend(edits.iter().map(|edit| edit.source().to_owned()));
        }
    }
    if edits.iter().any(|edit| matches!(edit, Edit::Unroll { .. }))
        && files.values().any(|source| source.len() > 512 * 1024)
    {
        return Err("Edited source exceeds the supported size.".into());
    }
    stabilized.extend(ids);
    let mut output = json!({ "files": files, "skipped": skipped });
    if structural || !stabilized.is_empty() {
        output["ids"] = json!(stabilized);
    }
    if !unrolled.is_empty() {
        output["unrolled"] = json!(unrolled);
    }
    Ok(output)
}
