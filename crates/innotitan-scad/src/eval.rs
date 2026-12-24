//! 求值器：作用域、表达式和模块。几何运算在 [`crate::modules`]，内置函数在 [`crate::functions`]。

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::{Rc, Weak};

use crate::ast::*;
use crate::functions;
use crate::geom::Geom;
use crate::modules;
use crate::parser::{Host, SyntaxError, assign, parse};
use crate::value::{Closure, MAX_RANGE, Range, Value, binary, unary};
use crate::{Cancel, Files};

/// 中止求值。原因已经写进日志。
#[derive(Debug)]
pub struct Abort;

pub type R<T> = Result<T, Abort>;

/// 调用嵌套上限。配合 `lib.rs` 里线程的栈大小。
const MAX_DEPTH: usize = 20_000;

#[derive(Default)]
struct Vars {
    list: Vec<(Sym, Value)>,
    /// 变量多的时候（大的库文件）才建索引。
    index: HashMap<Sym, usize>,
}

impl Vars {
    fn get(&self, name: Sym) -> Option<Value> {
        let at = if self.index.is_empty() {
            self.list.iter().position(|(n, _)| *n == name)?
        } else {
            *self.index.get(&name)?
        };
        Some(self.list[at].1.clone())
    }

    fn set(&mut self, name: Sym, value: Value) {
        let at = if self.index.is_empty() {
            self.list.iter().position(|(n, _)| *n == name)
        } else {
            self.index.get(&name).copied()
        };
        match at {
            Some(at) => self.list[at].1 = value,
            None => {
                self.list.push((name, value));
                if !self.index.is_empty() {
                    self.index.insert(name, self.list.len() - 1);
                } else if self.list.len() > 16 {
                    self.index = self.list.iter().enumerate().map(|(i, (n, _))| (*n, i)).collect();
                }
            }
        }
    }
}

/// 传给模块的子对象。
pub struct Children {
    pub body: Rc<Body>,
    pub scope: Rc<Scope>,
}

/// 书写位置上的作用域。
#[derive(Default)]
pub struct Scope {
    vars: RefCell<Vars>,
    body: Option<Rc<Body>>,
    uses: RefCell<Vec<Rc<Scope>>>,
    parent: Option<Rc<Scope>>,
    /// 模块体的作用域才有：调用时给的子对象。
    children: Option<Children>,
}

impl Scope {
    fn child(parent: &Rc<Scope>, body: Option<Rc<Body>>) -> Self {
        Self { body, parent: Some(parent.clone()), ..Self::default() }
    }

    fn chain(self: &Rc<Self>) -> impl Iterator<Item = &Rc<Scope>> {
        std::iter::successors(Some(self), |s| s.parent.as_ref())
    }

    fn children(self: &Rc<Self>) -> Option<&Children> {
        self.chain().find_map(|s| s.children.as_ref())
    }
}

/// 调用栈上的 `$` 变量。
#[derive(Default)]
pub struct Dynamic {
    vars: RefCell<Vars>,
    parent: Option<Rc<Dynamic>>,
}

/// 求值的环境：书写位置的作用域，加上调用栈。
#[derive(Clone)]
pub struct Env {
    pub scope: Rc<Scope>,
    pub dynamic: Rc<Dynamic>,
}

impl Env {
    fn nested(&self, body: Option<Rc<Body>>) -> Self {
        Self { scope: Rc::new(Scope::child(&self.scope, body)), dynamic: self.dynamic.clone() }
    }

    fn push_dynamic(&mut self) {
        self.dynamic = Rc::new(Dynamic { parent: Some(self.dynamic.clone()), ..Dynamic::default() });
    }
}

enum Callee {
    Closure(Rc<Lambda>, Rc<Scope>),
    Builtin(functions::Builtin),
}

/// 尾调用时换一个函数继续，不增加调用深度。
enum Step<'e> {
    Done(Value),
    Call(Callee, &'e [Arg], Env, Pos),
}

/// 常用名字的编号。
pub struct Known {
    pub fn_: Sym,
    pub fa: Sym,
    pub fs: Sym,
    children: Sym,
    parent_modules: Sym,
}

pub struct Interp<'a> {
    files: &'a dyn Files,
    pub cancel: &'a Cancel,
    pub names: Names,
    pub known: Known,
    pub log: Vec<String>,
    file_names: Vec<String>,
    libraries: HashMap<String, Option<Rc<Body>>>,
    library_scopes: HashMap<String, Rc<Scope>>,
    including: Vec<String>,
    base: Rc<Dynamic>,
    depth: usize,
    /// 正在执行的自定义模块，最里面的在最后。
    modules: Vec<Sym>,
    steps: u32,
    /// 被匿名函数引用的作用域会成环，结束时要手动断开。
    captured: Vec<Weak<Scope>>,
    /// `!` 选中的对象。
    pub root: Option<Geom>,
    pub geometry: modules::State,
}

/// 同样的警告最多记这么多条，避免循环里刷屏。
const MAX_LOG: usize = 2_000;

impl<'a> Interp<'a> {
    pub fn new(files: &'a dyn Files, cancel: &'a Cancel) -> Self {
        let mut names = Names::default();
        let known = Known {
            fn_: names.intern("$fn"),
            fa: names.intern("$fa"),
            fs: names.intern("$fs"),
            children: names.intern("$children"),
            parent_modules: names.intern("$parent_modules"),
        };
        let base = Dynamic::default();
        {
            let mut vars = base.vars.borrow_mut();
            let mut set = |name: &str, value: Value| vars.set(names.intern(name), value);
            set("$fn", 0.0.into());
            set("$fa", 12.0.into());
            set("$fs", 2.0.into());
            set("PI", std::f64::consts::PI.into());
            set("$t", 0.0.into());
            set("$preview", false.into());
            set("$vpr", Value::numbers(&[55.0, 0.0, 25.0]));
            set("$vpt", Value::numbers(&[0.0, 0.0, 0.0]));
            set("$vpd", 140.0.into());
            set("$vpf", 22.5.into());
        }
        Self {
            files,
            cancel,
            names,
            known,
            log: Vec::new(),
            file_names: Vec::new(),
            libraries: HashMap::new(),
            library_scopes: HashMap::new(),
            including: Vec::new(),
            base: Rc::new(base),
            depth: 0,
            modules: Vec::new(),
            steps: 0,
            captured: Vec::new(),
            root: None,
            geometry: modules::State::default(),
        }
    }

    // ----- 日志 -----

    pub fn say(&mut self, line: String) {
        if self.log.len() < MAX_LOG {
            self.log.push(line);
        }
    }

    pub fn warn(&mut self, pos: Pos, message: impl std::fmt::Display) {
        let place = self.place(pos);
        self.say(format!("WARNING: {message} {place}"));
    }

    pub fn fail<T>(&mut self, pos: Pos, message: impl std::fmt::Display) -> R<T> {
        let place = self.place(pos);
        // 错误一定要留下，不受条数限制。
        self.log.push(format!("ERROR: {message} {place}"));
        Err(Abort)
    }

    fn place(&self, pos: Pos) -> String {
        let file = self.file_names.get(pos.file as usize).map_or("", String::as_str);
        format!("in file {file}, line {}", pos.line)
    }

    /// 每一步都便宜地看一眼有没有被取消。
    pub fn tick(&mut self) -> R<()> {
        self.steps = self.steps.wrapping_add(1);
        if self.steps.is_multiple_of(1024) && self.cancel.is_cancelled() { Err(Abort) } else { Ok(()) }
    }

    pub fn file_of(&self, pos: Pos) -> &str {
        self.file_names.get(pos.file as usize).map_or("", String::as_str)
    }

    pub fn read(&self, from: Pos, path: &str) -> Option<(String, Vec<u8>)> {
        crate::candidates(self.file_of(from), path).into_iter().find_map(|p| Some((p.clone(), self.files.read(&p)?)))
    }

    // ----- 文件 -----

    pub fn run(&mut self, target: &str) -> R<Vec<Geom>> {
        let Some(body) = self.load(target) else { return Err(Abort) };
        let scope = Scope { body: Some(body.clone()), ..Scope::default() };
        let env = Env { scope: Rc::new(scope), dynamic: self.base.clone() };
        let env = self.enter(env, &body)?;
        self.statements(&body, &env)
    }

    /// 断开闭包和作用域之间的环。
    pub fn dispose(&mut self) {
        for scope in self.captured.drain(..).filter_map(|s| s.upgrade()) {
            *scope.vars.borrow_mut() = Vars::default();
        }
        self.library_scopes.clear();
    }

    fn load(&mut self, path: &str) -> Option<Rc<Body>> {
        if let Some(body) = self.libraries.get(path) {
            return body.clone();
        }
        // 先占位：互相 `use` 的文件不会无限递归。
        self.libraries.insert(path.to_string(), None);
        let mut body = Body::default();
        let parsed = self.parse_into(path, &mut body);
        let body = match parsed {
            Ok(()) => Some(Rc::new(body)),
            Err(_) => {
                self.log.push(format!("Can't parse file '{path}'!"));
                None
            }
        };
        self.libraries.insert(path.to_string(), body.clone());
        body
    }

    fn parse_into(&mut self, path: &str, body: &mut Body) -> Result<(), SyntaxError> {
        let Some(source) = self.files.read(path) else {
            self.log.push(format!("ERROR: Can't open input file '{path}'!"));
            return Err(SyntaxError(0));
        };
        let file = self.file_names.len() as u32;
        self.file_names.push(path.to_string());
        self.including.push(path.to_string());
        let result = parse(&String::from_utf8_lossy(&source), file, self, body);
        self.including.pop();
        // 出错的行号属于最里面的文件，外层只传递。
        if let Err(SyntaxError(line)) = &result
            && *line > 0
        {
            self.log.push(format!("ERROR: Parser error: syntax error in file {path}, line {line}"));
            return Err(SyntaxError(0));
        }
        result
    }

    fn library(&mut self, path: &str) -> R<Option<Rc<Scope>>> {
        if let Some(scope) = self.library_scopes.get(path) {
            return Ok(Some(scope.clone()));
        }
        let Some(body) = self.load(path) else { return Ok(None) };
        let scope = Rc::new(Scope { body: Some(body.clone()), ..Scope::default() });
        self.library_scopes.insert(path.to_string(), scope.clone());
        let dynamic = self.base.clone();
        self.enter(Env { scope: scope.clone(), dynamic }, &body)?;
        Ok(Some(scope))
    }

    // ----- 作用域 -----

    /// 求出 `body` 的变量。返回的环境带有其中设置的 `$` 变量。
    fn enter(&mut self, mut env: Env, body: &Rc<Body>) -> R<Env> {
        for path in &body.uses {
            if let Some(library) = self.library(path)? {
                env.scope.uses.borrow_mut().push(library);
            }
        }
        if body.assigns.iter().any(|a| self.names.is_special(a.name)) {
            env.push_dynamic();
        }
        for assign in &body.assigns {
            let value = self.expr(&assign.value, &env)?;
            self.define(&env, assign.name, value);
        }
        Ok(env)
    }

    fn define(&self, env: &Env, name: Sym, value: Value) {
        let vars = if self.names.is_special(name) { &env.dynamic.vars } else { &env.scope.vars };
        vars.borrow_mut().set(name, value);
    }

    pub fn special(&self, env: &Env, name: Sym) -> Option<Value> {
        std::iter::successors(Some(&env.dynamic), |d| d.parent.as_ref()).find_map(|d| d.vars.borrow().get(name))
    }

    fn lookup(&self, env: &Env, name: Sym) -> Option<Value> {
        if name == self.known.children {
            return Some((env.scope.children().map_or(0, |c| c.body.stmts.len()) as f64).into());
        }
        if name == self.known.parent_modules {
            return Some((self.modules.len() as f64).into());
        }
        if self.names.is_special(name) {
            return self.special(env, name);
        }
        env.scope.chain().find_map(|s| s.vars.borrow().get(name)).or_else(|| self.base.vars.borrow().get(name))
    }

    /// 依次绑定，后面的能看到前面的（`let`、`for` 的参数）。
    fn bind_sequential(&mut self, args: &[Arg], env: &Env) -> R<Env> {
        let mut inner = env.nested(None);
        if args.iter().any(|a| a.name.is_some_and(|n| self.names.is_special(n))) {
            inner.push_dynamic();
        }
        for arg in args {
            let value = self.expr(&arg.value, &inner)?;
            if let Some(name) = arg.name {
                self.define(&inner, name, value);
            }
        }
        Ok(inner)
    }

    /// 把实参绑到形参上，多出来的名字给警告。
    fn bind(&mut self, params: &[Param], args: &[Arg], caller: &Env, inner: &mut Env, pos: Pos) -> R<()> {
        let mut values: Vec<Option<Value>> = vec![None; params.len()];
        let mut specials = Vec::new();
        let mut next = 0;
        let mut extra = false;
        for arg in args {
            let value = self.expr(&arg.value, caller)?;
            match arg.name {
                Some(name) => match params.iter().position(|p| p.name == name) {
                    Some(at) => {
                        if values[at].is_some() {
                            let name = self.names.get(name).clone();
                            self.warn(pos, format!("argument \"{name}\" overrides positional argument"));
                        }
                        values[at] = Some(value);
                    }
                    None if self.names.is_special(name) => specials.push((name, value)),
                    None => {
                        let name = self.names.get(name).clone();
                        self.warn(pos, format!("variable \"{name}\" not specified as parameter"));
                    }
                },
                None => {
                    while values.get(next).is_some_and(Option::is_some) {
                        next += 1;
                    }
                    match values.get_mut(next) {
                        Some(slot) => *slot = Some(value),
                        None => extra = true,
                    }
                    next += 1;
                }
            }
        }
        if extra {
            self.warn(pos, "Too many unnamed arguments supplied");
        }
        if !specials.is_empty() || params.iter().any(|p| self.names.is_special(p.name)) {
            inner.push_dynamic();
        }
        for (name, value) in specials {
            self.define(inner, name, value);
        }
        // 默认值在定义处求值，看不到别的形参。
        let definition = Env {
            scope: inner.scope.parent.clone().unwrap_or_else(|| inner.scope.clone()),
            dynamic: inner.dynamic.clone(),
        };
        for (param, value) in params.iter().zip(values) {
            let value = match (value, &param.default) {
                (Some(value), _) => value,
                (None, Some(default)) => self.expr(default, &definition)?,
                (None, None) => Value::Undef,
            };
            self.define(inner, param.name, value);
        }
        Ok(())
    }

    // ----- 表达式 -----

    pub fn expr(&mut self, expr: &Expr, env: &Env) -> R<Value> {
        match self.step(expr, env)? {
            Step::Done(value) => Ok(value),
            Step::Call(callee, args, env, pos) => self.call(callee, args, &env, pos),
        }
    }

    fn call(&mut self, callee: Callee, args: &[Arg], env: &Env, pos: Pos) -> R<Value> {
        let (lambda, scope) = match callee {
            Callee::Builtin(builtin) => return self.call_builtin(builtin, args, env, pos),
            Callee::Closure(lambda, scope) => (lambda, scope),
        };
        self.descend(pos, |s| format!("function '{}'", lambda.name.map_or("", |n| s.names.get(n))))?;
        let mut inner = Env { scope: Rc::new(Scope::child(&scope, None)), dynamic: env.dynamic.clone() };
        self.bind(&lambda.params, args, env, &mut inner, pos)?;
        let mut lambda = lambda;
        let value = loop {
            let current = lambda.clone();
            match self.step(&current.body, &inner)? {
                Step::Done(value) => break value,
                Step::Call(Callee::Builtin(builtin), args, env, pos) => {
                    break self.call_builtin(builtin, args, &env, pos)?;
                }
                Step::Call(Callee::Closure(next, scope), args, env, pos) => {
                    self.tick()?;
                    let mut fresh = Env { scope: Rc::new(Scope::child(&scope, None)), dynamic: env.dynamic.clone() };
                    self.bind(&next.params, args, &env, &mut fresh, pos)?;
                    inner = fresh;
                    lambda = next;
                }
            }
        };
        self.depth -= 1;
        Ok(value)
    }

    fn call_builtin(&mut self, builtin: functions::Builtin, args: &[Arg], env: &Env, pos: Pos) -> R<Value> {
        let mut values = Vec::with_capacity(args.len());
        for arg in args {
            values.push(self.expr(&arg.value, env)?);
        }
        functions::call(self, builtin, values, pos)
    }

    fn descend(&mut self, pos: Pos, what: impl Fn(&Self) -> String) -> R<()> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            let what = what(self);
            return self.fail(pos, format!("Recursion detected calling {what}"));
        }
        self.tick()
    }

    fn callee(&mut self, expr: &Expr, env: &Env) -> R<Option<Callee>> {
        let value = if let ExprKind::Var(name) = expr.kind {
            for scope in env.scope.chain() {
                if let Some(lambda) = scope.body.as_ref().and_then(|b| b.functions.get(&name)) {
                    return Ok(Some(Callee::Closure(lambda.clone(), scope.clone())));
                }
                if let Some(Value::Func(f)) = scope.vars.borrow().get(name) {
                    return Ok(Some(Callee::Closure(f.lambda.clone(), f.scope.clone())));
                }
                for library in scope.uses.borrow().iter().rev() {
                    if let Some(lambda) = library.body.as_ref().and_then(|b| b.functions.get(&name)) {
                        return Ok(Some(Callee::Closure(lambda.clone(), library.clone())));
                    }
                }
            }
            if let Some(builtin) = functions::find(self.names.get(name)) {
                return Ok(Some(Callee::Builtin(builtin)));
            }
            match self.special(env, name) {
                Some(value) => value,
                None => {
                    let name = self.names.get(name).clone();
                    self.warn(expr.pos, format!("Ignoring unknown function '{name}'"));
                    return Ok(None);
                }
            }
        } else {
            self.expr(expr, env)?
        };
        match value {
            Value::Func(f) => Ok(Some(Callee::Closure(f.lambda.clone(), f.scope.clone()))),
            other => {
                self.warn(expr.pos, format!("Can't call function on {}", other.type_name()));
                Ok(None)
            }
        }
    }

    fn step<'e>(&mut self, expr: &'e Expr, env: &Env) -> R<Step<'e>> {
        let value = match &expr.kind {
            ExprKind::Undef => Value::Undef,
            ExprKind::Bool(b) => Value::Bool(*b),
            ExprKind::Num(n) => Value::Num(*n),
            ExprKind::Str(s) => Value::Str(s.clone()),
            ExprKind::Var(name) => match self.lookup(env, *name) {
                Some(value) => value,
                None => {
                    let name = self.names.get(*name).clone();
                    self.warn(expr.pos, format!("Ignoring unknown variable \"{name}\""));
                    Value::Undef
                }
            },
            ExprKind::Unary(op, x) => {
                let x = self.expr(x, env)?;
                self.checked(unary(*op, &x), expr.pos)
            }
            ExprKind::Binary(BinOp::And, a, b) => {
                (self.expr(a, env)?.truthy() && self.expr(b, env)?.truthy()).into()
            }
            ExprKind::Binary(BinOp::Or, a, b) => (self.expr(a, env)?.truthy() || self.expr(b, env)?.truthy()).into(),
            ExprKind::Binary(op, a, b) => {
                let a = self.expr(a, env)?;
                let b = self.expr(b, env)?;
                self.checked(binary(*op, &a, &b), expr.pos)
            }
            ExprKind::Ternary(c, a, b) => {
                return if self.expr(c, env)?.truthy() { self.step(a, env) } else { self.step(b, env) };
            }
            ExprKind::Index(x, i) => {
                let x = self.expr(x, env)?;
                let i = self.expr(i, env)?;
                index(&x, &i)
            }
            ExprKind::Member(x, name) => member(&self.expr(x, env)?, name),
            ExprKind::Call(callee, args) => {
                return Ok(match self.callee(callee, env)? {
                    Some(callee) => Step::Call(callee, args, env.clone(), expr.pos),
                    None => Step::Done(Value::Undef),
                });
            }
            ExprKind::Range(a, step, b) => {
                let begin = self.expr(a, env)?;
                let step = step.as_ref().map_or(Ok(Value::Num(1.0)), |s| self.expr(s, env))?;
                let end = self.expr(b, env)?;
                match (begin.num(), step.num(), end.num()) {
                    (Some(begin), Some(step), Some(end)) => Value::Range(Rc::new(Range { begin, step, end })),
                    (Some(_), None, Some(_)) => {
                        let mut shown = String::new();
                        step.show(&self.names, &mut shown);
                        self.warn(expr.pos, format!("Unable to convert [...:{shown}:...] to a step value"));
                        Value::Undef
                    }
                    _ => {
                        let (mut from, mut to) = (String::new(), String::new());
                        begin.show(&self.names, &mut from);
                        end.show(&self.names, &mut to);
                        self.warn(expr.pos, format!("Unable to convert [{from}:...:{to}] to a range"));
                        Value::Undef
                    }
                }
            }
            ExprKind::List(items) => {
                let mut out = Vec::with_capacity(items.len());
                for item in items {
                    self.generate(item, env, &mut out)?;
                }
                out.into()
            }
            ExprKind::Lambda(lambda) => {
                self.captured.push(Rc::downgrade(&env.scope));
                Value::Func(Rc::new(Closure { lambda: lambda.clone(), scope: env.scope.clone() }))
            }
            ExprKind::Let(args, x) => {
                let inner = self.bind_sequential(args, env)?;
                return self.step(x, &inner);
            }
            ExprKind::Assert(args, next) => {
                self.assert(args, env, expr.pos)?;
                return next.as_ref().map_or(Ok(Step::Done(Value::Undef)), |x| self.step(x, env));
            }
            ExprKind::Echo(args, next) => {
                self.echo(args, env)?;
                return next.as_ref().map_or(Ok(Step::Done(Value::Undef)), |x| self.step(x, env));
            }
            ExprKind::For(..) | ExprKind::ForC(..) | ExprKind::If(..) | ExprKind::Each(..) => {
                let mut out = Vec::new();
                self.generate(expr, env, &mut out)?;
                out.into()
            }
        };
        Ok(Step::Done(value))
    }

    fn checked(&mut self, result: Result<Value, String>, pos: Pos) -> Value {
        result.unwrap_or_else(|message| {
            self.warn(pos, message);
            Value::Undef
        })
    }

    /// 列表里的一项，可能产生多个值。
    fn generate(&mut self, expr: &Expr, env: &Env, out: &mut Vec<Value>) -> R<()> {
        self.tick()?;
        match &expr.kind {
            ExprKind::Let(args, x) => {
                let inner = self.bind_sequential(args, env)?;
                self.generate(x, &inner, out)
            }
            ExprKind::Each(x) => {
                let mut items = Vec::new();
                self.generate(x, env, &mut items)?;
                for item in items {
                    match item {
                        Value::List(inner) => out.extend(inner.iter().cloned()),
                        Value::Range(_) | Value::Str(_) => out.extend(self.elements(&item, expr.pos)),
                        Value::Undef => {}
                        other => out.push(other),
                    }
                }
                Ok(())
            }
            ExprKind::If(c, a, b) => {
                if self.expr(c, env)?.truthy() {
                    self.generate(a, env, out)
                } else {
                    b.as_ref().map_or(Ok(()), |b| self.generate(b, env, out))
                }
            }
            ExprKind::For(args, x) => self.for_each(args, env, expr.pos, &mut |s, env| s.generate(x, env, out)),
            ExprKind::ForC(init, cond, next, x) => {
                let mut current = self.bind_sequential(init, env)?;
                let mut count = 0.0;
                while self.expr(cond, &current)?.truthy() {
                    self.generate(x, &current, out)?;
                    // 每轮新开一层，但父级始终是外面的作用域，不会越嵌越深。
                    // 更新按书写顺序进行，后面的能看到前面的新值。
                    let mut fresh = env.nested(None);
                    fresh.dynamic = current.dynamic.clone();
                    {
                        let old = current.scope.vars.borrow();
                        let mut vars = fresh.scope.vars.borrow_mut();
                        old.list.iter().for_each(|(n, v)| vars.set(*n, v.clone()));
                    }
                    for arg in next {
                        let value = self.expr(&arg.value, &fresh)?;
                        if let Some(name) = arg.name {
                            self.define(&fresh, name, value);
                        }
                    }
                    current = fresh;
                    count += 1.0;
                    if count > MAX_RANGE {
                        return self.fail(expr.pos, "For loop counter exceeded limit");
                    }
                }
                Ok(())
            }
            _ => {
                let value = self.expr(expr, env)?;
                out.push(value);
                Ok(())
            }
        }
    }

    /// 可以循环的值展开成一项一项。
    pub fn elements(&mut self, value: &Value, pos: Pos) -> Vec<Value> {
        match value {
            Value::Undef => Vec::new(),
            Value::List(items) => items.to_vec(),
            Value::Str(s) => s.chars().map(|c| Value::from(c.to_string())).collect(),
            Value::Range(range) => {
                let Range { begin, step, end } = **range;
                if step > 0.0 && begin > end {
                    self.warn(pos, "begin is greater than the end, but step is positive");
                } else if step < 0.0 && begin < end {
                    self.warn(pos, "begin is smaller than the end, but step is negative");
                } else if range.len() > MAX_RANGE {
                    let count = range.len().min(f64::from(u32::MAX));
                    self.warn(pos, format!("Bad range parameter in for statement: too many elements ({count})"));
                    return Vec::new();
                }
                range.iter().collect()
            }
            other => vec![other.clone()],
        }
    }

    pub fn for_each(
        &mut self,
        args: &[Arg],
        env: &Env,
        pos: Pos,
        body: &mut dyn FnMut(&mut Self, &Env) -> R<()>,
    ) -> R<()> {
        let Some((arg, rest)) = args.split_first() else { return body(self, env) };
        let value = self.expr(&arg.value, env)?;
        for item in self.elements(&value, pos) {
            self.tick()?;
            let mut inner = env.nested(None);
            if let Some(name) = arg.name {
                if self.names.is_special(name) {
                    inner.push_dynamic();
                }
                self.define(&inner, name, item);
            }
            self.for_each(rest, &inner, pos, body)?;
        }
        Ok(())
    }

    fn echo(&mut self, args: &[Arg], env: &Env) -> R<()> {
        let mut line = String::from("ECHO: ");
        for (i, arg) in args.iter().enumerate() {
            if i > 0 {
                line.push_str(", ");
            }
            if let Some(name) = arg.name {
                line.push_str(self.names.get(name));
                line.push_str(" = ");
            }
            self.expr(&arg.value, env)?.show(&self.names, &mut line);
        }
        self.say(line);
        Ok(())
    }

    fn assert(&mut self, args: &[Arg], env: &Env, pos: Pos) -> R<()> {
        let find = |s: &Self, name: &str, at: usize| {
            args.iter()
                .find(|a| a.name.is_some_and(|n| &**s.names.get(n) == name))
                .or_else(|| args.iter().filter(|a| a.name.is_none()).nth(at))
        };
        let Some(condition) = find(self, "condition", 0) else {
            return self.fail(pos, "Assertion '' failed");
        };
        if self.expr(&condition.value, env)?.truthy() {
            return Ok(());
        }
        let text = Show(&self.names, &condition.value).to_string();
        let mut message = format!("Assertion '{text}' failed");
        if let Some(detail) = find(self, "message", 1) {
            message.push_str(": ");
            self.expr(&detail.value, env)?.show(&self.names, &mut message);
        }
        self.fail(pos, message)
    }

    // ----- 语句 -----

    /// 新开作用域求出一个块里的对象。
    pub fn block(&mut self, body: &Rc<Body>, env: &Env) -> R<Vec<Geom>> {
        if body.stmts.is_empty() {
            return Ok(Vec::new());
        }
        let inner = self.enter(env.nested(Some(body.clone())), body)?;
        self.statements(body, &inner)
    }

    /// 每个语句一个结果，`children(i)`、`difference()` 按位置取用。
    fn statements(&mut self, body: &Body, env: &Env) -> R<Vec<Geom>> {
        body.stmts.iter().map(|s| self.statement(s, env)).collect()
    }

    fn statement(&mut self, stmt: &Stmt, env: &Env) -> R<Geom> {
        self.tick()?;
        let geom = match &stmt.kind {
            StmtKind::If(condition, then, otherwise) => {
                let body = if self.expr(condition, env)?.truthy() { Some(then) } else { otherwise.as_ref() };
                let parts = body.map_or(Ok(Vec::new()), |body| self.block(body, env))?;
                modules::union(self, parts, stmt.pos)
            }
            StmtKind::Call { name, args, children } => self.instantiate(*name, args, children, env, stmt.pos)?,
        };
        if stmt.modifier == Modifier::Root && self.root.is_none() {
            self.root = Some(geom.clone());
        }
        Ok(geom)
    }

    fn instantiate(&mut self, name: Sym, args: &[Arg], children: &Rc<Body>, env: &Env, pos: Pos) -> R<Geom> {
        if let Some((module, scope)) = self.find_module(name, env) {
            return self.call_module(&module, scope, args, children, env, pos);
        }
        let text = self.names.get(name).clone();
        match &*text {
            "for" | "intersection_for" => {
                let mut parts = Vec::new();
                self.for_each(args, env, pos, &mut |s, env| {
                    let items = s.block(children, env)?;
                    parts.push(modules::union(s, items, pos));
                    Ok(())
                })?;
                if &*text == "for" { Ok(modules::union(self, parts, pos)) } else { modules::intersection(self, parts, pos) }
            }
            "let" => {
                let inner = self.bind_sequential(args, env)?;
                let parts = self.block(children, &inner)?;
                Ok(modules::union(self, parts, pos))
            }
            "echo" => {
                self.echo(args, env)?;
                let parts = self.block(children, env)?;
                Ok(modules::union(self, parts, pos))
            }
            "assert" => {
                self.assert(args, env, pos)?;
                let parts = self.block(children, env)?;
                Ok(modules::union(self, parts, pos))
            }
            "children" => self.children(args, env, pos),
            _ => {
                let Some(builtin) = modules::find(&text) else {
                    if &*text == "roof" {
                        self.warn(pos, "Experimental builtin module 'roof' is not enabled");
                    }
                    self.warn(pos, format!("Ignoring unknown module '{text}'"));
                    return Ok(Geom::Empty);
                };
                // 内置模块的参数和自定义模块一样绑定，`$fn` 等对子对象也有效。
                let mut inner = env.clone();
                let mut values: Vec<Value> = vec![Value::Undef; builtin.params.len()];
                let mut next = 0;
                let mut specials = Vec::new();
                for arg in args {
                    let value = self.expr(&arg.value, env)?;
                    let Some(name) = arg.name else {
                        if let Some(slot) = values.get_mut(next) {
                            *slot = value;
                        }
                        next += 1;
                        continue;
                    };
                    let text = self.names.get(name).clone();
                    match builtin.params.iter().position(|p| *p == &*text) {
                        Some(at) => values[at] = value,
                        None if text.starts_with('$') => specials.push((name, value)),
                        None => self.warn(pos, format!("variable \"{text}\" not specified as parameter")),
                    }
                }
                if !specials.is_empty() {
                    inner.push_dynamic();
                    specials.into_iter().for_each(|(name, value)| self.define(&inner, name, value));
                }
                let parts = self.block(children, &inner)?;
                modules::call(self, builtin, &values, parts, &inner, pos)
            }
        }
    }

    fn find_module(&self, name: Sym, env: &Env) -> Option<(Rc<ModuleDecl>, Rc<Scope>)> {
        env.scope.chain().find_map(|scope| {
            let own = scope.body.as_ref().and_then(|b| b.modules.get(&name)).map(|m| (m.clone(), scope.clone()));
            own.or_else(|| {
                scope.uses.borrow().iter().rev().find_map(|library| {
                    let module = library.body.as_ref()?.modules.get(&name)?;
                    Some((module.clone(), library.clone()))
                })
            })
        })
    }

    fn call_module(
        &mut self,
        module: &Rc<ModuleDecl>,
        scope: Rc<Scope>,
        args: &[Arg],
        children: &Rc<Body>,
        env: &Env,
        pos: Pos,
    ) -> R<Geom> {
        self.descend(pos, |s| format!("module '{}'", s.names.get(module.name)))?;
        self.modules.push(module.name);
        let children = Some(Children { body: children.clone(), scope: env.scope.clone() });
        let inner = Scope { children, ..Scope::child(&scope, Some(module.body.clone())) };
        let mut inner = Env { scope: Rc::new(inner), dynamic: env.dynamic.clone() };
        self.bind(&module.params, args, env, &mut inner, pos)?;
        let inner = self.enter(inner, &module.body)?;
        let parts = self.statements(&module.body, &inner)?;
        self.modules.pop();
        self.depth -= 1;
        Ok(modules::union(self, parts, pos))
    }

    fn children(&mut self, args: &[Arg], env: &Env, pos: Pos) -> R<Geom> {
        let index = args.first().map(|a| self.expr(&a.value, env)).transpose()?;
        let Some((body, scope)) = env.scope.children().map(|c| (c.body.clone(), c.scope.clone())) else {
            return Ok(Geom::Empty);
        };
        if body.stmts.is_empty() {
            return Ok(Geom::Empty);
        }
        // 子对象写在调用处，但 `$` 变量按现在的调用栈找。
        let outer = Env { scope: Rc::new(Scope::child(&scope, Some(body.clone()))), dynamic: env.dynamic.clone() };
        let inner = self.enter(outer, &body)?;
        let parts = match index {
            None => self.statements(&body, &inner)?,
            Some(index) => {
                let mut parts = Vec::new();
                for item in self.elements(&index, pos) {
                    let Some(at) = item.num() else { continue };
                    match body.stmts.get(at as usize).filter(|_| at >= 0.0) {
                        Some(stmt) => parts.push(self.statement(stmt, &inner)?),
                        None => {
                            let count = body.stmts.len();
                            self.warn(pos, format!("Children index ({at}) out of bounds ({count} children)"));
                        }
                    }
                }
                parts
            }
        };
        Ok(modules::union(self, parts, pos))
    }

    pub fn parent_module(&self, index: usize) -> Option<Rc<str>> {
        self.modules.iter().rev().nth(index).map(|name| self.names.get(*name).clone())
    }
}

impl Host for Interp<'_> {
    fn names(&mut self) -> &mut Names {
        &mut self.names
    }

    fn include(&mut self, path: &str, pos: Pos, body: &mut Body) -> Result<(), SyntaxError> {
        let Some(found) = self.locate(pos, path) else {
            self.warn(pos, format!("Can't open include file '{path}'."));
            return Ok(());
        };
        if self.including.contains(&found) {
            return Ok(());
        }
        let mut inner = Body::default();
        self.parse_into(&found, &mut inner)?;
        for Assign { name, value } in inner.assigns {
            assign(body, name, value, self);
        }
        body.functions.extend(inner.functions);
        body.modules.extend(inner.modules);
        body.stmts.extend(inner.stmts);
        body.uses.extend(inner.uses);
        Ok(())
    }

    fn resolve_use(&mut self, path: &str, pos: Pos) -> Option<String> {
        let found = self.locate(pos, path);
        if found.is_none() {
            self.warn(pos, format!("Can't open library '{path}'."));
        }
        found
    }

    fn overwritten(&mut self, name: Sym, first: Pos, again: Pos) {
        let name = self.names.get(name).clone();
        let place = self.place(again);
        self.say(format!("WARNING: \"{name}\" was assigned on line {} but was overwritten {place}", first.line));
    }
}

impl Interp<'_> {
    fn locate(&self, from: Pos, path: &str) -> Option<String> {
        crate::candidates(self.file_of(from), path).into_iter().find(|p| self.files.read(p).is_some())
    }
}

fn index(value: &Value, index: &Value) -> Value {
    let Some(i) = index.num().filter(|i| *i >= 0.0) else { return Value::Undef };
    let i = i as usize;
    match value {
        Value::List(items) => items.get(i).cloned().unwrap_or(Value::Undef),
        Value::Str(s) => s.chars().nth(i).map_or(Value::Undef, |c| c.to_string().into()),
        Value::Range(r) => [r.begin, r.step, r.end].get(i).map_or(Value::Undef, |n| (*n).into()),
        _ => Value::Undef,
    }
}

fn member(value: &Value, name: &str) -> Value {
    match (value, name) {
        (Value::List(_), "x" | "r") => index(value, &0.0.into()),
        (Value::List(_), "y" | "g") => index(value, &1.0.into()),
        (Value::List(_), "z" | "b") => index(value, &2.0.into()),
        (Value::List(_), "w" | "a") => index(value, &3.0.into()),
        (Value::Range(r), "begin") => r.begin.into(),
        (Value::Range(r), "step") => r.step.into(),
        (Value::Range(r), "end") => r.end.into(),
        _ => Value::Undef,
    }
}
