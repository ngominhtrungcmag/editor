/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

use std::collections::HashSet;

use swc_core::{
    common::{
        DUMMY_SP, Span, Spanned, SyntaxContext,
        comments::{Comments, SingleThreadedComments},
        util::take::Take,
    },
    ecma::visit::{Visit, VisitMut, VisitMutWith, VisitWith},
};

use super::{ast::*, *};

// Keep these in step with packages/jsx/src/source.ts and apps/desktop/src/source.ts.
const COMPOSITION: &[&str] = &[
    "Stage",
    "Scene",
    "Group",
    "Rect",
    "Ellipse",
    "Polygon",
    "Path",
    "Video",
    "Image",
    "Audio",
    "Text",
    "TextRange",
    "Sequence",
    "Captions",
    "AdjustmentLayer",
    "SolidPaint",
    "LinearGradientPaint",
    "RadialGradientPaint",
    "AngularGradientPaint",
    "ImagePaint",
    "VideoPaint",
    "ColorStop",
    "Stroke",
    "Shadow",
    "Effect",
    "ClipPath",
    "Mask",
    "Animation",
    "KeyframeTrack",
    "Keyframe",
    "HtmlPaint",
    "Html",
    "ShaderPaint",
    "SurfacePaint",
    "Surface",
];
const SVG_COLLISIONS: &[&str] = &[
    "rect", "ellipse", "polygon", "path", "text", "image", "mask", "clipPath",
];
const SVG_CONTAINERS: &[&str] = &[
    "svg",
    "g",
    "defs",
    "symbol",
    "marker",
    "pattern",
    "filter",
    "linearGradient",
    "radialGradient",
    "textPath",
    "tspan",
    "switch",
];
const CONTROL_FLOW: &[&str] = &[
    "For",
    "Show",
    "Switch",
    "Match",
    "Suspense",
    "SuspenseList",
    "Index",
    "ErrorBoundary",
];

pub(crate) fn prepare(program: &mut Program, file: &str, runtime: &Ident) -> bool {
    let mut stamp = Stamp {
        file,
        runtime,
        index: 0,
        svg: false,
        in_loop: None,
        fragment: false,
    };
    program.visit_mut_with(&mut stamp);
    stamp.fragment || stamp.index > 0
}

struct Stamp<'a> {
    file: &'a str,
    runtime: &'a Ident,
    index: usize,
    svg: bool,
    in_loop: Option<usize>,
    fragment: bool,
}

impl VisitMut for Stamp<'_> {
    fn visit_mut_jsx_fragment(&mut self, fragment: &mut JSXFragment) {
        self.fragment = true;
        fragment.visit_mut_children_with(self);
    }

    fn visit_mut_jsx_element(&mut self, element: &mut JSXElement) {
        let position = self.index;
        self.index += 1;
        let JSXElementName::Ident(id) = &element.opening.name else {
            if matches!(element.opening.name, JSXElementName::JSXNamespacedName(_)) {
                prepare_directives(&mut element.opening.attrs);
            }
            element.visit_mut_children_with(self);
            return;
        };
        let tag = id.sym.as_ref();
        let previous_svg = self.svg;
        let previous_loop = self.in_loop;
        let intrinsic = is_native(tag);
        if let Some(component) = COMPOSITION.iter().find(|component| {
            tag.as_bytes()
                .first()
                .is_some_and(|first| first.to_ascii_uppercase() == component.as_bytes()[0])
                && tag.get(1..) == component.get(1..)
        }) && !(self.svg && SVG_COLLISIONS.contains(&tag))
        {
            let mut address = position.to_string().into();
            element.opening.attrs.retain(|attr| {
                if let JSXAttrOrSpread::JSXAttr(attr) = attr
                    && matches!(&attr.name, JSXAttrName::Ident(name) if name.sym == "id")
                {
                    if let Some(JSXAttrValue::Str(value)) = &attr.value {
                        address = value.value.clone();
                    }
                    return false;
                }
                true
            });
            element
                .opening
                .attrs
                .push(stamp("__source", self.file, &address.to_string_lossy()));
            if let Some(loop_position) = self.in_loop {
                element
                    .opening
                    .attrs
                    .push(stamp("__loop", self.file, &loop_position.to_string()));
            }
            if intrinsic {
                // Resolved as a lexical reference when the resolver sees the rewritten tree.
                let name = JSXElementName::JSXMemberExpr(JSXMemberExpr {
                    span: id.span,
                    obj: JSXObject::Ident(self.runtime.clone()),
                    prop: IdentName::new((*component).into(), id.span),
                });
                element.opening.name = name.clone();
                if let Some(closing) = &mut element.closing {
                    closing.name = name;
                }
            }
        } else {
            if intrinsic {
                prepare_directives(&mut element.opening.attrs);
            }
            self.svg |= SVG_CONTAINERS.contains(&tag);
            if matches!(tag, "For" | "Index") {
                self.in_loop = Some(position);
            }
        }
        element.visit_mut_children_with(self);
        self.svg = previous_svg;
        self.in_loop = previous_loop;
    }
}

fn prepare_directives(attrs: &mut [JSXAttrOrSpread]) {
    for attr in attrs {
        if let JSXAttrOrSpread::JSXAttr(attr) = attr
            && let JSXAttrName::JSXNamespacedName(name) = &attr.name
            && name.ns.sym == "use"
        {
            let value = attribute_value(attr.value.take());
            attr.value = Some(JSXAttrValue::JSXExprContainer(JSXExprContainer {
                span: attr.span,
                expr: JSXExpr::Expr(Box::new(array([
                    Ident::new(
                        name.name.sym.clone(),
                        name.name.span,
                        SyntaxContext::empty(),
                    )
                    .into(),
                    value,
                ]))),
            }));
        }
    }
}

fn stamp(name: &str, file: &str, locator: &str) -> JSXAttrOrSpread {
    JSXAttrOrSpread::JSXAttr(JSXAttr {
        span: DUMMY_SP,
        name: JSXAttrName::Ident(IdentName::new(name.into(), DUMMY_SP)),
        value: Some(JSXAttrValue::Str(Str {
            span: DUMMY_SP,
            value: format!("{file}:{locator}").into(),
            raw: None,
        })),
    })
}

fn is_native(tag: &str) -> bool {
    tag != "this" && (tag.starts_with(|ch: char| ch.is_ascii_lowercase()))
}

fn native_tag(name: &JSXElementName) -> Option<Expr> {
    match name {
        JSXElementName::Ident(id) if is_native(&id.sym) => Some(string(id.sym.clone())),
        JSXElementName::JSXNamespacedName(name) => {
            Some(string(format!("{}:{}", name.ns.sym, name.name.sym)))
        }
        _ => None,
    }
}

fn attribute_value(value: Option<JSXAttrValue>) -> Expr {
    match value {
        None
        | Some(JSXAttrValue::JSXExprContainer(JSXExprContainer {
            expr: JSXExpr::JSXEmptyExpr(_),
            ..
        })) => boolean(true),
        Some(JSXAttrValue::Str(mut text)) => {
            text.raw = None;
            Expr::Lit(Lit::Str(text))
        }
        Some(JSXAttrValue::JSXExprContainer(JSXExprContainer {
            expr: JSXExpr::Expr(expr),
            ..
        })) => *expr,
        Some(JSXAttrValue::JSXElement(element)) => Expr::JSXElement(element),
        Some(JSXAttrValue::JSXFragment(fragment)) => Expr::JSXFragment(fragment),
    }
}

fn attr_name(name: JSXAttrName) -> String {
    match name {
        JSXAttrName::Ident(name) => name.sym.to_string(),
        JSXAttrName::JSXNamespacedName(name) => format!("{}:{}", name.ns.sym, name.name.sym),
    }
}

fn tag_reference(id: Ident) -> Expr {
    if id.sym == "this" {
        Expr::This(ThisExpr { span: id.span })
    } else {
        id.into()
    }
}

fn member_tag(name: JSXMemberExpr) -> Expr {
    let obj = match name.obj {
        JSXObject::Ident(id) => tag_reference(id),
        JSXObject::JSXMemberExpr(expr) => member_tag(*expr),
    };
    member(obj, &name.prop.sym)
}

type Error = (Span, String);

pub(crate) fn lower(
    program: &mut Program,
    comments: &SingleThreadedComments,
    unresolved: SyntaxContext,
    runtime: &Ident,
) -> Result<bool, Error> {
    let mut bindings = Bindings::default();
    program.visit_with(&mut bindings);
    let mut lower = Lower {
        runtime,
        comments,
        unresolved,
        bindings,
        used: false,
        error: None,
    };
    program.visit_mut_with(&mut lower);
    lower.error.map_or(Ok(lower.used), Err)
}

#[derive(Default)]
struct Bindings {
    constants: HashSet<Id>,
    namespaces: HashSet<Id>,
}

impl Visit for Bindings {
    fn visit_import_decl(&mut self, node: &ImportDecl) {
        for specifier in &node.specifiers {
            self.constants.insert(specifier.local().to_id());
            if let ImportSpecifier::Namespace(namespace) = specifier {
                self.namespaces.insert(namespace.local.to_id());
            }
        }
    }

    fn visit_var_decl(&mut self, node: &VarDecl) {
        if node.kind == VarDeclKind::Const {
            for declaration in &node.decls {
                if let Pat::Ident(id) = &declaration.name {
                    self.constants.insert(id.id.to_id());
                }
            }
        }
        node.visit_children_with(self);
    }
}

struct Lower<'a> {
    runtime: &'a Ident,
    comments: &'a SingleThreadedComments,
    unresolved: SyntaxContext,
    bindings: Bindings,
    used: bool,
    error: Option<Error>,
}

type NativeProp = (Ident, String, Expr);

impl VisitMut for Lower<'_> {
    fn visit_mut_expr(&mut self, node: &mut Expr) {
        if self.error.is_some() {
            return;
        }
        match node {
            Expr::JSXElement(element) => {
                self.used = true;
                let element = element.take();
                *node = self.element(*element);
            }
            Expr::JSXFragment(fragment) => {
                let children = children(fragment.children.take());
                let items = children
                    .into_iter()
                    .map(|mut expr| {
                        if self.dynamic(&expr, false) {
                            let accessor = self.accessor(expr);
                            self.helper("memo", [accessor])
                        } else {
                            expr.visit_mut_with(self);
                            expr
                        }
                    })
                    .collect();
                *node = one_or_array(items);
            }
            _ => node.visit_mut_children_with(self),
        }
    }
}

impl Lower<'_> {
    fn helper(&mut self, name: &str, args: impl IntoIterator<Item = Expr>) -> Expr {
        self.used = true;
        call(member(self.runtime.clone().into(), name), args)
    }

    fn element(&mut self, element: JSXElement) -> Expr {
        if let Some(name) = native_tag(&element.opening.name) {
            if element.opening.attrs.is_empty() && element.children.is_empty() {
                return self.helper("createElement", [name]);
            }
            let mut setup = vec![];
            let mut effects = vec![];
            let el = self.native(element, name, &mut setup, &mut effects);
            if !effects.is_empty() {
                setup.push(self.prop_effect(effects));
            }
            setup.push(ret(el.into()));
            return iife(setup);
        }
        let attrs = element.opening.attrs;
        let has_children = !element.children.is_empty();
        let children = children(element.children);
        let name = match element.opening.name {
            JSXElementName::Ident(id) => {
                if id.ctxt == self.unresolved {
                    let name = id.sym.as_ref();
                    let error = if COMPOSITION.contains(&name) {
                        let lower = format!("{}{}", name[..1].to_ascii_lowercase(), &name[1..]);
                        Some(format!(
                            "<{name}> is not a tag; write the composition element as <{lower}>"
                        ))
                    } else if CONTROL_FLOW.contains(&name) {
                        Some(format!(
                            "<{name}> needs an import: add `import {{ {name} }} from \"solid-js\"`"
                        ))
                    } else {
                        None
                    };
                    if let Some(error) = error {
                        self.error = Some((id.span, error));
                    }
                }
                tag_reference(id)
            }
            JSXElementName::JSXMemberExpr(expr) => member_tag(expr),
            JSXElementName::JSXNamespacedName(_) => unreachable!(),
        };
        let mut setup = vec![];
        let props = self.props(attrs, children, has_children, &mut setup);
        if setup.is_empty() {
            return self.helper("createComponent", [name, props]);
        }
        let tag = private("_tag");
        setup.insert(0, var(tag.clone(), name));
        setup.push(ret(self.helper("createComponent", [tag.into(), props])));
        iife(setup)
    }

    fn props(
        &mut self,
        attrs: Vec<JSXAttrOrSpread>,
        children: Vec<Expr>,
        has_children: bool,
        setup: &mut Vec<Stmt>,
    ) -> Expr {
        let mut entries = vec![];
        let mut sources = vec![];
        let mut merge = false;
        for attr in attrs {
            match attr {
                JSXAttrOrSpread::JSXAttr(attr) => {
                    let key = attr_name(attr.name);
                    let mut value = attribute_value(attr.value);
                    if key == "children" && has_children {
                        continue;
                    }
                    if key == "ref" {
                        value = self.ref_callback(value, false);
                        entries.push(property(&key, value));
                    } else {
                        entries.push(self.prop(&key, value, setup));
                    }
                }
                JSXAttrOrSpread::SpreadElement(mut spread) => {
                    if !entries.is_empty() {
                        sources.push(object(std::mem::take(&mut entries)));
                    }
                    let dynamic = self.dynamic(&spread.expr, true);
                    if dynamic {
                        merge = true;
                        sources.push(self.accessor(*spread.expr));
                    } else {
                        spread.expr.visit_mut_with(self);
                        sources.push(*spread.expr);
                    }
                }
            }
        }
        if !children.is_empty() {
            let (value, dynamic) = if children.len() == 1 {
                let value = children.into_iter().next().unwrap();
                let dynamic = self.dynamic(&value, true);
                (value, dynamic)
            } else {
                let mut values = vec![];
                for mut child in children {
                    if self.dynamic(&child, false) {
                        let accessor = self.accessor(child);
                        values.push(self.helper("memo", [accessor]));
                    } else {
                        child.visit_mut_with(self);
                        values.push(child);
                    }
                }
                (array(values), true)
            };
            entries.push(self.prop_with_dynamic("children", value, dynamic, setup));
        }
        if !entries.is_empty() || sources.is_empty() {
            sources.push(object(entries));
        }
        if merge || sources.len() > 1 {
            self.helper("mergeProps", sources)
        } else {
            sources.pop().unwrap()
        }
    }

    fn prop(&mut self, name: &str, expr: Expr, setup: &mut Vec<Stmt>) -> PropOrSpread {
        let dynamic = self.dynamic(&expr, true);
        self.prop_with_dynamic(name, expr, dynamic, setup)
    }

    fn prop_with_dynamic(
        &mut self,
        name: &str,
        mut expr: Expr,
        dynamic: bool,
        setup: &mut Vec<Stmt>,
    ) -> PropOrSpread {
        expr.visit_mut_with(self);
        if !dynamic {
            return property(name, expr);
        }
        // Capture the expression with an arrow so a getter keeps the original lexical receiver.
        let read = private("_read");
        setup.push(var(read.clone(), lazy(expr)));
        PropOrSpread::Prop(Box::new(Prop::Getter(GetterProp {
            span: DUMMY_SP,
            key: key(name),
            function: Box::new(Function {
                body: Some(FunctionBody {
                    stmts: vec![ret(call(read.into(), []))],
                    ..Default::default()
                }),
                ..Default::default()
            }),
        })))
    }

    fn native(
        &mut self,
        element: JSXElement,
        name: Expr,
        setup: &mut Vec<Stmt>,
        effects: &mut Vec<NativeProp>,
    ) -> Ident {
        let attrs = element.opening.attrs;
        let has_children = !element.children.is_empty();
        let mut children = children(element.children);
        let el = private("_el");
        setup.push(var(el.clone(), self.helper("createElement", [name])));
        let mut props = vec![];
        let spread = attrs
            .iter()
            .any(|attr| matches!(attr, JSXAttrOrSpread::SpreadElement(_)));
        for attr in attrs {
            let JSXAttrOrSpread::JSXAttr(attr) = attr else {
                props.push(attr);
                continue;
            };
            let name = attr_name(attr.name.clone());
            if name == "ref" {
                let value = attribute_value(attr.value);
                let callback = self.ref_callback(value, true);
                setup.push(statement(call(callback, [el.clone().into()])));
            } else if name.starts_with("use:") {
                let Expr::Array(mut args) = attribute_value(attr.value) else {
                    unreachable!()
                };
                let mut value = *args.elems.pop().flatten().unwrap().expr;
                let directive = *args.elems.pop().flatten().unwrap().expr;
                value.visit_mut_with(self);
                setup.push(statement(
                    self.helper("use", [directive, el.clone().into(), lazy(value)]),
                ));
            } else if spread {
                props.push(JSXAttrOrSpread::JSXAttr(attr));
            } else if name == "children" {
                if !has_children {
                    children.push(attribute_value(attr.value));
                }
            } else {
                let mut value = attribute_value(attr.value);
                let dynamic = self.dynamic(&value, true);
                value.visit_mut_with(self);
                if dynamic {
                    effects.push((el.clone(), name, value));
                } else {
                    setup.push(statement(
                        self.helper("setProp", [el.clone().into(), string(name), value]),
                    ));
                }
            }
        }
        if spread {
            let props = self.props(props, vec![], has_children, setup);
            setup.push(statement(self.helper(
                "spread",
                [el.clone().into(), props, boolean(has_children)],
            )));
        }
        self.insert_children(&el, children, setup, effects);
        el
    }

    fn prop_effect(&mut self, mut effects: Vec<NativeProp>) -> Stmt {
        let previous = private("_previous");
        if effects.len() == 1 {
            let (el, name, value) = effects.pop().unwrap();
            let update = self.helper(
                "setProp",
                [el.into(), string(name), value, previous.clone().into()],
            );
            return statement(self.helper(
                "effect",
                [arrow(
                    vec![previous.into()],
                    ArrowFunctionBody::Expr(Box::new(update)),
                )],
            ));
        }

        // Solid's universal transform evaluates all props before applying changed values.
        let mut declarations = vec![];
        let mut updates = vec![];
        let mut initial = vec![];
        for (index, (el, name, value)) in effects.into_iter().enumerate() {
            let slot = format!("_{index}");
            let old = MemberExpr {
                span: DUMMY_SP,
                obj: Box::new(previous.clone().into()),
                prop: MemberProp::Ident(IdentName::new(slot.clone().into(), DUMMY_SP)),
            };
            let next = private("_next");
            declarations.push(var(next.clone(), value));
            initial.push(property(&slot, *Expr::undefined(DUMMY_SP)));
            let update = self.helper(
                "setProp",
                [
                    el.into(),
                    string(name),
                    next.clone().into(),
                    Expr::Member(old.clone()),
                ],
            );
            updates.push(Stmt::If(IfStmt {
                span: DUMMY_SP,
                test: Box::new(Expr::Bin(BinExpr {
                    span: DUMMY_SP,
                    op: BinaryOp::NotEqEq,
                    left: Box::new(next.into()),
                    right: Box::new(Expr::Member(old.clone())),
                })),
                cons: Box::new(statement(Expr::Assign(AssignExpr {
                    span: DUMMY_SP,
                    op: AssignOp::Assign,
                    left: old.into(),
                    right: Box::new(update),
                }))),
                alt: None,
            }));
        }
        declarations.extend(updates);
        declarations.push(ret(previous.clone().into()));
        let callback = arrow(
            vec![previous.into()],
            ArrowFunctionBody::FunctionBody(FunctionBody {
                stmts: declarations,
                ..Default::default()
            }),
        );
        statement(self.helper("effect", [callback, object(initial)]))
    }

    fn insert_children(
        &mut self,
        parent: &Ident,
        children: Vec<Expr>,
        setup: &mut Vec<Stmt>,
        effects: &mut Vec<NativeProp>,
    ) {
        let multi = children.len() > 1;
        let mut inserts = Vec::with_capacity(children.len());
        for mut child in children {
            let anchor = if matches!(child, Expr::Lit(Lit::Str(_))) {
                let anchor = private("_child");
                setup.push(var(anchor.clone(), self.helper("createTextNode", [child])));
                anchor
            } else if let Expr::JSXElement(element) = &mut child
                && let Some(name) = native_tag(&element.opening.name)
            {
                self.native(*element.take(), name, setup, effects)
            } else {
                if self.dynamic(&child, false) {
                    inserts.push(Err(self.accessor(child)));
                } else {
                    child.visit_mut_with(self);
                    inserts.push(Err(child));
                }
                continue;
            };
            setup.push(statement(self.helper(
                "insertNode",
                [parent.clone().into(), anchor.clone().into()],
            )));
            inserts.push(Ok(anchor));
        }
        let mut next = Expr::Lit(Lit::Null(Null { span: DUMMY_SP }));
        let mut dynamic = Vec::new();
        for insert in inserts.into_iter().rev() {
            match insert {
                Ok(anchor) => next = anchor.into(),
                Err(child) => {
                    let mut args = vec![parent.clone().into(), child];
                    if multi {
                        args.push(next.clone());
                    }
                    dynamic.push(statement(self.helper("insert", args)));
                }
            }
        }
        setup.extend(dynamic.into_iter().rev());
    }

    fn ref_callback(&mut self, mut value: Expr, native: bool) -> Expr {
        value.visit_mut_with(self);
        let value = unparen(value);
        let immutable =
            matches!(&value, Expr::Ident(id) if self.bindings.constants.contains(&id.to_id()));
        let callback = matches!(value, Expr::Arrow(_) | Expr::Fn(_)) || immutable;
        if callback && !native {
            return value;
        }
        let target = private("_target");
        let reference = private("_ref");
        let apply = if native {
            self.helper("use", [reference.clone().into(), target.clone().into()])
        } else {
            call(reference.clone().into(), [target.clone().into()])
        };
        let condition = Expr::Bin(BinExpr {
            span: DUMMY_SP,
            op: BinaryOp::EqEqEq,
            left: Box::new(Expr::Unary(UnaryExpr {
                span: DUMMY_SP,
                op: UnaryOp::TypeOf,
                arg: Box::new(reference.clone().into()),
            })),
            right: Box::new(string("function")),
        });
        let assign = if callback {
            None
        } else {
            AssignTarget::try_from(Box::new(value.clone()))
                .ok()
                .map(|left| {
                    Box::new(statement(Expr::Assign(AssignExpr {
                        span: DUMMY_SP,
                        op: AssignOp::Assign,
                        left,
                        right: Box::new(target.clone().into()),
                    })))
                })
        };
        arrow(
            vec![target.into()],
            ArrowFunctionBody::FunctionBody(FunctionBody {
                stmts: vec![
                    var(reference, value),
                    Stmt::If(IfStmt {
                        span: DUMMY_SP,
                        test: Box::new(condition),
                        cons: Box::new(statement(apply)),
                        alt: assign,
                    }),
                ],
                ..Default::default()
            }),
        )
    }

    fn dynamic(&self, expr: &Expr, tags: bool) -> bool {
        let mut scan = Dynamic {
            comments: self.comments,
            namespaces: &self.bindings.namespaces,
            tags,
            found: false,
        };
        expr.visit_with(&mut scan);
        scan.found
    }

    fn accessor(&mut self, expr: Expr) -> Expr {
        let mut expr = unparen(expr);
        let mut setup = vec![];
        self.condition(&mut expr, &mut setup);
        expr.visit_mut_with(self);
        let result = lazy(expr);
        if setup.is_empty() {
            result
        } else {
            setup.push(ret(result));
            iife(setup)
        }
    }

    fn condition(&mut self, expr: &mut Expr, setup: &mut Vec<Stmt>) {
        let test = match expr {
            Expr::Cond(node) if self.dynamic(&node.cons, true) || self.dynamic(&node.alt, true) => {
                &mut node.test
            }
            Expr::Bin(node)
                if node.op == BinaryOp::LogicalAnd && self.dynamic(&node.right, true) =>
            {
                &mut node.left
            }
            Expr::Bin(node) if node.op == BinaryOp::LogicalOr => {
                self.condition(&mut node.left, setup);
                return;
            }
            Expr::Paren(node) => {
                self.condition(&mut node.expr, setup);
                return;
            }
            _ => return,
        };
        if self.dynamic(test, false) {
            let condition = private("_condition");
            let mut value = (**test).take();
            value.visit_mut_with(self);
            let truthy = |arg: Box<Expr>| {
                Expr::Unary(UnaryExpr {
                    span: DUMMY_SP,
                    op: UnaryOp::Bang,
                    arg,
                })
            };
            let memo = self.helper("memo", [lazy(truthy(Box::new(truthy(Box::new(value)))))]);
            setup.push(var(condition.clone(), memo));
            **test = call(condition.into(), []);
        }
    }
}

fn unparen(mut expr: Expr) -> Expr {
    while let Expr::Paren(paren) = expr {
        expr = *paren.expr;
    }
    expr
}

struct Dynamic<'a> {
    comments: &'a SingleThreadedComments,
    namespaces: &'a HashSet<Id>,
    tags: bool,
    found: bool,
}

impl Visit for Dynamic<'_> {
    fn visit_expr(&mut self, expr: &Expr) {
        if self.found
            || self
                .comments
                .get_leading(expr.span_lo())
                .is_some_and(|comments| {
                    comments
                        .first()
                        .is_some_and(|comment| comment.text.trim() == "@once")
                })
        {
            return;
        }
        match expr {
            Expr::Call(_) | Expr::OptChain(_) | Expr::TaggedTpl(_) => self.found = true,
            Expr::Member(member) => {
                if matches!(&*member.obj, Expr::Ident(id) if self.namespaces.contains(&id.to_id()))
                {
                    member.prop.visit_with(self);
                } else {
                    self.found = true;
                }
            }
            Expr::JSXElement(_) | Expr::JSXFragment(_) => self.found = self.tags,
            Expr::Bin(binary) if binary.op == BinaryOp::In => self.found = true,
            _ => expr.visit_children_with(self),
        }
    }

    fn visit_arrow_expr(&mut self, _: &ArrowExpr) {}
    fn visit_function(&mut self, _: &Function) {}
    fn visit_spread_element(&mut self, _: &SpreadElement) {
        self.found = true;
    }
}

fn one_or_array(mut items: Vec<Expr>) -> Expr {
    if items.len() == 1 {
        items.pop().unwrap()
    } else {
        array(items)
    }
}

fn children(nodes: Vec<JSXElementChild>) -> Vec<Expr> {
    let mut items = vec![];
    let mut text = String::new();
    for node in nodes {
        let expr = match node {
            JSXElementChild::JSXText(value) => {
                let raw = value.raw.replace('\r', "");
                if raw.contains('\n') {
                    let joined = raw
                        .lines()
                        .enumerate()
                        .map(|(i, line)| if i == 0 { line } else { line.trim_start() })
                        .filter(|line| !line.trim().is_empty())
                        .collect::<Vec<_>>()
                        .join(" ");
                    text.push_str(&html_escape::decode_html_entities(&collapse_whitespace(
                        &joined,
                    )));
                } else {
                    text.push_str(&html_escape::decode_html_entities(&collapse_whitespace(
                        &raw,
                    )));
                }
                continue;
            }
            JSXElementChild::JSXExprContainer(JSXExprContainer {
                expr: JSXExpr::JSXEmptyExpr(_),
                ..
            }) => continue,
            // JSX inside an expression keeps its own effect scope.
            JSXElementChild::JSXExprContainer(JSXExprContainer {
                expr: JSXExpr::Expr(expr),
                ..
            }) if matches!(*expr, Expr::JSXElement(_)) => Expr::Paren(ParenExpr {
                span: expr.span(),
                expr,
            }),
            JSXElementChild::JSXExprContainer(JSXExprContainer {
                expr: JSXExpr::Expr(expr),
                ..
            }) => *expr,
            JSXElementChild::JSXSpreadChild(spread) => *spread.expr,
            JSXElementChild::JSXElement(element) => Expr::JSXElement(element),
            JSXElementChild::JSXFragment(fragment) => Expr::JSXFragment(fragment),
        };
        if !text.is_empty() {
            items.push(string(std::mem::take(&mut text)));
        }
        items.push(expr);
    }
    if !text.is_empty() {
        items.push(string(text));
    }
    items
}

fn collapse_whitespace(text: &str) -> String {
    let mut previous = false;
    text.chars()
        .filter_map(|ch| {
            let space = ch.is_whitespace() || ch == '\u{feff}';
            if std::mem::replace(&mut previous, space) && space {
                None
            } else {
                Some(if space { ' ' } else { ch })
            }
        })
        .collect()
}
