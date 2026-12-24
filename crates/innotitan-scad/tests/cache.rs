//! 用缓存和从头编译，结果必须一个字节都不差。

use innotitan_scad::{Cache, Cancel, Files, Mode, compile};

struct One(String);

impl Files for One {
    fn read(&self, path: &str) -> Option<Vec<u8>> {
        (path == "main.scad").then(|| self.0.clone().into_bytes())
    }
}

fn build(source: &str, cache: &Cache) -> (String, Vec<String>) {
    let output = compile(&One(source.into()), "main.scad", Mode::Solid, &Cancel::default(), cache);
    (output.text, output.log)
}

const MODEL: &str = "
wall = 2;
module post(c) color(c) difference() { cylinder(d = 8, h = 10, $fn = 32); translate([0, 0, wall]) cylinder(d = 4, h = 10, $fn = 24); }
difference() { cube([40, 30, 5]); for (x = [8, 32]) translate([x, 15, -1]) cylinder(d = 5, h = 9, $fn = 20); }
for (x = [8, 32]) translate([x, 5, 4]) rotate([0, 0, x]) post(\"red\");
translate([20, 25, 4]) mirror([1, 0, 0]) post([0, 0.5, 1, 0.5]);
translate([20, 15, 4]) hull() { sphere(3, $fn = 16); translate([4, 0, 3]) cube(2); }
intersection() { translate([0, 0, 20]) cube(10); translate([5, 5, 25]) sphere(6, $fn = 24); }
";

#[test]
fn cached_results_match_a_fresh_compile() {
    let cache = Cache::default();
    let edits = [
        MODEL.to_string(),
        MODEL.to_string(),
        MODEL.replace("wall = 2", "wall = 3"),
        MODEL.replace("\"red\"", "\"green\""),
        MODEL.replace("cube([40, 30, 5])", "cube([44, 30, 5])"),
        MODEL.replace("d = 4", "d = 4.5"),
        MODEL.to_string(),
    ];
    for source in &edits {
        let warm = build(source, &cache);
        assert!(!warm.0.is_empty(), "{:?}", warm.1);
        assert!(warm == build(source, &Cache::default()), "缓存改变了结果");
    }
}

/// 界面和 AI 可能同时编译，共用一份缓存。
#[test]
fn compiles_can_share_a_cache_at_the_same_time() {
    let cache = Cache::default();
    let sources: Vec<String> = (2..8).map(|wall| MODEL.replace("wall = 2", &format!("wall = {wall}"))).collect();
    std::thread::scope(|scope| {
        for source in &sources {
            let cache = &cache;
            scope.spawn(move || assert!(build(source, cache) == build(source, &Cache::default())));
        }
    });
}
