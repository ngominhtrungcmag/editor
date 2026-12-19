/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

use super::*;

use swc_core::common::{DUMMY_SP, Mark, SyntaxContext};

pub(crate) fn private(name: &str) -> Ident {
    Ident::new(
        name.into(),
        DUMMY_SP,
        SyntaxContext::empty().apply_mark(Mark::new()),
    )
}

pub(crate) fn string(value: impl Into<swc_core::ecma::atoms::Wtf8Atom>) -> Expr {
    Expr::Lit(Lit::Str(Str {
        span: DUMMY_SP,
        value: value.into(),
        raw: None,
    }))
}

pub(crate) fn boolean(value: bool) -> Expr {
    Expr::Lit(Lit::Bool(Bool {
        span: DUMMY_SP,
        value,
    }))
}

pub(crate) fn call(callee: Expr, args: impl IntoIterator<Item = Expr>) -> Expr {
    Expr::Call(CallExpr {
        callee: Callee::Expr(Box::new(callee)),
        args: args
            .into_iter()
            .map(|expr| ExprOrSpread {
                spread: None,
                expr: Box::new(expr),
            })
            .collect(),
        ..Default::default()
    })
}

pub(crate) fn member(obj: Expr, name: &str) -> Expr {
    Expr::Member(MemberExpr {
        span: DUMMY_SP,
        obj: Box::new(obj),
        prop: MemberProp::Ident(IdentName::new(name.into(), DUMMY_SP)),
    })
}

pub(crate) fn arrow(params: Vec<Pat>, body: ArrowFunctionBody) -> Expr {
    Expr::Arrow(ArrowExpr {
        params,
        body: Box::new(body),
        ..Default::default()
    })
}

pub(crate) fn lazy(value: Expr) -> Expr {
    arrow(vec![], ArrowFunctionBody::Expr(Box::new(value)))
}

pub(crate) fn ret(value: Expr) -> Stmt {
    Stmt::Return(ReturnStmt {
        span: DUMMY_SP,
        arg: Some(Box::new(value)),
    })
}

pub(crate) fn statement(expr: Expr) -> Stmt {
    Stmt::Expr(ExprStmt {
        span: DUMMY_SP,
        expr: Box::new(expr),
    })
}

pub(crate) fn var(name: Ident, value: Expr) -> Stmt {
    Stmt::Decl(Decl::Var(Box::new(VarDecl {
        kind: VarDeclKind::Const,
        decls: vec![VarDeclarator {
            span: DUMMY_SP,
            name: Pat::Ident(name.into()),
            init: Some(Box::new(value)),
            definite: false,
        }],
        ..Default::default()
    })))
}

pub(crate) fn iife(stmts: Vec<Stmt>) -> Expr {
    call(
        arrow(
            vec![],
            ArrowFunctionBody::FunctionBody(FunctionBody {
                stmts,
                ..Default::default()
            }),
        ),
        [],
    )
}

pub(crate) fn key(name: &str) -> PropName {
    if name == "__proto__" {
        return PropName::Computed(ComputedPropName {
            span: DUMMY_SP,
            expr: Box::new(string(name)),
        });
    }
    PropName::Str(Str {
        span: DUMMY_SP,
        value: name.into(),
        raw: None,
    })
}

pub(crate) fn property(name: &str, value: Expr) -> PropOrSpread {
    PropOrSpread::Prop(Box::new(Prop::KeyValue(KeyValueProp {
        key: key(name),
        value: Box::new(value),
    })))
}

pub(crate) fn object(props: Vec<PropOrSpread>) -> Expr {
    Expr::Object(ObjectLit {
        span: DUMMY_SP,
        props,
    })
}

pub(crate) fn array(values: impl IntoIterator<Item = Expr>) -> Expr {
    Expr::Array(ArrayLit {
        span: DUMMY_SP,
        elems: values
            .into_iter()
            .map(|expr| {
                Some(ExprOrSpread {
                    spread: None,
                    expr: Box::new(expr),
                })
            })
            .collect(),
    })
}
