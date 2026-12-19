/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, you can obtain one at https://mozilla.org/MPL/2.0/. */

use std::{collections::HashMap, ops::Range};

use swc_core::{
    common::{BytePos, GLOBALS, Globals, Mark, Span, Spanned, comments::SingleThreadedComments},
    ecma::{
        ast::*,
        parser::{EsSyntax, Parser, StringInput, Syntax, TsSyntax, lexer::Lexer},
        transforms::base::resolver,
        visit::{Visit, VisitWith},
    },
};

pub(crate) fn bytes(span: Span) -> Range<usize> {
    (span.lo.0 as usize - 1)..(span.hi.0 as usize - 1)
}

#[derive(Clone)]
pub(crate) enum Child {
    Element(Span),
    Text(Span),
    Expression(Span, bool),
    Other,
}

impl Child {
    pub(crate) fn blank(&self, source: &str) -> bool {
        matches!(self, Self::Text(span) if source[bytes(*span)].trim().is_empty())
    }
}

#[derive(Clone)]
pub(crate) struct Attribute {
    pub(crate) name: Option<String>,
    pub(crate) span: Span,
    pub(crate) name_end: usize,
    pub(crate) literal: Option<String>,
    pub(crate) value: Option<Span>,
    pub(crate) raw_id: Option<String>,
    pub(crate) spread: bool,
}

pub(crate) struct Element {
    pub(crate) span: Span,
    pub(crate) opening: Span,
    pub(crate) closing: Option<Span>,
    pub(crate) name: String,
    pub(crate) name_end: usize,
    pub(crate) attrs: Vec<Attribute>,
    pub(crate) children: Vec<Child>,
    pub(crate) parent: Option<usize>,
    pub(crate) direct_child: bool,
    pub(crate) enclosing_loop: Option<usize>,
    pub(crate) stamped: bool,
    pub(crate) canonical: bool,
    pub(crate) solid_loop: bool,
    pub(crate) roots: Option<Vec<Span>>,
}

impl Element {
    pub(crate) fn attr(&self, name: &str) -> Option<&Attribute> {
        self.attrs
            .iter()
            .find(|attr| attr.name.as_deref() == Some(name))
    }

    pub(crate) fn id(&self) -> Option<&str> {
        self.attr("id")?.raw_id.as_deref()
    }

    pub(crate) fn has_child(&self, element: &Element) -> bool {
        self.children
            .iter()
            .any(|child| matches!(child, Child::Element(span) if *span == element.span))
    }

    pub(crate) fn is_text(&self) -> bool {
        matches!(self.name.as_str(), "text" | "Text")
    }
}

pub(crate) fn composition(name: &str) -> bool {
    let mut bytes = name.bytes();
    let Some(first) = bytes.next() else {
        return false;
    };
    const TAGS: &[&str] = &[
        "stage",
        "scene",
        "group",
        "rect",
        "ellipse",
        "polygon",
        "path",
        "video",
        "image",
        "audio",
        "text",
        "textRange",
        "sequence",
        "captions",
        "adjustmentLayer",
        "solidPaint",
        "linearGradientPaint",
        "radialGradientPaint",
        "angularGradientPaint",
        "imagePaint",
        "videoPaint",
        "colorStop",
        "stroke",
        "shadow",
        "effect",
        "clipPath",
        "mask",
        "animation",
        "keyframeTrack",
        "keyframe",
        "htmlPaint",
        "html",
        "shaderPaint",
        "surfacePaint",
        "surface",
    ];
    TAGS.iter().any(|tag| {
        tag.as_bytes()[0] == first.to_ascii_lowercase()
            && tag.as_bytes()[1..] == name.as_bytes()[1..]
    })
}

fn loop_tag(name: &str) -> bool {
    matches!(name, "For" | "Index")
}

fn svg_container(name: &str) -> bool {
    matches!(
        name,
        "svg"
            | "g"
            | "defs"
            | "symbol"
            | "marker"
            | "pattern"
            | "filter"
            | "linearGradient"
            | "radialGradient"
            | "textPath"
            | "tspan"
            | "switch"
    )
}

fn svg_collision(name: &str) -> bool {
    matches!(
        name,
        "rect" | "ellipse" | "polygon" | "path" | "text" | "image" | "mask" | "clipPath"
    )
}

#[derive(Default)]
struct ContainsJsx(bool);

impl Visit for ContainsJsx {
    fn visit_jsx_element(&mut self, _: &JSXElement) {
        self.0 = true;
    }
    fn visit_jsx_fragment(&mut self, _: &JSXFragment) {
        self.0 = true;
    }
}

fn child(node: &JSXElementChild) -> Child {
    match node {
        JSXElementChild::JSXElement(node) => Child::Element(node.span),
        JSXElementChild::JSXText(node) => Child::Text(node.span),
        JSXElementChild::JSXExprContainer(node) => {
            let mut jsx = ContainsJsx::default();
            node.visit_children_with(&mut jsx);
            Child::Expression(node.span, matches!(node.expr, JSXExpr::Expr(_)) && !jsx.0)
        }
        _ => Child::Other,
    }
}

fn loop_roots(children: &[JSXElementChild], source: &str) -> Option<Vec<Span>> {
    let mut significant = children.iter().filter(|node| !child(node).blank(source));
    let JSXElementChild::JSXExprContainer(container) = significant.next()? else {
        return None;
    };
    if significant.next().is_some() {
        return None;
    }
    let JSXExpr::Expr(callback) = &container.expr else {
        return None;
    };
    let returned = |block: &FunctionBody| match block.stmts.as_slice() {
        [Stmt::Return(statement)] => statement.arg.clone(),
        _ => None,
    };
    let result = match callback.as_ref() {
        Expr::Arrow(arrow) => match arrow.body.as_ref() {
            ArrowFunctionBody::Expr(expr) => expr.clone(),
            ArrowFunctionBody::FunctionBody(block) => returned(block)?,
        },
        Expr::Fn(function) => returned(function.function.body.as_ref()?)?,
        _ => return None,
    };
    let mut body = result.as_ref();
    while let Expr::Paren(paren) = body {
        body = &paren.expr;
    }
    match body {
        Expr::JSXElement(element) => Some(vec![element.span]),
        Expr::JSXFragment(fragment) => fragment
            .children
            .iter()
            .filter(|node| !child(node).blank(source))
            .map(|node| match node {
                JSXElementChild::JSXElement(element) => Some(element.span),
                _ => None,
            })
            .collect(),
        _ => None,
    }
}

struct Elements<'a> {
    source: &'a str,
    elements: Vec<Element>,
    imports: HashMap<Id, String>,
    comment_starts: HashMap<usize, usize>,
    comment_ends: HashMap<usize, usize>,
    direct_child: bool,
    invalid_spread: bool,
    parent: Option<usize>,
    enclosing_loop: Option<usize>,
    inside_svg: bool,
}

impl Elements<'_> {
    fn spread_span(&self, span: Span) -> Option<Span> {
        // SWC's spread span covers the ellipsis and expression, omitting the braces.
        let range = bytes(span);
        let mut start = range.start;
        let mut end = range.end;
        loop {
            start = self.source[..start].trim_end_matches(crate::js_space).len();
            let Some(&previous) = self.comment_ends.get(&start) else {
                break;
            };
            start = previous;
        }
        loop {
            end = self.source.len() - self.source[end..].trim_start_matches(crate::js_space).len();
            let Some(&next) = self.comment_starts.get(&end) else {
                break;
            };
            end = next;
        }
        (self.source.as_bytes().get(start.checked_sub(1)?) == Some(&b'{')
            && self.source.as_bytes().get(end) == Some(&b'}'))
        .then(|| Span::new(BytePos(start as u32), BytePos(end as u32 + 2)))
    }
}

impl Visit for Elements<'_> {
    fn visit_jsx_element_child(&mut self, child: &JSXElementChild) {
        let previous = self.direct_child;
        self.direct_child = matches!(child, JSXElementChild::JSXElement(_));
        child.visit_children_with(self);
        self.direct_child = previous;
    }

    fn visit_jsx_element(&mut self, node: &JSXElement) {
        let opening = &node.opening;
        let (name, imported) = match &opening.name {
            JSXElementName::Ident(id) => (id.sym.to_string(), self.imports.get(&id.to_id())),
            _ => (self.source[bytes(opening.name.span())].to_owned(), None),
        };
        let control = loop_tag(&name) && node.closing.is_some();
        let stamped = composition(&name) && !(self.inside_svg && svg_collision(&name));
        let canonical = name.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
            || matches!(
                imported.map(String::as_str),
                Some("@orbital/jsx" | "@diffusionstudio/jsx")
            );
        let solid_loop = control && imported.is_some_and(|module| module == "solid-js");
        let attrs = opening
            .attrs
            .iter()
            .map(|attr| match attr {
                JSXAttrOrSpread::JSXAttr(attr) => Attribute {
                    name: match &attr.name {
                        JSXAttrName::Ident(id) => Some(id.sym.to_string()),
                        JSXAttrName::JSXNamespacedName(_) => None,
                    },
                    span: attr.span,
                    name_end: bytes(attr.name.span()).end,
                    literal: match &attr.value {
                        Some(JSXAttrValue::Str(value)) => {
                            Some(value.value.to_string_lossy().into_owned())
                        }
                        _ => None,
                    },
                    value: attr.value.as_ref().map(Spanned::span),
                    // The legacy writer looks up the authored ID, while the compiler stamps decoded JSX strings.
                    raw_id: match (&attr.name, &attr.value) {
                        (JSXAttrName::Ident(name), Some(JSXAttrValue::Str(value)))
                            if name.sym == "id" =>
                        {
                            let range = bytes(value.span);
                            Some(self.source[range.start + 1..range.end - 1].to_owned())
                        }
                        _ => None,
                    },
                    spread: false,
                },
                JSXAttrOrSpread::SpreadElement(attr) => Attribute {
                    name: None,
                    span: self.spread_span(attr.span()).unwrap_or_else(|| {
                        self.invalid_spread = true;
                        attr.span()
                    }),
                    name_end: 0,
                    literal: None,
                    value: None,
                    raw_id: None,
                    spread: true,
                },
            })
            .collect();

        let index = self.elements.len();
        let previous = (self.parent, self.enclosing_loop, self.inside_svg);
        self.elements.push(Element {
            span: node.span,
            opening: opening.span,
            closing: node.closing.as_ref().map(|close| close.span),
            name_end: bytes(
                opening
                    .type_args
                    .as_ref()
                    .map_or_else(|| opening.name.span(), |args| args.span),
            )
            .end,
            attrs,
            children: node.children.iter().map(child).collect(),
            parent: self.parent,
            direct_child: self.direct_child,
            enclosing_loop: self.enclosing_loop,
            stamped,
            canonical,
            solid_loop,
            roots: if solid_loop {
                loop_roots(&node.children, self.source)
            } else {
                None
            },
            name: name.clone(),
        });
        let direct_child = std::mem::take(&mut self.direct_child);
        self.parent = Some(index);
        if control {
            self.enclosing_loop = Some(index);
        }
        self.inside_svg |= svg_container(&name);
        node.visit_children_with(self);
        (self.parent, self.enclosing_loop, self.inside_svg) = previous;
        self.direct_child = direct_child;
    }
}

pub(crate) fn parse(file: &str, source: &str, bindings: bool) -> Option<Vec<Element>> {
    let syntax = if file.ends_with(".ts") || file.ends_with(".tsx") {
        Syntax::Typescript(TsSyntax {
            tsx: file.ends_with(".tsx"),
            ..Default::default()
        })
    } else {
        Syntax::Es(EsSyntax {
            jsx: file.ends_with(".jsx") || file.ends_with(".js"),
            ..Default::default()
        })
    };
    // Keep offsets relative to the approved UTF-8 bytes, including a leading BOM.
    let input = StringInput::new(
        source,
        swc_core::common::BytePos(1),
        swc_core::common::BytePos(source.len() as u32 + 1),
    );
    let comments = SingleThreadedComments::default();
    let lexer = Lexer::new(syntax, EsVersion::EsNext, input, Some(&comments));
    let mut parser = Parser::new_from(lexer);
    let mut program = parser.parse_program().ok()?;
    if !parser.take_errors().is_empty() {
        return None;
    }

    let (leading, trailing) = comments.borrow_all();
    let spans = leading
        .values()
        .chain(trailing.values())
        .flatten()
        .map(|comment| bytes(comment.span));
    let mut visitor = Elements {
        source,
        elements: Vec::new(),
        imports: HashMap::new(),
        comment_starts: spans.clone().map(|span| (span.start, span.end)).collect(),
        comment_ends: spans.map(|span| (span.end, span.start)).collect(),
        direct_child: false,
        invalid_spread: false,
        parent: None,
        enclosing_loop: None,
        inside_svg: false,
    };
    if bindings {
        GLOBALS.set(&Globals::new(), || {
            program.mutate(resolver(Mark::new(), Mark::new(), syntax.typescript()));
        });
        if let Program::Module(module) = &program {
            for item in &module.body {
                if let ModuleItem::ModuleDecl(ModuleDecl::Import(import)) = item {
                    for specifier in &import.specifiers {
                        if let ImportSpecifier::Named(specifier) = specifier {
                            let exact = match &specifier.imported {
                                None => true,
                                Some(ModuleExportName::Ident(imported)) => {
                                    imported.sym == specifier.local.sym
                                }
                                _ => false,
                            };
                            if exact {
                                visitor.imports.insert(
                                    specifier.local.to_id(),
                                    import.src.value.to_string_lossy().into_owned(),
                                );
                            }
                        }
                    }
                }
            }
        }
    }
    program.visit_with(&mut visitor);
    (!visitor.invalid_spread).then_some(visitor.elements)
}
