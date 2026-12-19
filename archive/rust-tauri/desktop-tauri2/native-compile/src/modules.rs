/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

use std::{
    collections::{HashMap, HashSet},
    io::{self, Write},
};

use swc_core::{
    common::{
        FileName, Mark, SourceMap, Span, Spanned, SyntaxContext, comments::SingleThreadedComments,
        sync::Lrc,
    },
    ecma::{
        atoms::{Atom, Wtf8Atom},
        codegen::{Emitter, Node, text_writer::JsWriter},
        parser::{EsSyntax, Syntax, TsSyntax, parse_file_as_module},
        transforms::{
            base::{
                fixer::fixer,
                helpers::{HELPERS, Helpers, inject_helpers},
                hygiene::hygiene,
                resolver,
            },
            module::common_js::{Config, FeatureFlag, common_js},
            typescript::typescript,
        },
        utils::find_pat_ids,
        visit::{VisitMut, VisitMutWith},
    },
};

use super::*;

pub(crate) fn bundle(entry: &str, sources: &BTreeMap<String, String>) -> Result<String, String> {
    let (entry, _) = sources.get_key_value(entry).expect("validated entry");
    let mut bundle = Bundle {
        sources,
        ids: HashMap::from([(entry.as_str(), 0)]),
        pending: vec![entry.as_str()],
        modules: vec![],
    };
    // A private require sees snapshot modules and the three host modules only.
    let mut output = Output(b"module.exports = ((external, modules) => {
const cache = [];
function load(id) {
  if (id === '@orbital/jsx' || id === 'solid-js' || id === 'solid-js/store') return external(id);
  if (typeof id !== 'string' || !/^#[0-9]+$/.test(id)) throw new Error('Unsupported project import: ' + id);
  const index = Number(id.slice(1));
  if (index >= modules.length) throw new Error('Missing project module: ' + id);
  if (cache[index]) return cache[index].exports;
  const module = cache[index] = { exports: {} };
  try { modules[index].call(module.exports, load, module, module.exports); }
  catch (error) { delete cache[index]; throw error; }
  return module.exports;
}
return load('#0');
})(require, [\n".to_vec());
    let mut index = 0;
    while let Some(&file) = bundle.pending.get(index) {
        bundle.emit(file, &mut output)?;
        output.write_all(b",\n").map_err(|e| e.to_string())?;
        index += 1;
    }
    output.write_all(b"]);\n").map_err(|e| e.to_string())?;
    bundle.validate_exports()?;
    String::from_utf8(output.0).map_err(|error| error.to_string())
}

struct Output(Vec<u8>);

impl Write for Output {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if bytes.len() > MAX_OUTPUT - self.0.len() {
            return Err(io::Error::other(
                "Compiled project exceeds the supported output size.",
            ));
        }
        self.0.write(bytes)
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn relative_path(file: &str, path: &str) -> Option<String> {
    if !path.starts_with("./") && !path.starts_with("../") {
        return None;
    }
    let mut parts: Vec<_> = file.split('/').collect();
    parts.pop();
    for part in path.split('/') {
        match part {
            "" | "." => (),
            ".." => {
                parts.pop()?;
            }
            _ => parts.push(part),
        }
    }
    Some(parts.join("/"))
}

fn syntax(file: &str) -> (bool, Syntax) {
    let ts = file.ends_with(".ts") || file.ends_with(".tsx");
    (
        ts,
        if ts {
            Syntax::Typescript(TsSyntax {
                tsx: file.ends_with(".tsx"),
                ..Default::default()
            })
        } else {
            Syntax::Es(EsSyntax {
                jsx: true,
                ..Default::default()
            })
        },
    )
}

fn strip_types(program: Program, unresolved: Mark, top_level: Mark) -> Program {
    program.apply(typescript(
        swc_core::ecma::transforms::typescript::Config {
            verbatim_module_syntax: true,
            native_class_properties: true,
            import_export_assign_config:
                swc_core::ecma::transforms::typescript::TsImportExportAssignConfig::Preserve,
            ..Default::default()
        },
        unresolved,
        top_level,
    ))
}

pub(crate) fn json_imports(file: &str, source: &str) -> std::collections::BTreeSet<String> {
    let mut imports = std::collections::BTreeSet::new();
    let cm: Lrc<SourceMap> = Default::default();
    let source = cm.new_source_file(FileName::Custom(file.into()).into(), source.to_owned());
    let (ts, syntax) = syntax(file);
    let mut errors = vec![];
    let Ok(module) = parse_file_as_module(&source, syntax, EsVersion::latest(), None, &mut errors)
    else {
        return imports;
    };
    if !errors.is_empty() {
        return imports;
    }
    let unresolved = Mark::new();
    let top_level = Mark::new();
    let mut program = Program::Module(module).apply(resolver(unresolved, top_level, ts));
    if ts {
        program = strip_types(program, unresolved, top_level);
    }
    program.visit_mut_with(&mut Links {
        resolve: |path: &str| {
            if path.ends_with(".json") {
                if let Some(path) =
                    relative_path(file, path).filter(|path| json_file(path) && safe_path(path))
                {
                    imports.insert(path);
                }
            }
            Some(path.to_owned())
        },
        unresolved: SyntaxContext::empty().apply_mark(unresolved),
        in_function: false,
        error: None,
    });
    imports
}

struct Bundle<'a> {
    sources: &'a BTreeMap<String, String>,
    ids: HashMap<&'a str, usize>,
    pending: Vec<&'a str>,
    modules: Vec<ModuleExports>,
}

impl<'a> Bundle<'a> {
    fn resolve(&mut self, file: &str, path: &str) -> Option<String> {
        if path == "@diffusionstudio/jsx" {
            return Some(RUNTIME.to_owned());
        }
        if matches!(path, RUNTIME | "solid-js" | "solid-js/store") {
            return Some(path.to_owned());
        }
        let base = relative_path(file, path)?;
        let prefix = if base.is_empty() {
            String::new()
        } else {
            format!("{base}/")
        };
        let source = std::iter::once(base.clone())
            .chain(EXTENSIONS.map(|ext| format!("{base}{ext}")))
            .filter(|_| !path.ends_with('/'))
            .chain(EXTENSIONS.map(|ext| format!("{prefix}index{ext}")))
            .filter(|candidate| !json_file(candidate) || path.ends_with(".json"))
            .find_map(|candidate| {
                self.sources
                    .get_key_value(&candidate)
                    .map(|(file, _)| file.as_str())
            })?;
        let id = *self.ids.entry(source).or_insert_with(|| {
            self.pending.push(source);
            self.pending.len() - 1
        });
        Some(format!("#{id}"))
    }

    fn validate_exports(&self) -> Result<(), String> {
        for (index, module) in self.modules.iter().enumerate() {
            for request in &module.requests {
                let mut pending = vec![(request.target, &request.name)];
                let mut seen = HashSet::new();
                let mut binding = None;
                let mut opaque = false;
                let mut ambiguous = false;
                while let Some((target, name)) = pending.pop() {
                    if !seen.insert((target, name)) {
                        continue;
                    }
                    let exports = &self.modules[target];
                    let candidate = match exports.names.get(name) {
                        Some(ExportBinding::Forward { target, name }) => {
                            pending.push((*target, name));
                            continue;
                        }
                        Some(local @ ExportBinding::Local(_)) => (Some(target), local),
                        Some(binding) => (None, binding),
                        None if !exports.esm => {
                            opaque = true;
                            continue;
                        }
                        None if name != "default" => {
                            opaque |= exports.external_star;
                            pending.extend(exports.stars.iter().map(|&target| (target, name)));
                            continue;
                        }
                        None => continue,
                    };
                    if binding.is_some_and(|previous| previous != candidate) {
                        ambiguous = true;
                        break;
                    }
                    binding = Some(candidate);
                }
                if ambiguous || (binding.is_none() && !opaque) {
                    let message = if ambiguous {
                        "Ambiguous export"
                    } else {
                        "No matching export"
                    };
                    return Err(format!(
                        "{}:{}:{}: {message} {:?} in {:?}.",
                        self.pending[index],
                        request.line,
                        request.column,
                        request.name.as_ref(),
                        self.pending[request.target],
                    ));
                }
            }
        }
        Ok(())
    }

    fn emit(&mut self, file: &'a str, output: &mut Output) -> Result<(), String> {
        if json_file(file) {
            let source = &self.sources[file];
            // Validate the syntax without decoding escapes that JSON.parse accepts.
            serde_json::from_str::<&serde_json::value::RawValue>(source)
                .map_err(|error| format!("{file}: Invalid JSON: {error}"))?;
            let literal = serde_json::to_string(source)
                .map_err(|error| error.to_string())?
                .replace('\u{2028}', "\\u2028")
                .replace('\u{2029}', "\\u2029");
            self.modules.push(ModuleExports {
                esm: true,
                names: HashMap::from([("default".into(), ExportBinding::Local("default".into()))]),
                ..Default::default()
            });
            return write!(
                output,
                "function(require, module, exports) {{ module.exports = {{ __esModule: true, default: JSON.parse({literal}) }}; }}"
            ).map_err(|error| error.to_string());
        }

        let cm: Lrc<SourceMap> = Default::default();
        let comments = SingleThreadedComments::default();
        let source = cm.new_source_file(
            FileName::Custom(file.into()).into(),
            self.sources[file].clone(),
        );
        let (ts, syntax) = syntax(file);
        let diagnostic = |span: Span, message: &str| {
            let loc = cm.lookup_char_pos(span.lo);
            format!("{file}:{}:{}: {message}", loc.line, loc.col_display + 1)
        };
        let mut errors = vec![];
        let module = parse_file_as_module(
            &source,
            syntax,
            EsVersion::latest(),
            Some(&comments),
            &mut errors,
        )
        .map_err(|error| diagnostic(error.span(), &error.kind().msg()))?;
        if let Some(error) = errors.first() {
            return Err(diagnostic(error.span(), &error.kind().msg()));
        }

        let unresolved = Mark::new();
        let top_level = Mark::new();
        let unresolved_ctx = SyntaxContext::empty().apply_mark(unresolved);
        let mut program = Program::Module(module);
        let runtime = ast::private("_orbitalJsx");
        let has_jsx = jsx::prepare(&mut program, file, &runtime);
        program = program.apply(resolver(unresolved, top_level, ts));
        let inspectors = if source.src.contains("@inspect") {
            inspect::prepare(&mut program, &comments, file, &runtime)
                .map_err(|(span, message)| diagnostic(span, &message))?
        } else {
            Default::default()
        };
        if ts {
            program = strip_types(program, unresolved, top_level);
        }
        let mut import_meta = BrowserImportMeta(false);
        program.visit_mut_with(&mut import_meta);
        let mut links = Links {
            resolve: |path: &str| self.resolve(file, path),
            unresolved: unresolved_ctx,
            in_function: false,
            error: None,
        };
        program.visit_mut_with(&mut links);
        if let Some((span, message)) = links.error {
            return Err(diagnostic(span, &message));
        }

        let Program::Module(module) = &program else {
            unreachable!()
        };
        let exports = ModuleExports::collect(module, &cm, import_meta.0);
        let esm = exports.esm;
        self.modules.push(exports);

        inspect::rewrite(&mut program, &inspectors);
        let uses_jsx = has_jsx
            && jsx::lower(&mut program, &comments, unresolved_ctx, &runtime)
                .map_err(|(span, message)| diagnostic(span, &message))?;
        if uses_jsx || !inspectors.is_empty() {
            let Program::Module(module) = &mut program else {
                unreachable!()
            };
            module.body.insert(
                0,
                ModuleDecl::Import(ImportDecl {
                    span: swc_core::common::DUMMY_SP,
                    specifiers: vec![ImportSpecifier::Namespace(ImportStarAsSpecifier {
                        span: swc_core::common::DUMMY_SP,
                        local: runtime,
                    })],
                    src: Box::new(Str {
                        span: swc_core::common::DUMMY_SP,
                        value: RUNTIME.into(),
                        raw: None,
                    }),
                    type_only: false,
                    with: None,
                    phase: ImportPhase::Evaluation,
                })
                .into(),
            );
        }

        program = HELPERS.set(&Helpers::new(false), || {
            program
                .apply(common_js(
                    Default::default(),
                    unresolved,
                    Config {
                        allow_top_level_this: !esm,
                        strict_mode: esm,
                        ..Default::default()
                    },
                    FeatureFlag {
                        support_block_scoping: true,
                        support_arrow: true,
                    },
                ))
                .apply(inject_helpers(unresolved))
        });
        let Program::Module(module) = program else {
            unreachable!()
        };
        let mut statements = Vec::with_capacity(module.body.len());
        for item in module.body {
            let ModuleItem::Stmt(statement) = item else {
                return Err(format!(
                    "{file}: Could not lower project module to CommonJS."
                ));
            };
            statements.push(statement);
        }
        let factory = Expr::Fn(FnExpr {
            ident: None,
            function: Box::new(Function {
                params: ["require", "module", "exports"]
                    .into_iter()
                    .map(|name| Param {
                        pat: Ident::new(name.into(), swc_core::common::DUMMY_SP, unresolved_ctx)
                            .into(),
                        span: swc_core::common::DUMMY_SP,
                        decorators: vec![],
                    })
                    .collect(),
                body: Some(FunctionBody {
                    stmts: statements,
                    ..Default::default()
                }),
                ..Default::default()
            }),
        });
        let wrapped = Program::Script(Script {
            body: vec![ast::statement(factory)],
            ..Default::default()
        })
        .apply(hygiene())
        .apply(fixer(None));
        let Program::Script(mut wrapped) = wrapped else {
            unreachable!()
        };
        let Stmt::Expr(statement) = wrapped.body.pop().unwrap() else {
            unreachable!()
        };
        let mut emitter = Emitter {
            cfg: swc_core::ecma::codegen::Config::default(),
            cm: cm.clone(),
            comments: None,
            wr: JsWriter::new(cm, "\n", output, None),
        };
        statement
            .expr
            .emit_with(&mut emitter)
            .map_err(|error| format!("{file}: {error}"))
    }
}

#[derive(Clone, PartialEq, Eq)]
enum ExportBinding {
    Local(Atom),
    Forward { target: usize, name: Atom },
    External(Wtf8Atom, Atom),
    Namespace(Wtf8Atom),
}

struct ExportRequest {
    target: usize,
    name: Atom,
    line: usize,
    column: usize,
}

#[derive(Default)]
struct ModuleExports {
    esm: bool,
    names: HashMap<Atom, ExportBinding>,
    stars: Vec<usize>,
    external_star: bool,
    requests: Vec<ExportRequest>,
}

fn local_module(src: &Str) -> Option<usize> {
    src.value.as_str()?.strip_prefix('#')?.parse().ok()
}

impl ModuleExports {
    fn imported_binding(
        &mut self,
        cm: &SourceMap,
        span: Span,
        src: &Str,
        name: Option<Atom>,
    ) -> ExportBinding {
        let Some(name) = name else {
            return ExportBinding::Namespace(src.value.clone());
        };
        let Some(target) = local_module(src) else {
            return ExportBinding::External(src.value.clone(), name);
        };
        let pos = cm.lookup_char_pos(span.lo);
        self.requests.push(ExportRequest {
            target,
            name: name.clone(),
            line: pos.line,
            column: pos.col_display + 1,
        });
        ExportBinding::Forward { target, name }
    }

    fn collect(module: &Module, cm: &SourceMap, import_meta: bool) -> Self {
        let mut exports = Self {
            esm: import_meta,
            ..Default::default()
        };
        let mut imported = HashMap::new();
        for item in &module.body {
            if let ModuleItem::ModuleDecl(ModuleDecl::Import(import)) = item {
                exports.esm = true;
                for specifier in &import.specifiers {
                    let name = match specifier {
                        ImportSpecifier::Named(named) => Some(named.imported.as_ref().map_or_else(
                            || named.local.sym.clone(),
                            |name| name.atom().into_owned(),
                        )),
                        ImportSpecifier::Default(_) => Some("default".into()),
                        ImportSpecifier::Namespace(_) => None,
                    };
                    let binding = exports.imported_binding(cm, specifier.span(), &import.src, name);
                    imported.insert(specifier.local().to_id(), binding);
                }
            }
        }
        for item in &module.body {
            let ModuleItem::ModuleDecl(decl) = item else {
                continue;
            };
            match decl {
                ModuleDecl::ExportDefaultDecl(export) => {
                    let local = match &export.decl {
                        DefaultDecl::Class(class) => class.ident.as_ref(),
                        DefaultDecl::Fn(function) => function.ident.as_ref(),
                        DefaultDecl::TsInterfaceDecl(_) => continue,
                    };
                    exports.names.insert(
                        "default".into(),
                        ExportBinding::Local(
                            local.map_or_else(|| "default".into(), |id| id.sym.clone()),
                        ),
                    );
                }
                ModuleDecl::ExportDefaultExpr(_) => {
                    exports
                        .names
                        .insert("default".into(), ExportBinding::Local("default".into()));
                }
                ModuleDecl::ExportDecl(export) => {
                    let names = match &export.decl {
                        Decl::Class(class) => vec![class.ident.sym.clone()],
                        Decl::Fn(function) => vec![function.ident.sym.clone()],
                        Decl::Var(var) => find_pat_ids::<_, Id>(&var.decls)
                            .into_iter()
                            .map(|id| id.0)
                            .collect(),
                        Decl::Using(var) => find_pat_ids::<_, Id>(&var.decls)
                            .into_iter()
                            .map(|id| id.0)
                            .collect(),
                        _ => vec![],
                    };
                    exports.names.extend(
                        names
                            .into_iter()
                            .map(|name| (name.clone(), ExportBinding::Local(name))),
                    );
                }
                ModuleDecl::ExportNamed(export) => {
                    for specifier in &export.specifiers {
                        let (name, binding) = match specifier {
                            ExportSpecifier::Named(named) => {
                                let name = named
                                    .exported
                                    .as_ref()
                                    .unwrap_or(&named.orig)
                                    .atom()
                                    .into_owned();
                                let original = named.orig.atom().into_owned();
                                let binding = if let Some(src) = &export.src {
                                    exports.imported_binding(cm, named.span, src, Some(original))
                                } else if let ModuleExportName::Ident(id) = &named.orig
                                    && let Some(binding) = imported.get(&id.to_id())
                                {
                                    binding.clone()
                                } else {
                                    ExportBinding::Local(original)
                                };
                                (name, binding)
                            }
                            ExportSpecifier::Namespace(namespace) => (
                                namespace.name.atom().into_owned(),
                                exports.imported_binding(
                                    cm,
                                    namespace.span,
                                    export.src.as_deref().expect("namespace re-export source"),
                                    None,
                                ),
                            ),
                            ExportSpecifier::Default(default) => (default.exported.sym.clone(), {
                                let src = export.src.as_deref().expect("default re-export source");
                                exports.imported_binding(
                                    cm,
                                    default.span(),
                                    src,
                                    Some("default".into()),
                                )
                            }),
                        };
                        exports.names.insert(name, binding);
                    }
                }
                ModuleDecl::ExportAll(export) => {
                    if let Some(target) = local_module(&export.src) {
                        exports.stars.push(target);
                    } else {
                        exports.external_star = true;
                    }
                }
                ModuleDecl::Import(_)
                | ModuleDecl::TsExportAssignment(_)
                | ModuleDecl::TsNamespaceExport(_) => continue,
                ModuleDecl::TsImportEquals(import) => {
                    if !import.is_export {
                        continue;
                    }
                    exports.names.insert(
                        import.id.sym.clone(),
                        ExportBinding::Local(import.id.sym.clone()),
                    );
                }
            }
            exports.esm = true;
        }
        exports
    }
}

struct Links<F> {
    resolve: F,
    unresolved: SyntaxContext,
    in_function: bool,
    error: Option<(Span, String)>,
}

impl<F: FnMut(&str) -> Option<String>> Links<F> {
    fn check_await(&mut self, span: Span) {
        if !self.in_function {
            self.error.get_or_insert_with(|| {
                (
                    span,
                    "Top-level await is unavailable in a CommonJS project bundle.".into(),
                )
            });
        }
    }

    fn rewrite(&mut self, src: &mut Str) {
        let path = src.value.to_string_lossy();
        if let Some(id) = (self.resolve)(&path) {
            src.value = id.into();
            src.raw = None;
        } else {
            self.error.get_or_insert_with(|| (src.span, format!(
                "Unsupported project import: {path}. Use npm run dev:desktop:electron for custom dependencies."
            )));
        }
    }
}

impl<F: FnMut(&str) -> Option<String>> VisitMut for Links<F> {
    fn visit_mut_function(&mut self, node: &mut Function) {
        let previous = std::mem::replace(&mut self.in_function, true);
        node.visit_mut_children_with(self);
        self.in_function = previous;
    }

    fn visit_mut_arrow_expr(&mut self, node: &mut ArrowExpr) {
        let previous = std::mem::replace(&mut self.in_function, true);
        node.visit_mut_children_with(self);
        self.in_function = previous;
    }

    fn visit_mut_await_expr(&mut self, node: &mut AwaitExpr) {
        self.check_await(node.span);
        node.visit_mut_children_with(self);
    }

    fn visit_mut_for_of_stmt(&mut self, node: &mut ForOfStmt) {
        if node.is_await {
            self.check_await(node.span);
        }
        node.visit_mut_children_with(self);
    }

    fn visit_mut_using_decl(&mut self, node: &mut UsingDecl) {
        if node.is_await {
            self.check_await(node.span);
        }
        node.visit_mut_children_with(self);
    }

    fn visit_mut_import_decl(&mut self, node: &mut ImportDecl) {
        self.rewrite(&mut node.src);
    }

    fn visit_mut_named_export(&mut self, node: &mut NamedExport) {
        if let Some(src) = &mut node.src {
            self.rewrite(src);
        }
    }

    fn visit_mut_export_all(&mut self, node: &mut ExportAll) {
        self.rewrite(&mut node.src);
    }

    fn visit_mut_ts_import_equals_decl(&mut self, node: &mut TsImportEqualsDecl) {
        if let TsModuleRef::TsExternalModuleRef(source) = &mut node.module_ref {
            self.rewrite(&mut source.expr);
        }
    }

    fn visit_mut_call_expr(&mut self, node: &mut CallExpr) {
        let dynamic = matches!(node.callee, Callee::Import(_));
        let require = matches!(&node.callee, Callee::Expr(expr) if
            matches!(&**expr, Expr::Ident(id) if id.sym == "require" && id.ctxt == self.unresolved));
        if dynamic || require {
            match node.args.first_mut() {
                Some(ExprOrSpread { spread: None, expr })
                    if matches!(**expr, Expr::Lit(Lit::Str(_))) =>
                {
                    if let Expr::Lit(Lit::Str(src)) = &mut **expr {
                        self.rewrite(src);
                    }
                }
                _ => {
                    let message = if dynamic {
                        "Dynamic project imports must use a literal project-relative path."
                    } else {
                        "Project require calls must use a literal module path."
                    };
                    self.error.get_or_insert((node.span, message.into()));
                }
            }
        }
        node.visit_mut_children_with(self);
    }
}

struct BrowserImportMeta(bool);

impl VisitMut for BrowserImportMeta {
    fn visit_mut_expr(&mut self, node: &mut Expr) {
        if matches!(node, Expr::MetaProp(prop) if prop.kind == MetaPropKind::ImportMeta) {
            self.0 = true;
            // Browser bundles have no host import.meta fields.
            *node = ast::object(vec![]);
        } else {
            node.visit_mut_children_with(self);
        }
    }
}
