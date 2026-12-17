/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

use std::{collections::HashSet, sync::LazyLock};

use regex::Regex;
use serde_json::{Value, json};
use swc_core::{
    common::{
        DUMMY_SP, Span,
        comments::{Comments, SingleThreadedComments},
    },
    ecma::visit::{VisitMut, VisitMutWith},
};

use super::{ast::*, *};

const TYPES: &str = "number, boolean, color, text, font, select";
const EXPORTED: &str = "An @inspect variable cannot be exported.";
static ANNOTATION: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?:^|\n)\s*\*?\s*@inspect\b([^\n]*)").unwrap());
static CONTROL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[a-zA-Z]+\b").unwrap());
static PAIR: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(\w+)=(?:"([^"]*)"|(\S+))"#).unwrap());

pub(crate) fn prepare(
    program: &mut Program,
    comments: &SingleThreadedComments,
    file: &str,
    runtime: &Ident,
) -> Result<HashSet<Id>, (Span, String)> {
    let Program::Module(module) = program else {
        unreachable!()
    };
    let mut inspector = Inspector {
        comments,
        file,
        runtime,
        allowed: module
            .body
            .iter()
            .filter_map(|item| match item {
                ModuleItem::Stmt(Stmt::Decl(Decl::Var(var))) => Some(var.span),
                _ => None,
            })
            .collect(),
        bindings: HashSet::new(),
        error: None,
    };
    module.visit_mut_with(&mut inspector);
    if let Some(error) = inspector.error {
        return Err(error);
    }
    for item in &module.body {
        if let ModuleItem::ModuleDecl(ModuleDecl::ExportNamed(export)) = item
            && export.src.is_none()
            && !export.type_only
        {
            for specifier in &export.specifiers {
                if let ExportSpecifier::Named(specifier) = specifier
                    && !specifier.is_type_only
                    && let ModuleExportName::Ident(id) = &specifier.orig
                    && inspector.bindings.contains(&id.to_id())
                {
                    return Err((id.span, EXPORTED.into()));
                }
            }
        }
    }
    Ok(inspector.bindings)
}

struct Inspector<'a> {
    comments: &'a SingleThreadedComments,
    file: &'a str,
    runtime: &'a Ident,
    allowed: HashSet<Span>,
    bindings: HashSet<Id>,
    error: Option<(Span, String)>,
}

impl Inspector<'_> {
    fn annotation(&self, span: Span) -> Option<String> {
        self.comments
            .get_leading(span.lo)?
            .iter()
            .find_map(|comment| {
                let captures = ANNOTATION.captures(&comment.text)?;
                Some(captures[1].trim().to_owned())
            })
    }

    fn apply(&mut self, var: &mut VarDecl, annotation: &str) -> Result<(), String> {
        let (kind, mut declaration) = parse_annotation(annotation)?;
        if !self.allowed.contains(&var.span) {
            return Err("@inspect only works on a top-level const.".into());
        }
        if var.kind != VarDeclKind::Const || var.decls.len() != 1 {
            return Err("@inspect annotates a single const declaration.".into());
        }
        let declarator = &mut var.decls[0];
        let Pat::Ident(binding) = &declarator.name else {
            return Err("@inspect needs a plain name.".into());
        };
        let expected = match kind {
            "number" => "number",
            "boolean" => "true/false",
            _ => "string",
        };
        let literal_error =
            || format!("An @inspect {kind} must be initialized with a {expected} literal.");
        let Some(initial) = declarator.init.take() else {
            return Err(literal_error());
        };
        let valid = match (kind, initial.unwrap_parens()) {
            ("number", Expr::Lit(Lit::Num(_))) => true,
            ("number", Expr::Unary(unary)) => {
                matches!(unary.op, UnaryOp::Plus | UnaryOp::Minus)
                    && matches!(unary.arg.unwrap_parens(), Expr::Lit(Lit::Num(_)))
            }
            ("boolean", Expr::Lit(Lit::Bool(_))) => true,
            (_, Expr::Lit(Lit::Str(text))) if expected == "string" => {
                if kind == "select"
                    && !declaration["options"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|option| option.as_str() == text.value.as_str())
                {
                    return Err(
                        "An @inspect select must be initialized with one of its options.".into(),
                    );
                }
                true
            }
            _ => false,
        };
        if !valid {
            return Err(literal_error());
        }
        declaration["file"] = json!(self.file);
        declaration["name"] = json!(binding.id.sym.as_ref());
        declarator.init = Some(Box::new(call(
            member(self.runtime.clone().into(), "__inspect"),
            [json_expression(declaration), *initial],
        )));
        self.bindings.insert(binding.id.to_id());
        Ok(())
    }
}

impl VisitMut for Inspector<'_> {
    fn visit_mut_export_decl(&mut self, export: &mut ExportDecl) {
        if let Decl::Var(var) = &export.decl
            && let Some(annotation) = self
                .annotation(var.span)
                .or_else(|| self.annotation(export.span))
        {
            let message = parse_annotation(&annotation)
                .err()
                .unwrap_or_else(|| EXPORTED.into());
            self.error.get_or_insert((export.span, message));
            return;
        }
        export.visit_mut_children_with(self);
    }

    fn visit_mut_var_decl(&mut self, var: &mut VarDecl) {
        if let Some(annotation) = self.annotation(var.span)
            && let Err(message) = self.apply(var, &annotation)
        {
            self.error.get_or_insert((var.span, message));
        }
        var.visit_mut_children_with(self);
    }
}

fn parse_annotation(line: &str) -> Result<(&str, Value), String> {
    let kind = CONTROL.find(line).map_or("", |matched| matched.as_str());
    if !matches!(
        kind,
        "number" | "boolean" | "color" | "text" | "font" | "select"
    ) {
        return Err(format!("@inspect needs a control type: one of {TYPES}."));
    }
    let options = &line[kind.len()..];
    let mut rest = String::new();
    let mut last = 0;
    let mut pairs = BTreeMap::new();
    for pair in PAIR.captures_iter(options) {
        let matched = pair.get(0).unwrap();
        rest.push_str(&options[last..matched.start()]);
        last = matched.end();
        let key = pair.get(1).unwrap().as_str();
        let value = pair.get(2).or_else(|| pair.get(3)).unwrap().as_str();
        if pairs.insert(key, value).is_some() {
            return Err(format!("@inspect: \"{key}\" is given twice."));
        }
    }
    rest.push_str(&options[last..]);
    if !rest.trim().is_empty() {
        return Err(format!(
            "@inspect: cannot read \"{}\" — options are written as key=value.",
            rest.trim()
        ));
    }

    let mut declaration = json!({ "type": kind });
    for key in ["min", "max", "step"] {
        if let Some(value) = pairs.remove(key) {
            if kind != "number" {
                return Err(format!("@inspect: \"{key}\" only applies to a number."));
            }
            let numeric =
                number(value).ok_or_else(|| format!("@inspect: \"{key}\" must be a number."))?;
            declaration[key] = json!(numeric);
        }
    }
    let path = pairs.remove("path");
    let label = pairs.remove("label");
    if path.is_some() && label.is_some() {
        return Err("@inspect: \"path\" already names the label.".into());
    }
    if let Some(spelled) = path.or(label) {
        let segments = split(spelled, '/');
        if segments.is_empty() {
            return Err("@inspect: label or path is empty.".into());
        }
        declaration["path"] = json!(segments);
    }
    let choices = pairs.remove("options");
    if choices.is_some() && kind != "select" {
        return Err("@inspect: \"options\" only applies to a select.".into());
    }
    if kind == "select" {
        let choices = split(choices.unwrap_or_default(), ',');
        if choices.len() < 2 {
            return Err(
                "@inspect: a select needs options to choose between, as options=\"a,b,c\".".into(),
            );
        }
        declaration["options"] = json!(choices);
    }
    if let Some(key) = pairs.keys().next() {
        return Err(format!("@inspect: unknown option \"{key}\"."));
    }
    Ok((kind, declaration))
}

fn number(value: &str) -> Option<f64> {
    let value = value.trim();
    if value.is_empty() {
        return Some(0.0);
    }
    for (prefixes, radix) in [(["0x", "0X"], 16), (["0o", "0O"], 8), (["0b", "0B"], 2)] {
        if let Some(digits) = prefixes
            .iter()
            .find_map(|prefix| value.strip_prefix(prefix))
        {
            if digits.is_empty() {
                return None;
            }
            return digits
                .chars()
                .try_fold(0.0, |number, ch| {
                    Some(number * f64::from(radix) + f64::from(ch.to_digit(radix)?))
                })
                .filter(|value: &f64| value.is_finite());
        }
    }
    value
        .parse::<f64>()
        .ok()
        .filter(|number| number.is_finite())
}

fn split(value: &str, delimiter: char) -> Vec<&str> {
    value
        .split(delimiter)
        .map(str::trim)
        .filter(|segment| !segment.is_empty())
        .collect()
}

fn json_expression(value: Value) -> Expr {
    match value {
        Value::String(text) => string(text),
        Value::Number(value) => Expr::Lit(Lit::Num(Number {
            span: DUMMY_SP,
            value: value.as_f64().unwrap(),
            raw: None,
        })),
        Value::Object(fields) => object(
            fields
                .into_iter()
                .map(|(key, value)| property(&key, json_expression(value)))
                .collect(),
        ),
        Value::Array(values) => array(values.into_iter().map(json_expression)),
        _ => unreachable!("inspect metadata is composed of strings, numbers and lists"),
    }
}

pub(crate) fn rewrite(program: &mut Program, bindings: &HashSet<Id>) {
    if !bindings.is_empty() {
        program.visit_mut_with(&mut ReadInspect(bindings));
    }
}

struct ReadInspect<'a>(&'a HashSet<Id>);

impl VisitMut for ReadInspect<'_> {
    fn visit_mut_expr(&mut self, expr: &mut Expr) {
        if let Expr::Ident(id) = expr
            && self.0.contains(&id.to_id())
        {
            *expr = call(id.clone().into(), []);
        } else {
            expr.visit_mut_children_with(self);
        }
    }

    fn visit_mut_prop(&mut self, prop: &mut Prop) {
        if let Prop::Shorthand(id) = prop
            && self.0.contains(&id.to_id())
        {
            *prop = Prop::KeyValue(KeyValueProp {
                key: PropName::Ident(id.clone().into()),
                value: Box::new(call(id.clone().into(), [])),
            });
        } else {
            prop.visit_mut_children_with(self);
        }
    }
}
