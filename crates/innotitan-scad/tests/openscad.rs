//! 和 OpenSCAD 对比：`cases/` 里每个文件的体积（面积）、包围盒、每种颜色的表面积和日志都要一致。
//!
//! 平时和 `expected/` 里记下来的 OpenSCAD 结果比，不需要装 OpenSCAD。
//! 加了用例或换了参照版本后重新记录：
//! `SCAD_RECORD=1 cargo test -p innotitan-scad --test openscad -- --ignored`

use std::collections::{BTreeMap, HashMap};
use std::fmt::Write;
use std::path::{Path, PathBuf};

use innotitan_scad::{Cache, Cancel, Files, Mode, compile};

struct Folder(PathBuf);

impl Files for Folder {
    fn read(&self, path: &str) -> Option<Vec<u8>> {
        std::fs::read(self.0.join(path)).ok()
    }
}

fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests")
}

fn cases() -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(root().join("cases"))
        .unwrap()
        .filter_map(|e| Some(e.unwrap().file_name().to_str()?.strip_suffix(".scad")?.to_string()))
        .collect();
    names.sort();
    names
}

/// 体积（面积）、包围盒，以及每种颜色的表面积。
#[derive(Debug, Default)]
struct Measure {
    size: f64,
    low: Vec<f64>,
    high: Vec<f64>,
    colors: BTreeMap<String, f64>,
}

impl Measure {
    fn include(&mut self, point: &[f64]) {
        if self.low.is_empty() {
            (self.low, self.high) = (point.to_vec(), point.to_vec());
        }
        for (i, x) in point.iter().enumerate() {
            self.low[i] = self.low[i].min(*x);
            self.high[i] = self.high[i].max(*x);
        }
    }
}

fn numbers(line: &str) -> Vec<f64> {
    line.split_whitespace().filter_map(|w| w.parse().ok()).collect()
}

/// 同时检查网格封闭：每条边正反各出现一样多次。
fn measure_off(text: &str) -> Measure {
    let mut lines = text.lines().skip(1);
    let counts = numbers(lines.next().unwrap());
    let points: Vec<Vec<f64>> = lines.by_ref().take(counts[0] as usize).map(numbers).collect();
    let mut m = Measure::default();
    points.iter().for_each(|p| m.include(p));
    let mut edges: HashMap<(usize, usize), i32> = HashMap::new();
    for face in lines.take(counts[1] as usize).map(numbers) {
        let corners: Vec<usize> = face[1..=face[0] as usize].iter().map(|i| *i as usize).collect();
        for (i, a) in corners.iter().enumerate() {
            let b = corners[(i + 1) % corners.len()];
            *edges.entry((*a.min(&b), *a.max(&b))).or_default() += if *a < b { 1 } else { -1 };
        }
        // 整个模型都没上色时 OpenSCAD 不写颜色。
        let color: Vec<String> = face[face[0] as usize + 1..].iter().map(f64::to_string).collect();
        let color = if color.is_empty() { "249,215,44".into() } else { color.join(",") };
        for i in 1..corners.len() - 1 {
            let [a, b, c] = [&points[corners[0]], &points[corners[i]], &points[corners[i + 1]]];
            let (u, v): (Vec<f64>, Vec<f64>) = (0..3).map(|k| (b[k] - a[k], c[k] - a[k])).unzip();
            let cross = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
            *m.colors.entry(color.clone()).or_default() += cross.iter().map(|x| x * x).sum::<f64>().sqrt() / 2.0;
            m.size += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0])
                + a[2] * (b[0] * c[1] - b[1] * c[0]))
                / 6.0;
        }
    }
    assert!(edges.values().all(|n| *n == 0), "网格不封闭");
    m
}

fn measure_svg(text: &str) -> Measure {
    let path = text.split("<path d=\"").nth(1).unwrap().split('"').next().unwrap();
    let mut m = Measure::default();
    for contour in path.split('z') {
        let points: Vec<Vec<f64>> =
            contour.split_whitespace().filter(|w| w.contains(',')).map(|w| numbers(&w.replace(',', " "))).collect();
        points.iter().for_each(|p| m.include(p));
        let next = points.iter().cycle().skip(1);
        m.size += points.iter().zip(next).map(|(a, b)| a[0] * b[1] - b[0] * a[1]).sum::<f64>() / 2.0;
    }
    m.size = m.size.abs();
    m
}

fn kept(line: &&str) -> bool {
    ["ECHO:", "WARNING:", "ERROR:"].iter().any(|p| line.starts_with(p))
}

/// 参照结果的文本：第一行是度量（没有几何时为 `none`），3D 的第二行是各颜色的面积，其余是日志。
fn describe(measure: Option<Measure>, log: &str) -> String {
    let mut out = match measure {
        Some(m) => {
            let all: Vec<String> =
                std::iter::once(m.size).chain(m.low).chain(m.high).map(|x| format!("{x:.6}")).collect();
            let colors: String = m.colors.iter().map(|(color, area)| format!(" {color}={area:.4}")).collect();
            all.join(" ") + &if colors.is_empty() { colors } else { format!("\nCOLORS:{colors}") }
        }
        None => "none".into(),
    };
    out.push('\n');
    log.lines().filter(kept).for_each(|line| writeln!(out, "{line}").unwrap());
    out
}

fn ours(name: &str) -> String {
    let folder = Folder(root().join("cases"));
    let target = format!("{name}.scad");
    let mut output = compile(&folder, &target, Mode::Solid, &Cancel::default(), &Cache::default());
    let flat = output.log.iter().any(|l| l.contains("not a 3D object"));
    if flat {
        output = compile(&folder, &target, Mode::Flat, &Cancel::default(), &Cache::default());
    }
    let measure = if flat { measure_svg } else { measure_off };
    describe((!output.text.is_empty()).then(|| measure(&output.text)), &output.log.join("\n"))
}

/// 取出 `COLORS:` 那行，剩下的原样返回。
fn split_colors(text: &str) -> (BTreeMap<&str, f64>, String) {
    let (colors, rest): (Vec<&str>, Vec<&str>) = text.lines().partition(|l| l.starts_with("COLORS:"));
    let pairs = colors.iter().flat_map(|l| l.split(' ').skip(1)).filter_map(|p| p.split_once('='));
    (pairs.map(|(color, area)| (color, area.parse().unwrap())).collect(), rest.join("\n") + "\n")
}

fn compare(name: &str, expected: &str) -> Result<(), String> {
    let actual = ours(name);
    let ((colors, actual), (wanted, expected)) = (split_colors(&actual), split_colors(expected));
    // 零星的碎面可能归到别的颜色，差得不多就算一致。
    let slack = 1e-3 * wanted.values().sum::<f64>();
    let area = |colors: &BTreeMap<&str, f64>, color| colors.get(color).copied().unwrap_or(0.0);
    if colors.keys().chain(wanted.keys()).any(|c| (area(&colors, c) - area(&wanted, c)).abs() > slack) {
        return Err(format!("{name}：颜色不同\n  实际 {colors:?}\n  应为 {wanted:?}"));
    }
    let ((a, log_a), (b, log_b)) = (actual.split_once('\n').unwrap(), expected.split_once('\n').unwrap());
    if log_a != log_b {
        return Err(format!("{name}：日志不同\n--- 实际\n{log_a}--- 应为\n{log_b}"));
    }
    let (x, y) = (numbers(a), numbers(b));
    let extent = y.iter().skip(1).fold(1.0, |m: f64, v| m.max(v.abs()));
    let close = x.len() == y.len()
        && x.iter().zip(&y).enumerate().all(|(i, (x, y))| {
            (x - y).abs() <= if i == 0 { 1e-3 * y.abs().max(1e-3) } else { 1e-4 * extent }
        });
    if close { Ok(()) } else { Err(format!("{name}：几何不同\n  实际 {a}\n  应为 {b}")) }
}

#[test]
fn matches_recorded_openscad_results() {
    let failures: Vec<String> = cases()
        .iter()
        .filter_map(|name| {
            let path = root().join("expected").join(format!("{name}.txt"));
            let expected = std::fs::read_to_string(&path).unwrap_or_else(|_| panic!("缺少 {}", path.display()));
            compare(name, &expected.replace("\r\n", "\n")).err()
        })
        .collect();
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

/// 用本机 OpenSCAD 现场出结果来比；`SCAD_RECORD=1` 时改为重新记录。
#[test]
#[ignore = "需要本机 OpenSCAD"]
fn matches_installed_openscad() {
    let binary = std::env::var("OPENSCAD_BIN").unwrap_or_else(|_| "openscad".into());
    let out = std::env::temp_dir().join(format!("innotitan-scad-{}", std::process::id()));
    std::fs::create_dir_all(&out).unwrap();
    let mut failures = Vec::new();
    for name in cases() {
        let run = |extension: &str| {
            let output = out.join(format!("{name}.{extension}"));
            let result = std::process::Command::new(&binary)
                .current_dir(root().join("cases"))
                .args([&format!("{name}.scad"), "--backend=manifold", "-o"])
                .arg(&output)
                .output()
                .expect("启动 OpenSCAD");
            (std::fs::read_to_string(&output).ok(), String::from_utf8_lossy(&result.stderr).into_owned())
        };
        let (mut text, mut log) = run("off");
        let flat = log.contains("not a 3D object");
        if flat {
            (text, log) = run("svg");
        }
        // 出错时 OpenSCAD 仍会输出之前的部分，我们有意不输出残缺的模型。
        let text = text.filter(|_| !log.lines().any(|l| l.starts_with("ERROR:")));
        let expected = describe(text.map(|t| if flat { measure_svg(&t) } else { measure_off(&t) }), &log);
        if std::env::var_os("SCAD_RECORD").is_some() {
            std::fs::create_dir_all(root().join("expected")).unwrap();
            std::fs::write(root().join("expected").join(format!("{name}.txt")), &expected).unwrap();
        }
        failures.extend(compare(&name, &expected).err());
    }
    let _ = std::fs::remove_dir_all(&out);
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
