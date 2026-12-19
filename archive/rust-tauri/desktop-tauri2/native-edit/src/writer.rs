/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, you can obtain one at https://mozilla.org/MPL/2.0/. */

use std::collections::{HashMap, HashSet};

use crate::{Edit, Ids, Records, address, composition, eligible_loop, patch, positional, syntax};
use syntax::{Child, Element, bytes};

pub(crate) struct Written {
    pub(crate) source: String,
    pub(crate) skipped: Vec<String>,
    pub(crate) ids: Ids,
    pub(crate) unrolled: Vec<String>,
}

fn find<'a>(elements: &'a [Element], locator: &str) -> Option<&'a Element> {
    if let Some(position) = positional(locator) {
        return (position >= 0.0 && position < elements.len() as f64)
            .then(|| &elements[position as usize]);
    }
    let mut matches = elements
        .iter()
        .filter(|element| element.id() == Some(locator));
    let found = matches.next()?;
    matches.next().is_none().then_some(found)
}

fn next_id(taken: &mut HashSet<String>) -> String {
    loop {
        let random = uuid::Uuid::new_v4().as_u128();
        let mut digits = [b'0'; 6];
        let mut value = (random % 36_u128.pow(6)) as usize;
        for digit in digits.iter_mut().rev() {
            *digit = b"0123456789abcdefghijklmnopqrstuvwxyz"[value % 36];
            value /= 36;
        }
        let id = String::from_utf8_lossy(&digits).into_owned();
        if positional(&id).is_none() && taken.insert(id.clone()) {
            return id;
        }
    }
}

fn locator<'a>(file: &str, id: &'a str) -> Option<&'a str> {
    let (path, locator) = address(id)?;
    (path == file).then_some(locator)
}

struct Writer<'a> {
    file: &'a str,
    stable: &'a Ids,
    written: Written,
    taken: HashSet<String>,
}

impl Writer<'_> {
    fn label<'a>(&'a self, id: &'a str) -> &'a str {
        self.stable.get(id).map_or(id, String::as_str)
    }

    fn locate<'a>(&self, elements: &'a [Element], id: &str) -> Option<&'a Element> {
        let stable = self.label(id);
        let resolved = self.written.ids.get(stable).map_or(stable, String::as_str);
        find(elements, locator(self.file, resolved)?)
    }

    fn mint(&mut self) -> String {
        next_id(&mut self.taken)
    }

    fn remember(&mut self, id: &str, minted: &str) {
        let id = self.label(id).to_owned();
        self.written
            .ids
            .insert(id, format!("{}:{minted}", self.file));
    }

    fn apply(&mut self, elements: &[Element], edit: &Edit) -> Result<(), ()> {
        let id = edit.source();
        let element = self.locate(elements, id);
        let label = self.label(id).to_owned();
        let skipped = match edit {
            Edit::Set { props, text, .. } => {
                let Some(element) = element else {
                    for _ in 0..usize::from(!props.is_empty()) + usize::from(text.is_some()) {
                        self.written.skipped.push(label.clone());
                    }
                    return Ok(());
                };
                if element.enclosing_loop.is_some() {
                    for _ in 0..usize::from(!props.is_empty()) + usize::from(text.is_some()) {
                        self.written.skipped.push(format!("{label} (loop)"));
                    }
                    return Ok(());
                }
                let text = text.as_deref().filter(|_| {
                    if element.is_text() {
                        true
                    } else {
                        self.written.skipped.push(format!("{label} (text)"));
                        false
                    }
                });
                if !props.is_empty() || text.is_some() {
                    let new_id = element
                        .id()
                        .filter(|id| !id.is_empty())
                        .is_none()
                        .then(|| self.mint());
                    let mut patches = patch::attributes(
                        &self.written.source,
                        element,
                        props,
                        new_id.as_deref(),
                        false,
                    );
                    if let Some(text) = text {
                        patches.extend(patch::text(&self.written.source, element, text));
                    }
                    patch::apply(&mut self.written.source, patches)?;
                    if let Some(minted) = new_id {
                        self.remember(id, &minted);
                    }
                }
                None
            }
            Edit::Insert {
                parent,
                tag,
                props,
                before,
                text,
                ..
            } => {
                if let Some((parent, anchor)) =
                    self.destination(elements, parent, before.as_deref())
                {
                    let minted = self.mint();
                    let opening = format!("<{tag} id=\"{minted}\"{}", patch::new_attributes(props));
                    let child = match text {
                        Some(text) => format!("{opening}>{}</{tag}>", patch::jsx_text(text)),
                        None => format!("{opening} />"),
                    };
                    let patch = patch::insert_child(&self.written.source, parent, &child, anchor);
                    patch::apply(&mut self.written.source, vec![patch])?;
                    self.remember(id, &minted);
                    None
                } else {
                    Some(label)
                }
            }
            Edit::Remove { .. } => {
                if let Some(element) = element.filter(|element| element.enclosing_loop.is_none()) {
                    let range = patch::cut(&self.written.source, element);
                    patch::apply(&mut self.written.source, vec![(range, String::new())])?;
                    None
                } else {
                    Some(label)
                }
            }
            Edit::Move { parent, before, .. } => {
                if let (Some(element), Some((parent, anchor))) = (
                    element.filter(|element| element.enclosing_loop.is_none()),
                    self.destination(elements, parent, before.as_deref()),
                ) {
                    if bytes(element.span).contains(&bytes(parent.span).start) {
                        Some(label)
                    } else {
                        self.move_child(element, parent, anchor)?;
                        None
                    }
                } else {
                    Some(label)
                }
            }
            Edit::Unroll { iterations, .. } => {
                if let Some(loop_index) =
                    element.and_then(|element| eligible_loop(elements, element))
                {
                    if self.unroll(elements, loop_index, iterations)? {
                        self.written.unrolled.push(id.to_owned());
                        None
                    } else {
                        Some(format!("{label} (loop)"))
                    }
                } else {
                    Some(format!("{label} (loop)"))
                }
            }
        };
        self.written.skipped.extend(skipped);
        Ok(())
    }

    fn destination<'a>(
        &self,
        elements: &'a [Element],
        parent: &str,
        before: Option<&str>,
    ) -> Option<(&'a Element, Option<&'a Element>)> {
        let parent = self.locate(elements, parent)?;
        if parent.enclosing_loop.is_some() {
            return None;
        }
        let anchor = match before {
            Some(id) => Some(
                self.locate(elements, id)
                    .filter(|element| parent.has_child(element))?,
            ),
            None => None,
        };
        Some((parent, anchor))
    }

    fn move_child(
        &mut self,
        element: &Element,
        parent: &Element,
        anchor: Option<&Element>,
    ) -> Result<(), ()> {
        if anchor.is_some_and(|anchor| element.span == anchor.span) {
            return Err(());
        }
        let source = &self.written.source;
        let range = bytes(element.span);
        let child = patch::reindent(
            &source[range.clone()],
            patch::indent(source, range.start),
            &patch::child_indent(source, bytes(parent.span).start),
        );
        let cut = patch::cut(source, element);
        let insert = patch::insert_child(source, parent, &child, anchor);
        patch::apply(&mut self.written.source, vec![(cut, String::new()), insert])
    }

    fn unroll(
        &mut self,
        elements: &[Element],
        loop_index: usize,
        iterations: &[Records],
    ) -> Result<bool, ()> {
        let control = &elements[loop_index];
        let Some(roots) = control.roots.as_ref().filter(|roots| !roots.is_empty()) else {
            return Ok(false);
        };
        if control.enclosing_loop.is_some() {
            return Ok(false);
        }
        let mut by_id = HashMap::new();
        let body = roots
            .iter()
            .map(|root| {
                let range = bytes(*root);
                elements
                    .iter()
                    .filter(|element| range.contains(&bytes(element.span).start))
                    .collect::<Vec<_>>()
            })
            .collect::<Vec<_>>();
        for &element in body.iter().flatten() {
            let Some(id) = element.id().filter(|id| !id.is_empty()) else {
                return Ok(false);
            };
            if !composition(&element.name)
                || !std::ptr::eq(find(elements, id).ok_or(())?, element)
                || by_id
                    .insert(format!("{}:{id}", self.file), element)
                    .is_some()
                || element.children.iter().any(|child| {
                    !child.blank(&self.written.source)
                        && match child {
                            Child::Text(_) | Child::Expression(..) => !element.is_text(),
                            Child::Element(_) => element.is_text(),
                            Child::Other => true,
                        }
                })
            {
                return Ok(false);
            }
        }
        let records = iterations
            .iter()
            .map(|iteration| {
                iteration
                    .iter()
                    .map(|(id, record)| (self.label(id).to_owned(), record))
                    .collect::<HashMap<_, _>>()
            })
            .collect::<Vec<_>>();
        if records.iter().any(|iteration| {
            iteration.len() != by_id.len() || by_id.keys().any(|id| !iteration.contains_key(id))
        }) {
            return Ok(false);
        }
        let loop_range = bytes(control.span);
        let mut copies = Vec::new();
        for (index, iteration) in records.iter().enumerate() {
            for (root, tags) in roots.iter().zip(&body) {
                let range = bytes(*root);
                let mut patches = Vec::new();
                for &element in tags {
                    let id = format!("{}:{}", self.file, element.id().ok_or(())?);
                    let record = iteration[&id];
                    let fresh = (index > 0).then(|| self.mint());
                    if let (Some(pending), Some(fresh)) = (&record.pending, &fresh) {
                        self.remember(pending, fresh);
                    }
                    patches.extend(patch::attributes(
                        &self.written.source,
                        element,
                        &record.props,
                        fresh.as_deref(),
                        true,
                    ));
                    if let Some(closing) = element.closing.filter(|_| element.is_text()) {
                        patches.push((
                            bytes(element.opening).end..bytes(closing).start,
                            patch::content(record.text.as_deref().unwrap_or_default()),
                        ));
                    }
                }
                let mut copy = self.written.source[range.clone()].to_owned();
                let patches = patches
                    .into_iter()
                    .map(|(at, text)| {
                        if at.start < range.start || at.end > range.end {
                            return Err(());
                        }
                        Ok((at.start - range.start..at.end - range.start, text))
                    })
                    .collect::<Result<Vec<_>, _>>()?;
                patch::apply(&mut copy, patches)?;
                copies.push(patch::reindent(
                    &copy,
                    patch::indent(&self.written.source, range.start),
                    patch::indent(&self.written.source, loop_range.start),
                ));
            }
        }
        let separator = format!(
            "\n{}",
            patch::indent(&self.written.source, loop_range.start)
        );
        patch::apply(
            &mut self.written.source,
            vec![(loop_range, copies.join(&separator))],
        )?;
        Ok(true)
    }
}

pub(crate) fn write(
    file: &str,
    source: String,
    mut elements: Vec<Element>,
    edits: &[&Edit],
    stable: &Ids,
    bindings: bool,
) -> Option<Written> {
    let taken = elements
        .iter()
        .flat_map(|element| element.attrs.iter())
        .filter(|attr| attr.name.as_deref() == Some("id"))
        .flat_map(|attr| {
            [attr.literal.clone(), attr.raw_id.clone()]
                .into_iter()
                .flatten()
        })
        .collect();
    let mut writer = Writer {
        file,
        stable,
        taken,
        written: Written {
            source,
            skipped: vec![],
            ids: Ids::new(),
            unrolled: vec![],
        },
    };
    for edit in edits {
        writer.apply(&elements, edit).ok()?;
        // Edits can shift every later span, so reparse before reusing the index.
        elements = syntax::parse(file, &writer.written.source, bindings)?;
    }
    Some(writer.written)
}
