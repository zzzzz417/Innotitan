//! 坏代码不能拖垮调用它的程序。

use std::time::{Duration, Instant};

use innotitan_scad::{Cache, Cancel, Files, Mode, Output, compile};

struct One(String);

impl Files for One {
    fn read(&self, path: &str) -> Option<Vec<u8>> {
        (path == "main.scad").then(|| self.0.clone().into_bytes())
    }
}

fn run(source: &str) -> Output {
    compile(&One(source.into()), "main.scad", Mode::Solid, &Cancel::default(), &Cache::default())
}

#[test]
fn runaway_recursion_is_an_error() {
    for source in [
        "function f(n) = 1 + f(n + 1); echo(f(0));",
        "module m(n) { translate([1, 0, 0]) m(n + 1); } m(0);",
        "f = function(n) 1 + f(n + 1); echo(f(0));",
        "function a(n) = [b(n)]; function b(n) = [a(n)]; echo(a(0));",
    ] {
        let output = run(source);
        assert!(output.text.is_empty());
        assert!(output.log.last().unwrap().contains("Recursion detected"), "{source}: {:?}", output.log);
    }
}

#[test]
fn deep_but_finite_recursion_works() {
    let output = run("function sum(n) = n == 0 ? 0 : n + sum(n - 1); echo(sum(5000));\n\
        function count(n, acc = 0) = n == 0 ? acc : count(n - 1, acc + 1); echo(count(300000));");
    assert_eq!(output.log[..2], ["ECHO: 1.25025e+7", "ECHO: 300000"]);
}

#[test]
fn endless_work_can_be_cancelled() {
    for source in [
        "function f(n) = f(n + 1); echo(f(0));",
        "for (i = [0:9999999]) for (j = [0:9999999]) translate([i, j, 0]) cube(1);",
        "echo(len([for (i = 0; true; i = 0) if (i > 0) i]));",
    ] {
        let cancel = Cancel::default();
        let started = Instant::now();
        std::thread::scope(|scope| {
            let job = scope.spawn(|| compile(&One(source.into()), "main.scad", Mode::Solid, &cancel, &Cache::default()));
            std::thread::sleep(Duration::from_millis(100));
            cancel.cancel();
            assert!(job.join().unwrap().text.is_empty());
        });
        assert!(started.elapsed() < Duration::from_secs(10), "{source}");
    }
}

/// 残缺或奇怪的代码只能报错，不能崩溃。
#[test]
fn garbage_never_panics() {
    let source = include_str!("cases/language.scad");
    let cuts = source.char_indices().map(|(i, _)| i).step_by(37);
    for end in cuts {
        run(&source[..end]);
    }
    for source in ["", "\"", "/*", "cube(", "[[[[", "a=", "module", "x = \"\\u12\";", "\u{feff}cube(1);", "立方体();", "cube(1e999); sphere(0/0); cylinder(h=-1,r=1);",
        "linear_extrude(1, slices=1e30) square(1);", "sphere(1, $fn=1e30);", "polygon([]); polygon([[0,0]]); polyhedron([], []);", "polyhedron([[0,0,0]], [[0,0,0]]);", "rotate_extrude($fn=1) square(1);", "minkowski() { cube(1); }", "hull() { square(1); cube(1); }"] {
        run(source);
    }
}
