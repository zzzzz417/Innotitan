//! 静力仿真：读仿真说明，逐个编译零件，计算，写报告、彩图和彩色 GLB。计算本身在 `innotitan-sim`。
//!
//! 说明是入口文件旁边的 `<入口名>.sim.json`，结果在 `<项目>/.innotitan/sim/<序号>/`。

mod chart;
mod picture;

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use futures_util::future::try_join_all;
use innotitan_export::{Format, export};
use innotitan_render::off;
pub use innotitan_sim::material::{Library, Material};
use innotitan_sim::material::Custom;
pub use innotitan_sim::spec::Spec;
use innotitan_sim::spec::{Case, Duration, JointKind, Limits, Part};
use innotitan_sim::{Body, Critical, JointOutcome, Load, Mesh, Options, Outcome, Problem, Stop, Sweep, Worst};
use serde::Serialize;
use serde_json::json;

use crate::project::Project;
use crate::render::{DiagnosticKind, RenderInput, Renderer, View, format_diagnostics};

/// 用户自己的材料，放在数据目录（`~/.innotitan`）里。
pub const MATERIALS_FILE: &str = "materials.json";
/// 计算时最多占多少内存；工况是一个个算的，多了也不会增加。
const MEMORY_GB: f64 = 1.0;

/// 入口文件对应的仿真说明：`parts/stand.scad` → `parts/stand.sim.json`。
pub fn spec_path(target: &str) -> String {
    format!("{}.sim.json", target.strip_suffix(".scad").unwrap_or(target))
}

/// 内置材料加上用户自己的。
pub fn materials(home: Option<&Path>) -> Result<Library, String> {
    let mut library = Library::default();
    let Some(path) = home.map(|home| home.join(MATERIALS_FILE)) else { return Ok(library) };
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(library),
        Err(error) => return Err(format!("读取 {} 失败：{error}", path.display())),
    };
    let custom: BTreeMap<String, Custom> =
        serde_json::from_str(&text).map_err(|e| format!("{} 格式不对：{e}", path.display()))?;
    library.extend(&custom).map_err(|e| format!("{}：{e}", path.display()))?;
    Ok(library)
}

/// 工况或受力零件不超过这么多时，AI 可以自己决定算；再多要先问用户。
pub const FREELY: usize = 8;

/// 一次仿真大概要占用多少。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Workload {
    pub cases: usize,
    pub structures: usize,
    pub minutes: f64,
    pub cores: usize,
}

impl Workload {
    pub fn new(spec: &Spec) -> Self {
        let cores = std::thread::available_parallelism().map_or(1, |n| n.get());
        let structures = spec.structures().count();
        let several = structures > 1;
        // 12 核 Mac 上每个工况的秒数，按形状复杂的算，简单的能快四倍；力会变的要多算好几遍。核少时按比例变慢。
        let seconds = |case: &Case| match (case.extra.iter().any(|f| f.at_to.is_some() || f.force_to_n.is_some()), several) {
            (false, false) => 17.0,
            (false, true) => 27.0,
            (true, false) => 60.0,
            (true, true) => 90.0,
        };
        let slower = (12.0 / cores as f64).max(1.0);
        let minutes = spec.cases.iter().map(seconds).sum::<f64>() * slower / 60.0;
        Self { cases: spec.cases.len(), structures, minutes, cores }
    }

    pub fn needs_consent(&self) -> bool {
        self.cases > FREELY || self.structures > FREELY
    }

    pub fn describe(&self) -> String {
        format!(
            "{} 个工况、{} 个受力零件，预计 {} 到 {} 分钟，期间基本占满 {} 个 CPU 核心，内存约 {MEMORY_GB} GB",
            self.cases,
            self.structures,
            (self.minutes / 4.0).ceil(),
            self.minutes.ceil(),
            self.cores
        )
    }
}

/// 读 `target` 的仿真说明，估算要占用多少。读不了时没有，运行时会说明原因。
pub fn workload(project: &Project, target: &str) -> Option<Workload> {
    Some(Workload::new(&Spec::parse(&project.read_file(&spec_path(target))?).ok()?))
}

/// 每种材料一行。
pub fn list_materials(library: &Library) -> String {
    let row = |(id, m): (&str, &Material)| {
        let layers = m.layer_strength_mpa.map_or(String::new(), |v| format!("，层间强度 {v} MPa"));
        let lasting = if m.long_term_factor < 1.0 { format!("，长期受力按 {} 折算", m.long_term_factor) } else { String::new() };
        let heat = m.max_temp_c.map_or(String::new(), |v| format!("，{v} ℃ 以上变软"));
        let guessed =
            if m.estimated.is_empty() { String::new() } else { format!("\n    估计值，没有出处：{}", m.estimated.join("、")) };
        let strength = [("屈服", m.yield_mpa), ("抗拉", m.tensile_strength_mpa), ("抗弯", m.flexural_strength_mpa), ("抗压", m.compressive_strength_mpa)]
            .iter()
            .filter_map(|(what, value)| Some(format!("{what} {} MPa", (*value)?)))
            .collect::<Vec<_>>()
            .join("，");
        let brittle = if m.brittle() { "脆性，" } else { "" };
        format!(
            "{id}  {}\n    {brittle}模量 {} MPa，{strength}{layers}{lasting}，密度 {} g/cm³{heat}\n    出处：{}{guessed}",
            m.name, m.modulus_mpa, m.density_g_cm3, m.source
        )
    };
    library.iter().map(row).collect::<Vec<_>>().join("\n")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Verdict {
    Pass,
    Fail,
    /// 数值或前提不够可靠，不能下结论。
    Unsure,
}

impl Verdict {
    fn new(outcome: &Outcome, limits: &Limits, solid: bool) -> Self {
        let passes = |safety: f64, deflection: f64, buckling: Option<f64>| {
            safety >= limits.safety_factor
                && limits.max_deflection_mm.is_none_or(|limit| deflection <= limit)
                && buckling.is_none_or(|times| times >= limits.buckling_factor)
        };
        if !passes(outcome.safety_factor, outcome.deflection_mm, outcome.buckling_factor) {
            return Self::Fail;
        }
        // 粗细网格差多少，就当结果可能差多少，往坏处算仍要合格。
        let careful = passes(
            outcome.safety_factor * (1.0 - outcome.safety_change),
            outcome.deflection_mm * (1.0 + outcome.deflection_change),
            outcome.buckling_factor.map(|times| times * (1.0 - outcome.buckling_change)),
        );
        if careful && solid { Self::Pass } else { Self::Unsure }
    }
}

/// 一个工况算完的结果。力会变时，各项指标最差的可能不是同一时刻。
struct Done<'a> {
    case: &'a Case,
    sweep: Sweep,
    verdict: Verdict,
}

impl Done<'_> {
    fn by(&self, value: impl Fn(&Outcome) -> f64) -> &Worst {
        self.sweep.worst.iter().min_by(|a, b| value(&a.outcome).total_cmp(&value(&b.outcome))).expect("至少算过一次")
    }

    fn weakest(&self) -> &Worst {
        self.by(|o| o.safety_factor)
    }

    fn most_bent(&self) -> &Worst {
        self.by(|o| -o.deflection_mm)
    }

    fn first_to_buckle(&self) -> &Worst {
        self.by(|o| o.buckling_factor.unwrap_or(f64::INFINITY))
    }

    fn closest_to_tipping(&self) -> &Worst {
        self.by(|o| o.tip_margin_mm.unwrap_or(f64::INFINITY))
    }

    /// 离各项要求最近的有多近，小于 1 就是不合格。
    fn margin(&self, limits: &Limits) -> f64 {
        let bent = self.most_bent().outcome.deflection_mm;
        let buckle = self.first_to_buckle().outcome.buckling_factor.map_or(f64::INFINITY, |times| times / limits.buckling_factor);
        let stiff = limits.max_deflection_mm.map_or(f64::INFINITY, |limit| limit / bent);
        (self.weakest().outcome.safety_factor / limits.safety_factor).min(buckle).min(stiff)
    }
}

pub struct Report {
    /// 给用户看的结论。
    pub text: String,
    /// 离要求最近（或超出最多）的是第几个工况，从 0 数。
    pub worst: usize,
    /// 这个工况的应力图和变形图；会失稳时还有压弯的形状。其余工况的在结果文件夹里。
    pub images: Vec<Vec<u8>>,
    /// 所有工况都合格。
    pub passed: bool,
    /// 结果文件夹。
    pub dir: PathBuf,
}

/// 丢掉时（用户中断）让后台的计算停下来。
struct CancelOnDrop(Arc<AtomicBool>);

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

/// 按 `target` 的仿真说明算一遍。`home` 是数据目录，读用户自己的材料。
pub async fn run(renderer: &Renderer, project: &Project, target: &str, home: Option<&Path>) -> Result<Report, String> {
    let path = spec_path(target);
    let text = project.read_file(&path).ok_or_else(|| {
        format!("还没有仿真说明 {path}。在对话里说清楚放什么、多重、用什么材料，让 AI 来写；也可以照 docs/simulation.md 自己写")
    })?;
    let spec = Spec::parse(&text).map_err(|e| format!("{path}：{e}"))?;
    let mut library = materials(home)?;
    library.extend(&spec.materials).map_err(|e| format!("{path}：{e}"))?;
    for (name, part) in spec.structures() {
        library.get(part.material.as_deref().unwrap_or_default()).map_err(|e| format!("零件 {name}：{e}"))?;
    }

    let source = project.read_file(target).ok_or_else(|| format!("读不到 {target}"))?;
    let names: Vec<&String> = spec.parts.keys().collect();
    let compiled = try_join_all(spec.parts.iter().map(|(name, part)| compile(renderer, project, target, &source, name, &part.module)));
    let mut notes = Vec::new();
    let mut meshes: HashMap<String, Mesh> = HashMap::new();
    for (name, (mesh, note)) in names.into_iter().zip(compiled.await?) {
        meshes.insert(name.clone(), mesh);
        notes.extend(note);
    }

    let stop = Arc::new(AtomicBool::new(false));
    let _guard = CancelOnDrop(stop.clone());
    let job = Job {
        root: project.root().to_path_buf(),
        target: target.to_string(),
        spec,
        library,
        meshes,
        notes,
        stop,
    };
    tokio::task::spawn_blocking(move || job.run()).await.map_err(|e| e.to_string())?
}

/// 单独编译一个零件：只在内存里给源码加一句带 `!` 的，其他顶层几何就都不算。磁盘上的文件不动。
async fn compile(
    renderer: &Renderer,
    project: &Project,
    target: &str,
    source: &str,
    name: &str,
    module: &str,
) -> Result<(Mesh, Option<String>), String> {
    let overrides = HashMap::from([(target.to_string(), format!("{source}\n!union() {{\n{module}\n;}}\n"))]);
    let input = RenderInput { project, target, overrides: &overrides };
    let result = renderer.check(&input).await.map_err(|e| e.to_string())?;
    let diagnostics = format_diagnostics(&result.diagnostics);
    if result.errors().next().is_some() {
        return Err(format!("零件 {name} 编译不过：\n{diagnostics}"));
    }
    if result.view == View::TwoD || result.output.trim().is_empty() {
        return Err(format!("零件 {name}（{module}）没有 3D 几何，检查模块名和参数\n{diagnostics}").trim_end().to_string());
    }
    let incomplete = result.diagnostics.iter().any(|d| d.kind == DiagnosticKind::Incomplete);
    let note = incomplete.then(|| format!("零件 {name} 的几何可能不完整：\n{diagnostics}"));
    let parse = move || -> Result<Mesh, String> {
        let mesh = off::parse_off(&result.output)?;
        Ok(Mesh { points: mesh.positions.as_chunks::<3>().0.to_vec(), triangles: mesh.triangles.as_chunks::<3>().0.to_vec() })
    };
    let mesh = tokio::task::spawn_blocking(parse).await.map_err(|e| e.to_string())??;
    Ok((mesh, note))
}

struct Job {
    root: PathBuf,
    target: String,
    spec: Spec,
    library: Library,
    meshes: HashMap<String, Mesh>,
    notes: Vec<String>,
    stop: Arc<AtomicBool>,
}

impl Job {
    /// 受力零件和各自的材料。
    fn structures(&self) -> Result<Vec<(&str, &Part, &Material)>, String> {
        self.spec.structures().map(|(name, part)| Ok((name, part, self.library.get(part.material.as_deref().unwrap_or_default())?))).collect()
    }

    fn run(self) -> Result<Report, String> {
        let spec = &self.spec;
        let structures = self.structures()?;
        let solid = structures.iter().all(|(_, part, _)| part.infill.unwrap_or(1.0) >= 1.0);
        let bodies: Vec<Body> = structures
            .iter()
            .map(|(name, part, material)| Body { name, mesh: &self.meshes[*name], material, print_up: print_up(part) })
            .collect();
        let limits = &spec.limits;
        let mut done: Vec<Done> = Vec::new();
        let mut files: Vec<(String, Vec<u8>)> = Vec::new();
        // 每个工况要给用户看的图，最后只留最危险那个的。
        let mut shown = Vec::new();
        for (index, case) in spec.cases.iter().enumerate() {
            let loads = spec
                .loads()
                .map(|(name, part)| Load { name, mesh: &self.meshes[name], mass_kg: part.mass_kg.unwrap_or_default() })
                .collect();
            let problem = Problem { bodies: bodies.clone(), joints: &spec.joints, loads, case };
            let sweep = innotitan_sim::sweep(&problem, &Options::default(), &self.stop).map_err(|stop| match stop {
                Stop::Cancelled => "已中断".to_string(),
                Stop::Problem(reason) => format!("工况「{}」没法算：{reason}", case.name),
            })?;
            let verdicts: Vec<Verdict> =
                sweep.worst.iter().map(|worst| Verdict::new(&worst.outcome, limits, solid && !untold(case, &structures))).collect();
            let verdict = [Verdict::Fail, Verdict::Unsure].into_iter().find(|v| verdicts.contains(v)).unwrap_or(Verdict::Pass);
            let mut ran = Done { case, sweep, verdict };
            if self.stop.load(Ordering::Relaxed) {
                return Err("已中断".into());
            }
            let number = index + 1;
            let (stress, model) = picture::stress(&ran.weakest().outcome)?;
            let mut pictures = vec![("stress", stress), ("deformation", picture::deformation(&ran.most_bent().outcome)?)];
            let mut models = vec![("stress", model)];
            let buckled = &ran.first_to_buckle().outcome;
            if buckled.buckling_factor.is_some() {
                let (png, shape) = picture::buckling(buckled)?;
                pictures.push(("buckling", png));
                models.push(("buckling", shape));
            }
            let show = if buckled.buckling_factor.is_some_and(|times| times < limits.buckling_factor) { 3 } else { 2 };
            shown.push(pictures.iter().take(show).map(|(_, png)| png.clone()).collect::<Vec<_>>());
            files.extend(pictures.into_iter().map(|(kind, png)| (format!("{number}-{kind}.png"), png)));
            if !ran.sweep.steps.is_empty() {
                let png = chart::draw(&ran.sweep.steps, limits.safety_factor, limits.buckling_factor, limits.max_deflection_mm)?;
                files.push((format!("{number}-sweep.png"), png));
            }
            for (kind, model) in &models {
                let mesh = innotitan_export::Mesh { positions: &model.positions, triangles: &model.triangles, colors: &model.colors };
                let glb = export(&mesh, Format::Glb, kind).map_err(|e| e.to_string())?;
                files.extend(glb.into_iter().map(|file| (format!("{number}-{kind}.glb"), file.bytes)));
            }
            // 画完就不要了，工况再多也不多占内存。
            ran.sweep.worst.iter_mut().for_each(|worst| worst.outcome.surface = Default::default());
            done.push(ran);
        }
        let worst = (0..done.len()).min_by(|&a, &b| done[a].margin(limits).total_cmp(&done[b].margin(limits))).unwrap_or(0);
        let images = shown.swap_remove(worst);
        let cases: Vec<_> = done
            .iter()
            .map(|Done { case, sweep, verdict }| {
                let results: Vec<_> =
                    sweep.worst.iter().map(|w| json!({"moment": w.moment, "extra": w.extra, "result": w.outcome})).collect();
                json!({"name": case.name, "verdict": verdict, "results": results, "steps": sweep.steps})
            })
            .collect();
        let materials: BTreeMap<&str, _> =
            structures.iter().map(|(name, part, material)| (*name, json!({"id": part.material, "values": material}))).collect();
        let record = json!({
            "target": self.target,
            "materials": materials,
            "spec": spec,
            "cases": cases,
        });
        files.push(("result.json".into(), serde_json::to_vec_pretty(&record).map_err(|e| e.to_string())?));

        let mut text = self.describe(&done, &structures);
        files.push(("report.md".into(), text.clone().into_bytes()));
        let dir = save(&self.root, &files).map_err(|e| format!("保存仿真结果失败：{e}"))?;
        let shown = dir.strip_prefix(&self.root).unwrap_or(&dir).to_string_lossy().replace('\\', "/");
        text.push_str(&format!("\n结果保存在 {shown}/：各种彩图、彩色模型（.glb）、result.json"));
        Ok(Report { text, worst, images, passed: done.iter().all(|ran| ran.verdict == Verdict::Pass), dir })
    }

    fn describe(&self, done: &[Done], structures: &[(&str, &Part, &Material)]) -> String {
        let limits = &self.spec.limits;
        let several = structures.len() > 1;
        let mut lines = vec![format!("静力仿真：{}", self.target)];
        let first = done.first().map(|ran| &ran.weakest().outcome.parts);
        for (index, (name, _, material)) in structures.iter().enumerate() {
            let mass = first.map_or(0.0, |parts| parts[index].mass_kg) * 1000.0;
            lines.push(format!("受力零件 {name}：{}，实心约 {} g", material.name, number(mass)));
        }
        for (name, part) in self.spec.loads() {
            lines.push(format!("重物 {name}：{} kg", part.mass_kg.unwrap_or_default()));
        }
        for (index, ran) in done.iter().enumerate() {
            let Done { case, sweep, verdict } = ran;
            let conclusion = match verdict {
                Verdict::Pass => "✅ 合格",
                Verdict::Fail => "不合格",
                Verdict::Unsure => "⚠️ 不能确定",
            };
            lines.push(format!("\n工况 {}「{}」：{conclusion}", index + 1, case.name));
            // 力会变时，每一项后面注明是什么时刻。
            let same = sweep.worst.len() == 1;
            let when = |worst: &Worst| match worst.moment {
                Some(_) if !same => format!("\n    {}", innotitan_sim::describe(&worst.extra, &case.extra)),
                _ => String::new(),
            };
            if !sweep.steps.is_empty() {
                lines.push(format!("  力会变：粗算了 {} 种位置和大小，以下是仔细算过的最危险的时刻", sweep.steps.len()));
                if same {
                    lines.push(format!("  都是在 {}", innotitan_sim::describe(&sweep.worst[0].extra, &case.extra)));
                }
                if sweep.skipped > 0 {
                    lines.push(format!("  注意：有 {} 种的位置上没有零件表面，跳过了", sweep.skipped));
                }
            }
            let weakest = ran.weakest();
            let outcome = &weakest.outcome;
            let how = match (outcome.critical, case.duration) {
                (Critical::Yield, Duration::Long) => "材料长期受力后屈服",
                (Critical::Yield, Duration::Short) => "材料屈服",
                (Critical::Layers, _) => "打印的层与层被拉开",
                (Critical::Crack, _) => "材料被拉裂",
                (Critical::Crush, _) => "材料被压碎",
            };
            lines.push(format!("  安全系数 {}（要求至少 {}），最弱处{how}{}", times(outcome.safety_factor), limits.safety_factor, when(weakest)));
            let whose = if several { format!("{} 的 ", outcome.parts[outcome.weakest_part].name) } else { String::new() };
            lines.push(format!("  最弱处在 {whose}{}，等效应力 {} MPa", place(outcome.weakest_at), number(outcome.stress_mpa)));
            if several {
                let lowest = |index: usize| sweep.worst.iter().map(|w| w.outcome.parts[index].safety_factor).fold(f64::INFINITY, f64::min);
                let parts: Vec<String> =
                    structures.iter().enumerate().map(|(index, (name, ..))| format!("{name} {}", times(lowest(index)))).collect();
                lines.push(format!("  各零件的安全系数：{}", parts.join("，")));
            }
            let buckled = ran.first_to_buckle();
            lines.push(match buckled.outcome.buckling_factor {
                Some(factor) => format!("  失稳：力放大到 {}会压弯（要求至少 {} 倍）{}", if factor >= 100.0 { "100 倍以上才".into() } else { number(factor) + " 倍" }, limits.buckling_factor, when(buckled)),
                None => "  失稳：没有会压弯的地方".into(),
            });
            let bent = ran.most_bent();
            let limit = limits.max_deflection_mm.map_or(String::new(), |limit| format!("（要求不超过 {limit} mm）"));
            lines.push(format!(
                "  最大变形 {} mm{limit}，在 {}{}",
                number(bent.outcome.deflection_mm),
                place(bent.outcome.deflection_at),
                when(bent)
            ));
            let tipping = ran.closest_to_tipping();
            if let Some(margin) = tipping.outcome.tip_margin_mm {
                lines.push(format!("  放得稳：合力落点离支撑边缘还有 {} mm{}", number(margin), when(tipping)));
            }
            if several {
                lines.extend(joints(sweep));
            }
            let widest = |change: fn(&Outcome) -> f64| sweep.worst.iter().map(|w| change(&w.outcome)).fold(0.0, f64::max) * 100.0;
            lines.push(format!(
                "  网格 {} 万格，每格 {} mm；换粗一些的网格，变形差 {:.0}%，安全系数差 {:.0}%，失稳倍数差 {:.0}%{}",
                number(outcome.cells as f64 / 1e4),
                number(outcome.cell_mm),
                widest(|o| o.deflection_change),
                widest(|o| o.safety_change),
                widest(|o| o.buckling_change),
                if sweep.worst.iter().all(|w| w.outcome.stable()) { "" } else { "，数值还不稳，只看大概" }
            ));
            let mut warnings: Vec<&String> = sweep.worst.iter().flat_map(|w| &w.outcome.warnings).collect();
            warnings.sort();
            warnings.dedup();
            lines.extend(warnings.into_iter().map(|warning| format!("  注意：{warning}")));
        }
        lines.push(String::new());
        lines.extend(self.notes.iter().map(|note| format!("注意：{note}")));
        for (name, part, _) in structures {
            let whose = if several { format!("{name} 的") } else { String::new() };
            if let Some(infill) = part.infill.filter(|infill| *infill < 1.0) {
                lines.push(format!("注意：{whose}填充率 {:.0}% 的件比实心弱，这里按实心算，合格也只能参考", infill * 100.0));
            }
        }
        let brittle: Vec<&str> = structures.iter().filter(|(.., material)| material.brittle()).map(|(name, ..)| *name).collect();
        if !brittle.is_empty() {
            let names = brittle.join("、");
            lines.push(format!("注意：{names} 是脆性材料，会突然断，划伤、缺口和内部裂纹都会让它比数据弱很多，安全系数要留得比塑料和金属大"));
            if done.iter().any(|ran| untold(ran.case, structures)) {
                lines.push("注意：脆性材料长期受力会变弱，材料数据里没有这一项（long_term_factor），这里没有折减，合格也只能参考".into());
            }
        }
        let mut assumptions = vec!["按实心、小变形算，不含长期受力后慢慢变弯（蠕变）的量".to_string()];
        // 几个零件前提一样时合成一句。
        let mut shared: Vec<(String, Vec<&str>)> = Vec::new();
        let mut assume = |text: String, name| match shared.iter_mut().find(|(known, _)| *known == text) {
            Some((_, names)) => names.push(name),
            None => shared.push((text, vec![name])),
        };
        for &(name, part, material) in structures {
            if material.layer_strength_mpa.is_some() {
                assume(format!("打印时朝上的方向是 [{}]", print_up(part).map(number).join(", ")), name);
            }
            if material.long_term_factor < 1.0 && done.iter().any(|ran| ran.case.duration == Duration::Long) {
                assume(format!("长期受力的强度和抗失稳能力按 {} 倍算", material.long_term_factor), name);
            }
        }
        for (text, names) in shared {
            assumptions.push(if several { format!("{} {text}", names.join("、")) } else { text });
        }
        if several {
            assumptions.push("零件之间挨着就算贴紧，靠摩擦的系数按 0.3 算；螺丝没有算预紧力，螺丝、螺纹和胶本身会不会坏也没有算，要按上面的力自己核对".into());
            assumptions.push("紧挨支撑、螺丝和靠着的面的一圈应力不计".into());
        } else {
            assumptions.push("紧挨支撑的一圈应力不计".into());
        }
        lines.push(format!("前提：{}", assumptions.join("；")));
        let mut sources: Vec<&Material> = Vec::new();
        for (.., material) in structures {
            if !sources.contains(material) {
                sources.push(material);
            }
        }
        for material in sources {
            let whose = if several { format!("（{}）", material.name) } else { String::new() };
            lines.push(format!("材料数据{whose}：{}", material.source));
            if !material.estimated.is_empty() {
                lines.push(format!("其中估计的：{}", material.estimated.join("、")));
            }
        }
        lines.push("这是设计参考，不能代替实物测试或安全认证".into());
        lines.join("\n")
    }
}

/// 脆性材料长期受力，又不知道该打几折。
fn untold(case: &Case, structures: &[(&str, &Part, &Material)]) -> bool {
    case.duration == Duration::Long && structures.iter().any(|(.., material)| material.brittle() && material.long_term_factor >= 1.0)
}

fn print_up(part: &Part) -> [f64; 3] {
    part.print_up.unwrap_or([0.0, 0.0, 1.0])
}

/// 每对零件之间传多大的力；力会变时取最大的。
fn joints(sweep: &Sweep) -> Vec<String> {
    let all = || sweep.worst.iter().map(|worst| &worst.outcome.joints);
    let mut lines = Vec::new();
    for (index, joint) in sweep.worst[0].outcome.joints.iter().enumerate() {
        let most = |value: &dyn Fn(&JointOutcome) -> f64| number(all().map(|joints| value(&joints[index])).fold(0.0, f64::max));
        let pair = joint.parts.join(" – ");
        match joint.kind {
            JointKind::Bonded => lines.push(format!(
                "  {pair} 粘住：{} mm² 的面要承受拉力 {} N、横向力 {} N",
                number(joint.area_mm2),
                most(&|j| j.pull_n),
                most(&|j| j.shear_n)
            )),
            JointKind::Contact => lines.push(format!(
                "  {pair} 靠着{}：压力 {} N，横向摩擦 {} N",
                if joint.declared { "" } else { "（说明里没写怎么连，按没有固定算）" },
                most(&|j| j.press_n),
                most(&|j| j.shear_n)
            )),
            JointKind::Screw => {
                for (screw, outcome) in joint.screws.iter().enumerate() {
                    lines.push(format!(
                        "  {pair} 的螺丝 {}：拉力 {} N，横向力 {} N",
                        place(outcome.at),
                        most(&|j| j.screws[screw].pull_n),
                        most(&|j| j.screws[screw].shear_n)
                    ));
                }
            }
        }
    }
    lines
}

/// 倍数，大得没有意义时不写具体数字。
fn times(value: f64) -> String {
    if value >= 100.0 { "100 以上".into() } else { number(value) }
}

/// 三位有效数字。
fn number(value: f64) -> String {
    if value == 0.0 || !value.is_finite() {
        return "0".into();
    }
    let digits = (2 - value.abs().log10().floor() as i32).clamp(0, 6) as usize;
    let text = format!("{value:.digits$}");
    if text.contains('.') { text.trim_end_matches('0').trim_end_matches('.').into() } else { text }
}

fn place(point: [f64; 3]) -> String {
    let [x, y, z] = point.map(|v| format!("{:.1}", if v.abs() < 0.05 { 0.0 } else { v }));
    format!("({x}, {y}, {z})")
}

/// 存进新的 `.innotitan/sim/<序号>/`，以前的结果都留着。
fn save(root: &Path, files: &[(String, Vec<u8>)]) -> std::io::Result<PathBuf> {
    let parent = root.join(".innotitan/sim");
    std::fs::create_dir_all(&parent)?;
    let ignore = parent.join(".gitignore");
    if !ignore.exists() {
        std::fs::write(&ignore, "*\n")?;
    }
    let numbers = std::fs::read_dir(&parent)?.flatten().filter_map(|entry| entry.file_name().to_str()?.parse::<u32>().ok());
    let mut number = numbers.max().unwrap_or(0) + 1;
    // 同时算完的两次可能撞上，换下一个。
    let dir = loop {
        let dir = parent.join(format!("{number:04}"));
        match std::fs::create_dir(&dir) {
            Ok(()) => break dir,
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => number += 1,
            Err(error) => return Err(error),
        }
    };
    for (name, bytes) in files {
        std::fs::write(dir.join(name), bytes)?;
    }
    Ok(dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Engine;
    use crate::tools::Toolbox;

    const STAND: &str = "wide = 60;
module stand() { difference() { cube([wide, 40, 20]); translate([8, -1, -1]) cube([wide - 16, 42, 15]); } }
module book() { translate([-5, -5, 20]) cube([wide + 10, 50, 10]); }
stand();
translate([200, 0, 0]) sphere(30); // 别的东西不算进来";
    const SPEC: &str = r#"{"parts": {"stand": {"module": "stand();", "material": "petg"},
        "book": {"module": "book();", "role": "load", "mass_kg": 3}},
        "cases": [{"name": "放书", "support": {"face": "bottom"}},
                  {"name": "用力压", "duration": "short", "support": {"face": "bottom"},
                   "extra": [{"on": "book", "at": "top", "force_n": [0, 0, -4000]}]}]}"#;

    fn project(dir: &Path, spec: Option<&str>) -> Project {
        let project = Project::open(dir).unwrap();
        project.write_file("main.scad", STAND).unwrap();
        if let Some(spec) = spec {
            project.write_file("main.sim.json", spec).unwrap();
        }
        Project::open(dir).unwrap()
    }

    #[tokio::test]
    async fn simulates_a_stand_and_saves_everything() {
        let dir = tempfile::tempdir().unwrap();
        let project = project(dir.path(), Some(SPEC));
        let renderer = Renderer::system(Engine::Builtin, None);
        let report = run(&renderer, &project, "main.scad", None).await.unwrap();
        println!("{}", report.text);
        assert!(!report.passed && report.worst == 1);
        for text in ["工况 1「放书」：✅ 合格", "工况 2「用力压」：不合格", "PETG", "重物 book：3 kg", ".innotitan/sim/0001/", "估计的"] {
            assert!(report.text.contains(text), "缺少 {text}");
        }
        for name in ["1-stress.png", "1-deformation.png", "1-stress.glb", "2-stress.png", "result.json", "report.md"] {
            assert!(report.dir.join(name).is_file(), "缺少 {name}");
        }
        assert_eq!(std::fs::read(report.dir.join("2-stress.png")).unwrap(), report.images[0]);
        let record: serde_json::Value = serde_json::from_slice(&std::fs::read(report.dir.join("result.json")).unwrap()).unwrap();
        // 60×40×20 挖掉 44×40×14，球没有算进来。
        let volume = 60.0 * 40.0 * 20.0 - 44.0 * 40.0 * 14.0;
        let mass = record["cases"][0]["results"][0]["result"]["part_mass_kg"].as_f64().unwrap();
        assert!((mass - volume * 1.27e-6).abs() < 1e-9, "{mass}");
        assert_eq!(record["materials"]["stand"]["values"]["modulus_mpa"], 1500.0);
        // 源文件没有被改动。
        assert_eq!(project.read_file("main.scad").unwrap(), STAND);
    }

    #[tokio::test]
    async fn assemblies_report_every_part_and_screw() {
        let dir = tempfile::tempdir().unwrap();
        let spec = r#"{"parts": {
            "left": {"module": "cube([6, 60, 50]);", "material": "petg"},
            "right": {"module": "translate([94, 0, 0]) cube([6, 60, 50]);", "material": "petg"},
            "top": {"module": "translate([0, 0, 50]) cube([100, 60, 4]);", "material": "al-6061-t6"},
            "box": {"module": "translate([20, 10, 54]) cube([60, 40, 30]);", "role": "load", "mass_kg": 5}},
            "joints": [{"type": "screw", "parts": ["top", "left"], "points": [[3, 15, 50], [3, 45, 50]], "diameter_mm": 3}],
            "cases": [{"name": "放箱子", "support": {"face": "bottom"}}]}"#;
        let project = project(dir.path(), Some(spec));
        let report = run(&Renderer::system(Engine::Builtin, None), &project, "main.scad", None).await.unwrap();
        println!("{}", report.text);
        for text in ["受力零件 left：PETG", "受力零件 top：", "各零件的安全系数：left ", "left – top 的螺丝 (3.0, 45.0, 50.0)：拉力 ", "right – top 靠着（说明里没写怎么连", "螺纹"] {
            assert!(report.text.contains(text), "缺少 {text}");
        }
        let record: serde_json::Value = serde_json::from_slice(&std::fs::read(report.dir.join("result.json")).unwrap()).unwrap();
        let result = &record["cases"][0]["results"][0]["result"];
        assert_eq!((result["parts"].as_array().unwrap().len(), result["joints"].as_array().unwrap().len()), (3, 2));
        let picture = std::fs::read(report.dir.join("1-stress.png")).unwrap();
        assert_eq!(picture, report.images[0]);
    }

    #[tokio::test]
    async fn moving_forces_and_buckling_are_reported() {
        let dir = tempfile::tempdir().unwrap();
        let spec = r#"{"parts": {"post": {"module": "translate([0, 0, 0]) cube([6, 6, 140]);", "material": "pla"}},
            "cases": [{"name": "压柱顶", "duration": "short", "gravity": false, "support": {"face": "bottom", "kind": "fixed"},
                       "extra": [{"on": "post", "at": "top", "force_n": [0, 0, -5], "force_to_n": [0, 0, -40]}]},
                      {"name": "轻轻压", "duration": "short", "gravity": false, "support": {"face": "bottom", "kind": "fixed"},
                       "extra": [{"on": "post", "at": "top", "force_n": [0, 0, -1]}]}]}"#;
        let project = project(dir.path(), Some(spec));
        let report = run(&Renderer::system(Engine::Builtin, None), &project, "main.scad", None).await.unwrap();
        println!("{}", report.text);
        // 欧拉公式：π² · 2300 · 6⁴/12 / (4 · 140²) ≈ 31.3 N。材料本身还远没有到强度。
        assert!(!report.passed && report.images.len() == 3);
        for text in ["粗算了 5 种", "失稳：力放大到 0.7", "post 上 top 侧的力为 [0, 0, -40] N 时"] {
            assert!(report.text.contains(text), "缺少 {text}");
        }
        for name in ["1-buckling.png", "1-buckling.glb", "1-sweep.png", "2-buckling.png", "2-buckling.glb"] {
            assert!(report.dir.join(name).is_file(), "缺少 {name}");
        }
    }

    /// 玻璃按拉裂判断；长期受力没有折减数据，不能说合格。
    #[tokio::test]
    async fn brittle_parts_are_reported_with_care() {
        let dir = tempfile::tempdir().unwrap();
        let project = project(dir.path(), Some(&SPEC.replace("petg", "glass-tempered").replace("-4000", "-40")));
        let report = run(&Renderer::system(Engine::Builtin, None), &project, "main.scad", None).await.unwrap();
        println!("{}", report.text);
        assert!(!report.passed);
        for text in ["工况 1「放书」：⚠️ 不能确定", "工况 2「用力压」：✅ 合格", "材料被", "stand 是脆性材料", "long_term_factor"] {
            assert!(report.text.contains(text), "缺少 {text}");
        }
        assert!(list_materials(&Library::default()).contains("脆性，模量 70000 MPa，抗弯 45 MPa"));
    }

    #[test]
    fn many_cases_need_consent() {
        let mut spec = Spec::parse(SPEC).unwrap();
        spec.cases = vec![spec.cases[0].clone(); FREELY];
        assert!(!Workload::new(&spec).needs_consent());
        let short = Workload::new(&spec).minutes;
        spec.cases.push(spec.cases[0].clone());
        let more = Workload::new(&spec);
        assert!(more.needs_consent() && more.minutes > short);
        assert!(more.describe().contains("9 个工况") && more.describe().contains("CPU"));
    }

    #[tokio::test]
    async fn says_what_is_missing() {
        let dir = tempfile::tempdir().unwrap();
        let renderer = Renderer::system(Engine::Builtin, None);
        let missing = project(dir.path(), None);
        assert!(run(&renderer, &missing, "main.scad", None).await.err().unwrap().contains("还没有仿真说明 main.sim.json"));
        for (from, to, reason) in [
            ("petg", "unobtainium", "没有材料 unobtainium"),
            ("\"stand();\"", "\"stnd();\"", "没有 3D 几何"),
            ("\"stand();\"", "\"cube(;\"", "编译不过"),
            ("\"book();\"", "\"translate([0, 0, 2]) book();\"", "还差 2.0 mm"),
        ] {
            let project = project(dir.path(), Some(&SPEC.replace(from, to)));
            let error = run(&renderer, &project, "main.scad", None).await.err().unwrap();
            assert!(error.contains(reason), "{to}: {error}");
        }
    }

    #[test]
    fn user_materials_are_added_and_checked() {
        let home = tempfile::tempdir().unwrap();
        let write = |text: &str| std::fs::write(home.path().join(MATERIALS_FILE), text).unwrap();
        write(r#"{"my-pla": {"base": "pla", "yield_mpa": 40, "source": "自己拉的"}}"#);
        let library = materials(Some(home.path())).unwrap();
        assert_eq!(library.get("my-pla").unwrap().yield_mpa, Some(40.0));
        assert!(list_materials(&library).contains("自己拉的"));
        write("{");
        assert!(materials(Some(home.path())).unwrap_err().contains("格式不对"));
    }

    #[tokio::test]
    async fn the_tool_saves_the_spec_and_wants_sources() {
        let dir = tempfile::tempdir().unwrap();
        let mut toolbox = Toolbox::new(project(dir.path(), None), Arc::new(Renderer::system(Engine::Builtin, None)));
        let mut spec: serde_json::Value = serde_json::from_str(SPEC).unwrap();
        spec["materials"] = json!({"x": {"base": "pla", "yield_mpa": 60}});
        let output = toolbox.execute("simulate", &json!({"spec": spec}).to_string()).await;
        assert!(output.failed && output.text.contains("source"), "{}", output.text);
        assert!(!dir.path().join("main.sim.json").exists());

        spec["materials"] = json!({});
        spec["cases"].as_array_mut().unwrap().pop();
        let output = toolbox.execute("simulate", &json!({"spec": spec}).to_string()).await;
        assert!(!output.failed && output.images.len() == 2, "{}", output.text);
        assert!(dir.path().join("main.sim.json").exists());
        let again = toolbox.execute("simulate", "{}").await;
        assert!(!again.failed && again.text.contains("0002"), "{}", again.text);
        assert!(toolbox.execute("list_materials", "").await.text.contains("al-6061-t6"));
    }

    #[test]
    fn numbers_are_short() {
        assert_eq!([0.0, 0.10512, 23.4, 1234.6, 5.0].map(number), ["0", "0.105", "23.4", "1235", "5"]);
    }
}
